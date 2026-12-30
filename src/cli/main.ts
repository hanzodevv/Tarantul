import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { SystemPromptCache, buildMessages } from "../agent/context.js";
import { AgentLoop } from "../agent/loop.js";
import { buildMemoryService } from "../agent/memory-setup.js";
import { MemoryConsolidator, MemoryStoreRegistry } from "../agent/memory.js";
import { AgentRunner } from "../agent/runner.js";
import type { AskPermission } from "../agent/tools/base.js";
import { CronTool } from "../agent/tools/cron.js";
import {
  EditFileTool,
  ListDirTool,
  ReadFileTool,
  WriteFileTool,
} from "../agent/tools/filesystem.js";
import { closeAllMcpServers, connectAllMcpServers } from "../agent/tools/mcp.js";
import {
  MemoryGetTool,
  MemoryLinksTool,
  type MemorySearchService,
  MemorySearchTool,
  MemoryWriteTool,
} from "../agent/tools/memory.js";
import { ToolRegistry } from "../agent/tools/registry.js";
import { ExecTool } from "../agent/tools/shell.js";
import { WebFetchTool, WebSearchTool } from "../agent/tools/web.js";
import { getSessionUsage, recordTurnUsage } from "../agent/usage.js";
import { MessageBus } from "../bus/queue.js";
import { CommandRouter, registerBuiltinCommands } from "../command/index.js";
import { getConfigPath, loadConfig, saveConfig, setConfigPath } from "../config/loader.js";
import { getCliHistoryPath } from "../config/paths.js";
import { getCronDir } from "../config/paths.js";
import {
  type Config,
  findModelConfig,
  getWorkspacePath as getWorkspacePathFromConfig,
  resolveActiveModel,
} from "../config/schema.js";
import { SettingsController } from "../config/settings.js";
import { CronService } from "../cron/service.js";
import { createProvider } from "../providers/factory.js";
import { type Session, SessionManager } from "../session/manager.js";
import { BUILTIN_SKILLS_DIR, SkillsLoader } from "../skills/index.js";
import { setLogLevel } from "../utils/logger.js";
import { modalitiesIncludeImage } from "../utils/images.js";
import { modalitiesIncludeVideo } from "../utils/video.js";
import { VERSION } from "../version.js";
import {
  CLI_MEMORY_KEY,
  fallbackTitle,
  isCliSessionKey,
  newCliSessionId,
  relativeTime,
  resolveActiveCliSession,
  untitledLabel,
  writeActivePointer,
} from "./chat-sessions.js";
import { ansi, printProgress, printResponse, styled } from "./render.js";
import { CliHistory, readStdin } from "./repl.js";
import { TuiHook } from "./tui/TuiHook.js";
import type { ModelChoice, ProviderChoice, SessionChoice } from "./tui/actions.js";
import { buildReplayEntries } from "./tui/replay.js";
import { isTuiAvailable, mountTui } from "./tui/run.js";
import type { PermDecision } from "./tui/types.js";
import { UiBridge } from "./tui/types.js";
import { runOnboardingTui } from "./tui/views/onboard.js";

const LOGO = "🕷️";

// ---------------------------------------------------------------------------
// Arg parser — minimal, no deps
// ---------------------------------------------------------------------------

interface ParsedArgs {
  flags: Map<string, string | boolean>;
  positional: string[];
}

export function parseArgs(argv: string[]): ParsedArgs {
  const flags = new Map<string, string | boolean>();
  const positional: string[] = [];
  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === undefined) break;
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        flags.set(key, next);
        i += 2;
      } else {
        flags.set(key, true);
        i++;
      }
    } else if (arg.startsWith("-") && arg.length === 2) {
      const key = arg.slice(1);
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        flags.set(key, next);
        i += 2;
      } else {
        flags.set(key, true);
        i++;
      }
    } else {
      positional.push(arg);
      i++;
    }
  }
  return { flags, positional };
}

function flag(args: ParsedArgs, ...names: string[]): string | boolean | undefined {
  for (const name of names) {
    if (args.flags.has(name)) return args.flags.get(name);
  }
  return undefined;
}

function flagStr(args: ParsedArgs, ...names: string[]): string | undefined {
  const v = flag(args, ...names);
  return typeof v === "string" ? v : undefined;
}

function flagBool(args: ParsedArgs, ...names: string[]): boolean {
  return flag(args, ...names) !== undefined && flag(args, ...names) !== false;
}

// ---------------------------------------------------------------------------
// Config + provider bootstrap
// ---------------------------------------------------------------------------

function loadRuntimeConfig(configPath?: string, workspace?: string) {
  if (configPath) {
    const abs = resolve(configPath);
    if (!existsSync(abs)) {
      console.error(styled(`Error: config not found: ${abs}`, ansi.red));
      process.exit(1);
    }
    setConfigPath(abs);
    console.error(styled(`Using config: ${abs}`, ansi.dim));
  }
  const rawCfg = loadConfig(configPath ? resolve(configPath) : undefined);
  if (workspace) (rawCfg.agents.defaults as Record<string, unknown>)["workspace"] = workspace;
  return rawCfg;
}

// ---------------------------------------------------------------------------
// Subcommand: version
// ---------------------------------------------------------------------------

function cmdVersion(): void {
  console.log(`${LOGO} tarantul v${VERSION}`);
}

// ---------------------------------------------------------------------------
// Subcommand: onboard
// ---------------------------------------------------------------------------

async function cmdOnboard(args: ParsedArgs): Promise<void> {
  const { loadConfig: load, saveConfig, getConfigPath } = await import("../config/loader.js");

  const configPath = flagStr(args, "config", "c");
  if (configPath) {
    const abs = resolve(configPath);
    setConfigPath(abs);
  }
  const cfgPath = getConfigPath();
  const ws = flagStr(args, "workspace", "w");

  // Interactive terminal → run the guided wizard (provider → key → model).
  // On an existing config we start from it so the user edits rather than resets.
  const interactive = process.stdin.isTTY && process.stdout.isTTY && !flagBool(args, "no-input");
  if (interactive) {
    if (existsSync(cfgPath)) {
      console.log(styled(`Reconfiguring existing config at ${cfgPath}`, ansi.dim));
    }
    const base = existsSync(cfgPath) ? load(cfgPath) : load();
    if (ws) (base.agents.defaults as Record<string, unknown>)["workspace"] = ws;
    await runOnboardingTui({ configPath: cfgPath, baseConfig: base });
  } else if (existsSync(cfgPath)) {
    console.log(styled(`Config already exists at ${cfgPath}`, ansi.yellow));
    const cfg = load(cfgPath);
    saveConfig(cfg, cfgPath);
    console.log(styled(`✓ Config refreshed at ${cfgPath}`, ansi.green));
  } else {
    const cfg = load();
    if (ws) (cfg.agents.defaults as Record<string, unknown>)["workspace"] = ws;
    saveConfig(cfg, cfgPath);
    console.log(styled(`✓ Created config at ${cfgPath}`, ansi.green));
  }

  const wsCfg = loadRuntimeConfig(configPath);
  const wsPath = getWorkspacePathFromConfig(wsCfg);
  if (!existsSync(wsPath)) {
    mkdirSync(wsPath, { recursive: true });
    console.log(styled(`✓ Created workspace at ${wsPath}`, ansi.green));
  }

  console.log(`\n${LOGO} tarantul is ready!`);
  console.log(`Chat: ${styled("tarantul agent", ansi.cyan)}`);
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Subcommand: serve — OpenAI-compatible API server
// ---------------------------------------------------------------------------

async function cmdServe(args: ParsedArgs): Promise<void> {
  const configPath = flagStr(args, "config", "c");
  const workspace = flagStr(args, "workspace", "w");
  const hostOverride = flagStr(args, "host", "H");
  const portOverride = flagStr(args, "port", "p");
  const showLogs = flagBool(args, "logs");

  if (!showLogs) setLogLevel("silent");

  const cfg = loadRuntimeConfig(configPath, workspace);
  const wsPath = getWorkspacePathFromConfig(cfg);
  if (!existsSync(wsPath)) mkdirSync(wsPath, { recursive: true });

  const host = hostOverride ?? cfg.api.host;
  const port = portOverride ? Number.parseInt(portOverride, 10) : cfg.api.port;
  const timeoutSecs = cfg.api.timeout;
  const apiKey = cfg.api.apiKey || null;

  // --- Mutable provider / runner (rebuilt by SettingsController on model switch) ---
  let provider = createProvider(cfg);
  let runner = new AgentRunner(provider);
  const sessions = new SessionManager(wsPath);

  /** Active model modalities limited by provider API capabilities. */
  const activeModalities = () => {
    const modalities = resolveActiveModel(cfg).modalities;
    return provider.supportsVideoInput
      ? modalities
      : modalities.filter((m) => m !== "video");
  };

  // --- Permission registry (per-tool [Allow]/[Cancel] via API) ---
  const { PermissionRegistry } = await import("../api/permissions.js");
  const permissionRegistry = new PermissionRegistry();

  // Build a per-session AskPermission callback. For the API server we use a
  // shared registry; the sessionKey is bound dynamically via wrapTurn below.
  let activePermSessionKey = "api:default";
  const askPermission: AskPermission = async (req) =>
    permissionRegistry.buildAskPermission(activePermSessionKey)(req);

  // --- Tool registry (with permission prompts) ---
  const tools = new ToolRegistry();
  const restrictWs = cfg.tools.restrictToWorkspace;
  const allowedDir = restrictWs ? wsPath : undefined;
  const extraRead = restrictWs ? [BUILTIN_SKILLS_DIR] : undefined;
  tools.register(
    new ReadFileTool(
      wsPath,
      allowedDir,
      extraRead,
      askPermission,
      () => modalitiesIncludeImage(activeModalities()),
      () => modalitiesIncludeVideo(activeModalities()),
    ),
  );
  tools.register(new WriteFileTool(wsPath, allowedDir, null, askPermission));
  tools.register(new EditFileTool(wsPath, allowedDir, null, askPermission));
  tools.register(new ListDirTool(wsPath, allowedDir, null, askPermission));
  if (cfg.tools.exec.enable) {
    tools.register(
      new ExecTool({
        workingDir: wsPath,
        timeout: cfg.tools.exec.timeout,
        restrictToWorkspace: restrictWs,
        askPermission,
      }),
    );
  }
  if (cfg.tools.web.enable) {
    tools.register(
      new WebFetchTool(
        cfg.tools.web.proxy,
        cfg.tools.web.allowPrivateAddresses,
        () => modalitiesIncludeImage(activeModalities()),
        () => modalitiesIncludeVideo(activeModalities()),
      ),
    );
    tools.register(
      new WebSearchTool({
        provider: cfg.tools.web.search.provider,
        apiKey: cfg.tools.web.search.apiKey || undefined,
        baseUrl: cfg.tools.web.search.baseUrl || undefined,
        maxResults: cfg.tools.web.search.maxResults,
        proxy: cfg.tools.web.proxy,
      }),
    );
  }
  // Memory tools
  let memoryService: MemorySearchService | null = null;
  if (cfg.tools.memory.enable) {
    memoryService = buildMemoryService(cfg, wsPath);
    tools.register(new MemorySearchTool(memoryService));
    tools.register(new MemoryGetTool(memoryService));
    tools.register(new MemoryLinksTool(memoryService));
    tools.register(new MemoryWriteTool(memoryService));
  }

  // MCP servers
  const mcpConnections = await connectAllMcpServers(cfg.tools.mcpServers, tools);

  const bus = new MessageBus();

  // Cron service
  let loop: AgentLoop | null = null;
  const cron = new CronService(join(getCronDir(), "jobs.json"), (job) =>
    loop ? loop.handleCronJob(job) : Promise.resolve(null),
  );
  const cronTool = new CronTool(cron, cfg.agents.defaults.timezone);
  tools.register(cronTool);

  const activeModel = resolveActiveModel(cfg);
  const runSpec = {
    tools,
    model: cfg.agents.defaults.model,
    maxIterations: activeModel.maxToolIterations,
    maxToolResultChars: activeModel.maxToolResultChars,
    temperature: activeModel.temperature,
    maxTokens: activeModel.maxTokens,
    contextWindowTokens: activeModel.contextWindowTokens,
    reasoningEffort: activeModel.reasoningEffort,
    providerRetryMode: activeModel.providerRetryMode,
    inputModalities: activeModalities(),
  };
  const refreshRunSpec = (): void => {
    const active = resolveActiveModel(cfg);
    runSpec.model = cfg.agents.defaults.model;
    runSpec.maxIterations = active.maxToolIterations;
    runSpec.maxToolResultChars = active.maxToolResultChars;
    runSpec.temperature = active.temperature;
    runSpec.maxTokens = active.maxTokens;
    runSpec.contextWindowTokens = active.contextWindowTokens;
    runSpec.reasoningEffort = active.reasoningEffort;
    runSpec.providerRetryMode = active.providerRetryMode;
    runSpec.inputModalities = activeModalities();
  };

  // Skills + system prompt
  const skillsLoader = new SkillsLoader(wsPath);
  const memoryStores = new MemoryStoreRegistry(wsPath);
  const promptCache = new SystemPromptCache(wsPath);
  const getSystemPrompt = (key: string): string => {
    const memory = memoryStores.for(key).getMemoryContext();
    const skillsSummary = skillsLoader.buildSkillsSummary();
    const alwaysContent = skillsLoader.loadSkillsForContext(skillsLoader.getAlwaysSkills());
    return promptCache.get(
      key,
      memory,
      skillsSummary,
      alwaysContent,
      tools.toolNames,
      activeModalities(),
    );
  };

  // --- SettingsController (same as CLI Agent — model/provider changes rebuild runtime) ---
  const settings = new SettingsController(cfg, getConfigPath(), {
    onProviderChange: () => {
      provider = createProvider(cfg);
      runner = new AgentRunner(provider);
      refreshRunSpec();
    },
  });

  // Memory consolidation
  const consolidator = new MemoryConsolidator({
    workspace: wsPath,
    provider,
    model: cfg.agents.defaults.model,
    sessions,
    contextWindowTokens: activeModel.contextWindowTokens,
    maxCompletionTokens: activeModel.maxTokens,
    buildMessages: (o) =>
      buildMessages({
        history: o.history,
        currentMessage: o.currentMessage,
        systemPrompt: getSystemPrompt(o.key ?? ""),
        channel: o.channel ?? null,
        chatId: o.chatId ?? null,
        timezone: cfg.agents.defaults.timezone,
        modalities: activeModalities(),
      }),
    getToolDefinitions: () => tools.getDefinitions(),
    ...(memoryService ? { onConsolidated: (key: string) => memoryService?.reindex(key) } : {}),
  });

  // Gateway loop: bus (inbound) → AgentRunner → bus (outbound).
  loop = new AgentLoop({
    bus,
    runner,
    sessions,
    runSpec,
    getSystemPrompt,
    timezone: cfg.agents.defaults.timezone,
    cronTool,
    memoryService,
    consolidator,
    sendProgress: cfg.channels.sendProgress,
  });

  const startedAt = Math.floor(Date.now() / 1000);
  const turnMemory = memoryService;

  const { startApiServer } = await import("../api/server.js");
  const server = startApiServer(
    {
      host,
      port,
      timeoutSecs,
      modelName: cfg.agents.defaults.model,
      apiKey,
      getSystemPrompt,
      wrapTurn: turnMemory
        ? (key, fn) => {
            activePermSessionKey = key;
            return turnMemory.runWithSession(key, fn);
          }
        : (key, fn) => {
            activePermSessionKey = key;
            return fn();
          },
      workspace: wsPath,
      settings,
      onProviderRebuild: () => {
        provider = createProvider(cfg);
        runner = new AgentRunner(provider);
        refreshRunSpec();
      },
      permissions: permissionRegistry,
      startedAt,
    },
    runner,
    sessions,
    tools,
    runSpec,
  );

  // Channel manager (Telegram/Slack/Discord) — only started if any channel is enabled
  const { ChannelManager } = await import("../channels/manager.js");
  const channelManager = await ChannelManager.create(cfg, bus);

  console.log(`${LOGO} tarantul`);
  console.log(`  API      : ${styled(`${server.url}/v1/chat/completions`, ansi.cyan)}`);
  console.log(`  Model    : ${styled(cfg.agents.defaults.model, ansi.cyan)}`);
  console.log(`  Endpoints: ${styled(`${server.url}/v1/help`, ansi.dim)}`);
  const chNames = channelManager.enabledChannels;
  if (chNames.length > 0) {
    console.log(`  Channels : ${styled(chNames.join(", "), ansi.cyan)}`);
  }
  if (host === "0.0.0.0" || host === "::") {
    console.log(styled("  Warning: API bound to all interfaces.", ansi.yellow));
  }
  if (!apiKey) {
    console.log(
      styled(
        "  Warning: No API key configured — anyone who can reach this port can use it. Set api.apiKey in your config.",
        ansi.yellow,
      ),
    );
  }
  console.log();
  console.log(styled("Press Ctrl+C to stop.", ansi.dim));

  // Start the gateway loop and cron scheduler before channels so inbound
  // messages are consumed the moment a channel delivers them.
  loop.start();
  await cron.start();

  // Start channels (non-blocking — each channel loops internally)
  const channelTask = channelManager.startAll();

  // Block until SIGINT/SIGTERM
  const shutdown = async (resolveFn: () => void): Promise<void> => {
    server.stop();
    cron.stop();
    await channelManager.stopAll();
    await loop?.stop();
    await closeAllMcpServers(mcpConnections);
    resolveFn();
  };
  await new Promise<void>((resolve) => {
    process.once("SIGINT", () => void shutdown(resolve));
    process.once("SIGTERM", () => void shutdown(resolve));
  });
  await channelTask;
}

// ---------------------------------------------------------------------------
// Subcommand: agent — interactive / one-shot chat
// ---------------------------------------------------------------------------

async function cmdAgent(args: ParsedArgs): Promise<void> {
  const configPath = flagStr(args, "config", "c");
  const workspace = flagStr(args, "workspace", "w");
  const explicitSession = flagStr(args, "session", "s");
  const oneShot = flagStr(args, "message", "m");
  const renderMarkdown = !flagBool(args, "no-markdown");
  const showLogs = flagBool(args, "logs");

  if (!showLogs) {
    // Suppress pino output for clean CLI experience
    setLogLevel("silent");
  }
  // First run: no config yet and an interactive terminal → guided setup wizard,
  // so the user isn't dropped into a chat with no provider/key configured.
  // The wizard is a view inside the TUI (the mount opens on the onboard screen).
  const cfgFile = configPath ? resolve(configPath) : getConfigPath();
  const firstRun = process.stdin.isTTY && process.stdout.isTTY && !existsSync(cfgFile);

  let cfg: Config;
  if (firstRun) {
    // Defaults are written up front so a skipped wizard still leaves a usable file.
    cfg = loadConfig(cfgFile);
    setConfigPath(cfgFile);
    if (workspace) (cfg.agents.defaults as Record<string, unknown>)["workspace"] = workspace;
    saveConfig(cfg, cfgFile);
  } else {
    cfg = loadRuntimeConfig(configPath, workspace);
  }
  const wsPath = getWorkspacePathFromConfig(cfg);
  if (!existsSync(wsPath)) mkdirSync(wsPath, { recursive: true });

  // Provider — reassigned by the /settings menu when the API key or
  // provider routing changes, so runTurn (which reads it from this closure)
  // picks up the change on the next turn without a restart.
  let provider = createProvider(cfg);

  /** Active model modalities limited by provider API capabilities. */
  const activeModalities = () => {
    const modalities = resolveActiveModel(cfg).modalities;
    return provider.supportsVideoInput
      ? modalities
      : modalities.filter((m) => m !== "video");
  };

  // Session manager
  const sessions = new SessionManager(wsPath);

  // Active chat session. Chat history is per-session; long-term memory is
  // shared across all CLI chats under CLI_MEMORY_KEY (see runTurn bindings).
  // An explicit `-s` flag pins a session and never touches the pointer file.
  let currentSessionId: string;
  if (explicitSession) {
    currentSessionId = explicitSession;
  } else {
    const resolved = resolveActiveCliSession(wsPath, (k) => sessions.hasSessionFile(k));
    currentSessionId = resolved.key;
    writeActivePointer(wsPath, currentSessionId);
  }

  // Interactive permission prompt: when the workspace guard blocks a command
  // or path, ask the user instead of hard-denying. Only wired for the TTY
  // REPL — one-shot/piped runs (and the API server) keep the hard deny. The
  // prompter itself is late-bound once the fullscreen TUI owns stdin (see below).
  let promptPermission: AskPermission | null = null;
  const canPrompt = process.stdin.isTTY && !oneShot;
  const askPermission: AskPermission | null = canPrompt
    ? async (req) => (promptPermission ? promptPermission(req) : false)
    : null;

  // Tool registry
  const tools = new ToolRegistry();
  const restrictWs = cfg.tools.restrictToWorkspace;
  const allowedDir = restrictWs ? wsPath : undefined;
  const extraRead = restrictWs ? [BUILTIN_SKILLS_DIR] : undefined;
  tools.register(
    new ReadFileTool(
      wsPath,
      allowedDir,
      extraRead,
      askPermission,
      () => modalitiesIncludeImage(activeModalities()),
      () => modalitiesIncludeVideo(activeModalities()),
    ),
  );
  tools.register(new WriteFileTool(wsPath, allowedDir, null, askPermission));
  tools.register(new EditFileTool(wsPath, allowedDir, null, askPermission));
  tools.register(new ListDirTool(wsPath, allowedDir, null, askPermission));
  if (cfg.tools.exec.enable) {
    tools.register(
      new ExecTool({
        workingDir: wsPath,
        timeout: cfg.tools.exec.timeout,
        restrictToWorkspace: restrictWs,
        ...(askPermission ? { askPermission } : {}),
      }),
    );
  }
  if (cfg.tools.web.enable) {
    tools.register(
      new WebFetchTool(
        cfg.tools.web.proxy,
        cfg.tools.web.allowPrivateAddresses,
        () => modalitiesIncludeImage(activeModalities()),
        () => modalitiesIncludeVideo(activeModalities()),
      ),
    );
    // web_search is always available — the default provider (DuckDuckGo) needs
    // no API key; keyed providers surface a config hint at call time if unset.
    tools.register(
      new WebSearchTool({
        provider: cfg.tools.web.search.provider,
        apiKey: cfg.tools.web.search.apiKey || undefined,
        baseUrl: cfg.tools.web.search.baseUrl || undefined,
        maxResults: cfg.tools.web.search.maxResults,
        proxy: cfg.tools.web.proxy,
      }),
    );
  }
  // Memory tools — same long-term memory suite as the gateway. All CLI chats
  // share one long-term memory under CLI_MEMORY_KEY (bound per turn in runTurn),
  // independent of which per-chat history session is active.
  let memoryService: MemorySearchService | null = null;
  if (cfg.tools.memory.enable) {
    memoryService = buildMemoryService(cfg, wsPath);
    tools.register(new MemorySearchTool(memoryService));
    tools.register(new MemoryGetTool(memoryService));
    tools.register(new MemoryLinksTool(memoryService));
    tools.register(new MemoryWriteTool(memoryService));
  }
  // MCP servers — best-effort: a server that fails to connect is skipped
  // with a warning (see agent/tools/mcp.ts), never fatal to startup.
  const mcpConnections = await connectAllMcpServers(cfg.tools.mcpServers, tools);

  let runner = new AgentRunner(provider);

  // Skills + system prompt cache
  const skillsLoader = new SkillsLoader(wsPath);
  const memoryStores = new MemoryStoreRegistry(wsPath);
  const promptCache = new SystemPromptCache(wsPath);

  function getSystemPrompt(key: string): string {
    const memory = memoryStores.for(key).getMemoryContext();
    const skillsSummary = skillsLoader.buildSkillsSummary();
    const alwaysSkills = skillsLoader.getAlwaysSkills();
    const alwaysContent = skillsLoader.loadSkillsForContext(alwaysSkills);
    return promptCache.get(
      key,
      memory,
      skillsSummary,
      alwaysContent,
      tools.toolNames,
      activeModalities(),
    );
  }

  // Command router for /slash commands
  const router = new CommandRouter();
  registerBuiltinCommands(router);

  // /settings — mutates `cfg` in place and persists to disk; provider changes
  // rebuild `provider`/`runner` above so runTurn picks them up next turn.
  const settings = new SettingsController(cfg, getConfigPath(), {
    onProviderChange: () => {
      provider = createProvider(cfg);
      runner = new AgentRunner(provider);
    },
  });

  // -----------------------------------------------------------------------
  // Run one turn: build messages → run → return the final answer.
  // Used by one-shot (-m) and piped-input modes; the interactive REPL uses
  // runTurnTui below instead, which streams into the TUI.
  // -----------------------------------------------------------------------
  async function runTurn(userMessage: string): Promise<string | null> {
    memoryService?.setSessionKey(CLI_MEMORY_KEY);
    const session = sessions.getOrCreate(currentSessionId);
    const history = session.getHistory(0);

    const active = resolveActiveModel(cfg);
    const messages = buildMessages({
      history,
      currentMessage: userMessage,
      systemPrompt: getSystemPrompt(CLI_MEMORY_KEY),
      channel: "cli",
      chatId: "direct",
      modalities: activeModalities(),
    });

    const result = await runner.run({
      initialMessages: messages,
      tools,
      model: cfg.agents.defaults.model,
      maxIterations: active.maxToolIterations,
      maxToolResultChars: active.maxToolResultChars,
      temperature: active.temperature,
      maxTokens: active.maxTokens,
      contextWindowTokens: active.contextWindowTokens,
      reasoningEffort: active.reasoningEffort,
      providerRetryMode: active.providerRetryMode,
      inputModalities: activeModalities(),
      progressCallback: async (msg: string) => printProgress(msg),
    });

    const now = new Date().toISOString();
    // Persist the full turn: user + all assistant/tool-call/tool-result messages
    // produced by the runner so the model sees its own tool results on the next turn.
    session.messages.push({ role: "user", content: userMessage, timestamp: now });
    const newMsgs = result.messages.slice(messages.length);
    if (newMsgs.length > 0) {
      // The runner already appended everything in order — just stamp timestamps.
      for (const m of newMsgs) {
        session.messages.push({ ...m, timestamp: now });
      }
    }
    session.updatedAt = new Date();
    recordTurnUsage(session, result.usage, cfg.agents.defaults.model);
    await sessions.save(session);

    return result.finalContent;
  }

  // -----------------------------------------------------------------------
  // One-shot mode: -m "message"
  // -----------------------------------------------------------------------
  if (oneShot) {
    const response = await runTurn(oneShot);
    if (response) printResponse(response, renderMarkdown);
    await closeAllMcpServers(mcpConnections);
    return;
  }

  // -----------------------------------------------------------------------
  // Piped input (non-TTY stdin)
  // -----------------------------------------------------------------------
  if (!process.stdin.isTTY) {
    const input = await readStdin();
    if (input) {
      const response = await runTurn(input);
      if (response) printResponse(response, renderMarkdown);
    }
    await closeAllMcpServers(mcpConnections);
    return;
  }

  // -----------------------------------------------------------------------
  // Interactive REPL (OpenTUI)
  // -----------------------------------------------------------------------
  const cliHistory = new CliHistory(getCliHistoryPath());
  const wsDisplay = wsPath.replace(homedir(), "~");
  const startedAt = Date.now();

  // The in-flight turn's abort controller, if any — set for the duration of
  // runTurnTui() below so a Ctrl-C (or other "stop") request has something to
  // cancel. stopCurrentTurn() is a no-op when nothing is running.
  let activeController: AbortController | null = null;
  function stopCurrentTurn(): boolean {
    if (!activeController) return false;
    activeController.abort();
    return true;
  }

  // Run one turn, streaming its lifecycle (assistant text, tool calls, notices)
  // into the given bridge instead of returning a value — the TUI maps these
  // events to transcript state as they arrive.
  async function runTurnTui(bridge: UiBridge, userMessage: string): Promise<void> {
    bridge.emitEvent({ t: "busy", value: true });
    const controller = new AbortController();
    activeController = controller;
    try {
      memoryService?.setSessionKey(CLI_MEMORY_KEY);
      const session = sessions.getOrCreate(currentSessionId);
      const history = session.getHistory(0);

      const active = resolveActiveModel(cfg);
      const messages = buildMessages({
        history,
        currentMessage: userMessage,
        systemPrompt: getSystemPrompt(CLI_MEMORY_KEY),
        channel: "cli",
        chatId: "direct",
        modalities: activeModalities(),
      });

      const hook = new TuiHook(bridge, cfg.agents.defaults.model);
      const result = await runner.run({
        initialMessages: messages,
        tools,
        model: cfg.agents.defaults.model,
        maxIterations: active.maxToolIterations,
        maxToolResultChars: active.maxToolResultChars,
        temperature: active.temperature,
        maxTokens: active.maxTokens,
        contextWindowTokens: active.contextWindowTokens,
        reasoningEffort: active.reasoningEffort,
        providerRetryMode: active.providerRetryMode,
        inputModalities: activeModalities(),
        progressCallback: async (msg) => bridge.emitEvent({ t: "notice", text: msg, tone: "info" }),
        hook,
        signal: controller.signal,
      });

      // A provider that returns content without ever streaming deltas would
      // otherwise vanish silently — surface it as a single completed block.
      if (result.stopReason === "error" || result.stopReason === "tool_error") {
        bridge.emitEvent({ t: "assistant-delta", text: `\n\n${result.finalContent ?? ""}` });
        bridge.emitEvent({ t: "assistant-end", model: cfg.agents.defaults.model });
      } else if (!hook.didStream && result.finalContent) {
        bridge.emitEvent({ t: "assistant-delta", text: result.finalContent });
        bridge.emitEvent({ t: "assistant-end", model: cfg.agents.defaults.model });
      }
      if (result.stopReason === "cancelled") {
        bridge.emitEvent({ t: "alert", text: "Stopped.", tone: "info" });
      }

      const now = new Date().toISOString();
      // Persist the full turn: user + all assistant/tool-call/tool-result messages
      // produced by the runner so the model sees its own tool results on the next turn.
      session.messages.push({ role: "user", content: userMessage, timestamp: now });
      const newMsgs = result.messages.slice(messages.length);
      if (newMsgs.length > 0) {
        for (const m of newMsgs) {
          session.messages.push({ ...m, timestamp: now });
        }
      }
      session.updatedAt = new Date();
      recordTurnUsage(session, result.usage, cfg.agents.defaults.model);
      await sessions.save(session);
    } catch (err) {
      bridge.emitEvent({ t: "notice", text: `Error: ${err}`, tone: "error" });
    } finally {
      activeController = null;
      bridge.emitEvent({ t: "busy", value: false });
    }
  }

  // Last N user/assistant turns of a session (with reasoning and tool results)
  // for resume-context replay.
  function buildReplay(session: Session, limit = 10) {
    return buildReplayEntries(session.messages, limit);
  }

  // --- session / model cores: exposed to the TUI through TuiActions ---

  function hasSummaryContent(session: Session): boolean {
    const pending = session.messages.slice(session.lastConsolidated);
    return pending.some(
      (m) =>
        (m["role"] === "user" || m["role"] === "assistant") &&
        typeof m["content"] === "string" &&
        (m["content"] as string).trim() !== "",
    );
  }

  function hasPendingSummary(): boolean {
    const session = sessions.getOrCreate(currentSessionId);
    if (session.metadata["neverSummarize"] === true) return false;
    return hasSummaryContent(session);
  }

  /** Fallback title + save, once the leave decision was made. */
  async function finishLeave(session: Session): Promise<void> {
    if (typeof session.metadata["title"] !== "string") {
      const fb = fallbackTitle(session);
      if (fb) session.metadata["title"] = fb;
    }
    await sessions.save(session);
  }

  /**
   * Consolidate the pending turns into shared memory (with a model-suggested
   * title), reindex memory and persist the session. `notify` reports the
   * summarizing state to whichever UI is mounted.
   */
  async function summarizeCurrentSession(notify: (label: string | null) => void): Promise<void> {
    const session = sessions.getOrCreate(currentSessionId);
    if (!hasSummaryContent(session)) return;
    const pending = session.messages.slice(session.lastConsolidated);
    notify("Summarizing session…");
    try {
      const { ok, title } = await memoryStores
        .for(CLI_MEMORY_KEY)
        .consolidate(pending, provider, cfg.agents.defaults.model, { suggestTitle: true });
      if (ok) {
        session.lastConsolidated = session.messages.length;
        if (title) session.metadata["title"] = title;
      }
    } catch {
      // fall through to the fallback title below
    } finally {
      notify(null);
    }
    try {
      if (memoryService) await memoryService.reindex(CLI_MEMORY_KEY);
    } catch {
      // reindex is best-effort — search still works on next lazy index
    }
    await finishLeave(session);
  }

  /** Skip consolidation: fallback title + save. */
  async function skipSummary(): Promise<void> {
    const session = sessions.getOrCreate(currentSessionId);
    if (!hasSummaryContent(session)) return;
    await finishLeave(session);
  }

  /** Persist the session-level opt-out: never prompt to summarize this session again. */
  async function neverSummarizeSession(): Promise<void> {
    const session = sessions.getOrCreate(currentSessionId);
    session.metadata["neverSummarize"] = true;
    await finishLeave(session);
  }

  function sessionChoices(): SessionChoice[] {
    return sessions
      .listSessions()
      .filter((s) => isCliSessionKey(s.key))
      .map((s) => ({
        key: s.key,
        title: s.title ?? untitledLabel(s.key),
        detail: relativeTime(s.updatedAt),
        current: s.key === currentSessionId,
      }));
  }

  async function doNewSession(bridge: UiBridge): Promise<void> {
    const current = sessions.getOrCreate(currentSessionId);
    if (current.messages.length === 0) {
      bridge.emitEvent({ t: "alert", text: "Already a fresh session.", tone: "info" });
      return;
    }
    let id = newCliSessionId();
    while (sessions.hasSessionFile(id)) id = `${id}-2`; // same-second collision guard
    currentSessionId = id;
    if (!explicitSession) writeActivePointer(wsPath, id);
    bridge.emitEvent({ t: "clear" });
    bridge.emitEvent({ t: "alert", text: "New session started.", tone: "info" });
  }

  async function doSwitchSession(bridge: UiBridge, key: string): Promise<void> {
    currentSessionId = key;
    if (!explicitSession) writeActivePointer(wsPath, key);
    const target = sessions.getOrCreate(key);
    bridge.emitEvent({ t: "clear" });
    const replay = buildReplay(target);
    if (replay.length) bridge.emitEvent({ t: "replay", entries: replay });
    const title = (target.metadata["title"] as string | undefined) ?? untitledLabel(key);
    bridge.emitEvent({ t: "alert", text: `Resumed: ${title}`, tone: "info" });
  }

  async function doDeleteSession(bridge: UiBridge, key: string): Promise<void> {
    const label = sessions.listSessions().find((s) => s.key === key)?.title ?? untitledLabel(key);
    const wasCurrent = key === currentSessionId;
    sessions.deleteSession(key);
    if (!wasCurrent) {
      bridge.emitEvent({ t: "alert", text: `Deleted "${label}".`, tone: "info" });
      return;
    }
    let id = newCliSessionId();
    while (sessions.hasSessionFile(id)) id = `${id}-2`; // same-second collision guard
    currentSessionId = id;
    if (!explicitSession) writeActivePointer(wsPath, id);
    bridge.emitEvent({ t: "clear" });
    bridge.emitEvent({
      t: "alert",
      text: `Deleted "${label}". Started a new session.`,
      tone: "info",
    });
  }

  function providerChoices(): ProviderChoice[] {
    const active = resolveActiveModel(cfg);
    return settings.configuredProviders().map((p) => ({
      name: p.name,
      label: p.label,
      modelCount: p.modelCount,
      current: p.name === active.provider,
    }));
  }

  function modelChoices(providerName: string): ModelChoice[] {
    const active = resolveActiveModel(cfg);
    const activeModelId = cfg.agents.defaults.model.includes("/")
      ? cfg.agents.defaults.model.split("/").slice(1).join("/")
      : cfg.agents.defaults.model;
    return settings.providerModels(providerName).map((id) => {
      const displayName = settings.modelDisplayName(providerName, id);
      return {
        id,
        ...(displayName ? { displayName } : {}),
        current: providerName === active.provider && id === activeModelId,
      };
    });
  }

  // Dispatch one submitted chat line: unknown slash commands go through the
  // command router (like every other front end); anything else — and any slash
  // the router does not answer — is a normal chat turn.
  async function submitChatLine(bridge: UiBridge, line: string): Promise<void> {
    if (line.startsWith("/")) {
      const dummyMsg = { channel: "cli", senderId: "user", chatId: "direct", content: line };
      if (router.isPriority(line)) {
        const resp = await router.dispatchPriority({
          msg: dummyMsg,
          session: sessions.getOrCreate(currentSessionId),
          key: currentSessionId,
          raw: line,
          args: "",
          loop: null,
        });
        if (resp) bridge.emitEvent({ t: "alert", text: resp.content, tone: "info" });
        return;
      }
      const resp = await router.dispatch({
        msg: dummyMsg,
        session: sessions.getOrCreate(currentSessionId),
        key: currentSessionId,
        raw: line,
        args: "",
        loop: null,
      });
      if (resp) {
        bridge.emitEvent({ t: "alert", text: resp.content, tone: "info" });
        return;
      }
    }
    await runTurnTui(bridge, line);
  }

  // "always" approves permission prompts for the rest of this session.
  let alwaysAllow = false;

  // A terminal on stdin but not on stdout (output redirected to a file) cannot
  // host the fullscreen UI; keep a plain line-based chat for that case.
  if (!isTuiAvailable()) {
    const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "❯ " });
    rl.prompt();
    for await (const line of rl) {
      const text = line.trim();
      if (text.length === 0) {
        rl.prompt();
        continue;
      }
      if (text === "exit" || text === "quit") break;
      const resp = await runTurn(text);
      if (resp !== null) printResponse(resp, renderMarkdown);
      rl.prompt();
    }
    rl.close();
    await closeAllMcpServers(mcpConnections);
    return;
  }

  const bridge = new UiBridge();

  promptPermission = async (req) => {
    if (alwaysAllow) return true;
    // The TUI shows the dedicated permission card (title, action, diff).
    const decision = await new Promise<PermDecision>((resolve) =>
      bridge.emitEvent({ t: "permission", prompt: { ...req, resolve } }),
    );
    if (decision === "always") alwaysAllow = true;
    return decision !== "no";
  };

  const app = await mountTui({
    bridge,
    actions: {
      submit: (line) => submitChatLine(bridge, line),
      stop: () => stopCurrentTurn(),
      pushHistory: (line) => cliHistory.push(line),
      status: () => {
        const session = sessions.getOrCreate(currentSessionId);
        const modelId = cfg.agents.defaults.model;
        const shortId = modelId.includes("/") ? modelId.split("/").slice(1).join("/") : modelId;
        const active = resolveActiveModel(cfg);
        const override = active.provider ? findModelConfig(cfg, active.provider, shortId) : null;
        return {
          version: VERSION,
          model: modelId,
          reasoningEffort: active.reasoningEffort,
          displayName: settings.activeModelDisplayName(),
          uptimeMs: Date.now() - startedAt,
          contextWindow:
            override?.contextWindowTokens !== undefined
              ? override.contextWindowTokens.toLocaleString("en-US")
              : "default",
          sessionMessages: session.messages.length,
        };
      },
      usage: () => {
        const totals = getSessionUsage(sessions.getOrCreate(currentSessionId));
        return {
          calls: totals?.callCount ?? 0,
          lastModel: totals?.lastModel ?? cfg.agents.defaults.model,
          promptTokens: totals?.promptTokens ?? 0,
          completionTokens: totals?.completionTokens ?? 0,
          totalTokens: totals?.totalTokens ?? 0,
        };
      },
      hasPendingSummary: () => hasPendingSummary(),
      summarizeSession: () =>
        summarizeCurrentSession((label) => {
          if (label === null) bridge.emitEvent({ t: "busy", value: false });
          else bridge.emitEvent({ t: "busy", value: true, label });
        }),
      skipSummary: () => skipSummary(),
      neverSummarizeSession: () => neverSummarizeSession(),
      newSession: () => doNewSession(bridge),
      listSessions: () => sessionChoices(),
      switchSession: (key) => doSwitchSession(bridge, key),
      deleteSession: (key) => doDeleteSession(bridge, key),
      listProviders: () => providerChoices(),
      listModels: (provider) => modelChoices(provider),
      setModel: (provider, modelId) => {
        const res = settings.setActiveModel(provider, modelId);
        if (!res.ok) {
          bridge.emitEvent({ t: "alert", text: res.error, tone: "error" });
          return { ok: false, error: res.error };
        }
        bridge.emitEvent({ t: "alert", text: `Model: ${provider}/${modelId}`, tone: "info" });
        return { ok: true };
      },
    },
    version: VERSION,
    model: cfg.agents.defaults.model,
    workspace: wsDisplay,
    initialTranscript: buildReplay(sessions.getOrCreate(currentSessionId)),
    history: cliHistory.all,
    settings: {
      controller: settings,
      skillsLoader,
      getSession: () => sessions.getOrCreate(currentSessionId),
    },
    ...(firstRun ? { initialView: { kind: "onboard" as const } } : {}),
  });

  await app.waitUntilExit();
  await closeAllMcpServers(mcpConnections);
  console.log(styled("Goodbye!", ansi.dim));
}

// ---------------------------------------------------------------------------
// Main dispatch
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const subcmd = argv[0];
  const rest = argv.slice(1);

  if (!subcmd || subcmd === "--help" || subcmd === "-h") {
    console.log(`${LOGO} tarantul v${VERSION} — Personal AI Assistant`);
    console.log();
    console.log("Usage: tarantul <command> [options]");
    console.log();
    console.log("Commands:");
    console.log("  agent    Interactive chat with the agent");
    console.log("  onboard  Initialize configuration and workspace");
    console.log("  serve    Start OpenAI-compatible API server");
    console.log("  version  Print version");
    console.log();
    console.log("Run 'tarantul <command> --help' for command options.");
    return;
  }

  if (subcmd === "version" || subcmd === "--version" || subcmd === "-v") {
    cmdVersion();
    return;
  }

  const args = parseArgs(rest);

  if (flagBool(args, "help", "h")) {
    // Per-command help
    switch (subcmd) {
      case "agent":
        console.log("Usage: tarantul agent [options]");
        console.log("  -m, --message <text>    One-shot message (non-interactive)");
        console.log("  -s, --session <key>     Session key (default: cli:direct)");
        console.log("  -w, --workspace <path>  Workspace directory");
        console.log("  -c, --config <path>     Config file path");
        console.log("  --no-markdown           Disable markdown rendering");
        console.log("  --logs                  Show runtime logs");
        break;
      case "onboard":
        console.log("Usage: tarantul onboard [options]");
        console.log("  -w, --workspace <path>  Workspace directory");
        console.log("  -c, --config <path>     Config file path");
        break;
      case "serve":
        console.log("Usage: tarantul serve [options]");
        console.log("  -p, --port <port>       Port (default: 8080)");
        console.log("  -H, --host <host>       Bind address (default: 127.0.0.1)");
        console.log("  -c, --config <path>     Config file path");
        break;
    }
    return;
  }

  switch (subcmd) {
    case "agent":
      await cmdAgent(args);
      break;
    case "onboard":
      await cmdOnboard(args);
      break;
    case "serve":
      await cmdServe(args);
      break;
    default:
      console.error(styled(`Unknown command: ${subcmd}`, ansi.red));
      console.error("Run 'tarantul --help' for usage.");
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(styled(`Fatal: ${err}`, ansi.red));
  process.exit(1);
});
