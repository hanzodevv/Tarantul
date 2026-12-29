/** @jsxImportSource @opentui/react */
/**
 * Scripted TUI for visual checks — no provider, no network, no session store.
 *
 *   bun run src/cli/tui/fixture.tsx                       # start screen
 *   FIXTURE_MODE=chat bun run src/cli/tui/fixture.tsx     # pre-seeded transcript
 *   FIXTURE_MODE=onboard bun run src/cli/tui/fixture.tsx  # onboarding wizard
 *   FIXTURE_MODE=perf bun run src/cli/tui/fixture.tsx     # 2000-message session (latency probe)
 *
 * Every flow works as in the real app: `/new`, `/sessions`, `/delete` and
 * `/model` (also Ctrl+N / Ctrl+O / the model name) drive the TUI's own
 * overlays through the fixture actions; `/permission` and `/permission-write`
 * show the inline permission card (the latter with a file diff); any plain
 * message plays a scripted turn with tools, streamed markdown and a failure.
 * While a turn runs, messages queue up and drain afterwards; Ctrl+C stops it.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { loadConfig, saveConfig } from "../../config/loader.js";
import type { ModelConfig } from "../../config/schema.js";
import { SettingsController } from "../../config/settings.js";
import type { Session } from "../../session/manager.js";
import { SkillsLoader } from "../../skills/index.js";
import type { TuiActions } from "./actions.js";
import { mountTui } from "./run.js";
import { UiBridge } from "./types.js";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const REPLY = [
  "Нашёл три заметки по проекту и записал решение в **notes/Tarantul Engine.md**.",
  "",
  "- гибридный поиск по памяти",
  "- ссылки `[[Qwythos]]` между заметками",
  "",
  "| Tool | Latency | Status |",
  "| :--- | ---: | :---: |",
  "| `read_file` | 12 ms | ok |",
  "| `web_fetch` | 300 ms | timeout |",
  "",
  "```ts",
  "const engine = createEngine({ memory: true });",
  "```",
].join("\n");

let stopRequested = false;

function finishStop(bridge: UiBridge, pendingTool: { id: string; name: string } | null): void {
  // Mirror the runner's cancel path: partial text is finalized first, then the
  // "Stopped." notice (response-stop.png).
  if (pendingTool) {
    bridge.emitEvent({
      t: "tool-end",
      id: pendingTool.id,
      name: pendingTool.name,
      ok: false,
      detail: "cancelled",
      output: "cancelled",
    });
  }
  bridge.emitEvent({ t: "assistant-end", model: "claude-sonnet" });
  bridge.emitEvent({ t: "alert", text: "Stopped.", tone: "info" });
  bridge.emitEvent({ t: "busy", value: false });
}

async function playTurn(bridge: UiBridge): Promise<void> {
  let pendingTool: { id: string; name: string } | null = null;
  bridge.emitEvent({ t: "busy", value: true });
  await sleep(200);
  if (stopRequested) return finishStop(bridge, pendingTool);

  for (const chunk of REASONING.match(/.{1,4}/gs) ?? []) {
    if (stopRequested) return finishStop(bridge, pendingTool);
    bridge.emitEvent({ t: "reasoning-delta", text: chunk });
    await sleep(18);
  }
  if (stopRequested) return finishStop(bridge, pendingTool);

  pendingTool = { id: "t0", name: "memory_search" };
  bridge.emitEvent({
    t: "tool-start",
    id: pendingTool.id,
    label: "memory_search(notes)",
    name: pendingTool.name,
    group: "iter:0",
  });
  bridge.emitEvent({ t: "busy", value: true, label: "Working…" });
  await sleep(600);
  if (stopRequested) return finishStop(bridge, pendingTool);
  bridge.emitEvent({
    t: "tool-end",
    id: pendingTool.id,
    name: pendingTool.name,
    ok: true,
    detail: "notes/Tarantul Engine.md",
    output: "Found 3 notes:\n- Tarantul Engine.md\n- Qwythos.md\n- TUI notes.md",
  });
  pendingTool = null;

  pendingTool = { id: "t1", name: "read_file" };
  bridge.emitEvent({
    t: "tool-start",
    id: pendingTool.id,
    label: "read_file(notes/Tarantul Engine.md)",
    name: pendingTool.name,
    group: "iter:0",
  });
  await sleep(350);
  if (stopRequested) return finishStop(bridge, pendingTool);
  bridge.emitEvent({
    t: "tool-end",
    id: pendingTool.id,
    name: pendingTool.name,
    ok: true,
    detail: "reading notes.md",
    output: DEMO_CONTENT,
  });
  pendingTool = null;

  for (const chunk of REPLY.match(/.{1,5}/gs) ?? []) {
    if (stopRequested) return finishStop(bridge, pendingTool);
    bridge.emitEvent({ t: "assistant-delta", text: chunk });
    await sleep(25);
  }
  if (stopRequested) return finishStop(bridge, pendingTool);
  bridge.emitEvent({ t: "assistant-end", model: "claude-sonnet" });

  pendingTool = { id: "t2", name: "web_fetch" };
  bridge.emitEvent({
    t: "tool-start",
    id: pendingTool.id,
    label: "web_fetch(url)",
    name: pendingTool.name,
    group: "iter:1",
  });
  await sleep(300);
  if (stopRequested) return finishStop(bridge, pendingTool);
  bridge.emitEvent({
    t: "tool-end",
    id: pendingTool.id,
    name: pendingTool.name,
    ok: false,
    detail: "request timed out",
    output: "request timed out",
  });
  bridge.emitEvent({ t: "busy", value: false });
}

interface FixtureSession {
  key: string;
  title: string;
  detail: string;
}

const REASONING = [
  "The user wants a summary of the notes about tarantul-engine.",
  "I should search memory for related notes first, then fetch the linked page,",
  "and finally answer with the key decisions and the test status.",
].join(" ");

const DEMO_FILE = "/tmp/tarantul-tui-fixture/notes.md";
const DEMO_CONTENT = [
  "# Notes",
  "",
  "memory that sticks: hybrid search over the knowledge graph.",
  "- old line",
  "keep this line",
].join("\n");

async function main(): Promise<void> {
  const bridge = new UiBridge();
  const mode = process.env["FIXTURE_MODE"] ?? "start";
  let busy = false;
  let pendingSummary = false;
  let neverSummarize = false;
  let currentKey = "cli:demo-1";
  let currentProvider = "anthropic";
  let currentModel = "claude-sonnet";
  let sessions: FixtureSession[] = [
    { key: "cli:demo-1", title: "tarantul-engine design", detail: "2h ago" },
    { key: "cli:demo-2", title: "verter TUI", detail: "yesterday" },
    { key: "cli:demo-3", title: "новый чат", detail: "3d ago" },
  ];

  // A real file so the write_file permission demo can show a diff.
  try {
    mkdirSync("/tmp/tarantul-tui-fixture", { recursive: true });
    writeFileSync(DEMO_FILE, DEMO_CONTENT, "utf8");
  } catch {
    // best effort only
  }

  // A real config file so the settings view edits something concrete.
  const cfgPath = "/tmp/tarantul-tui-fixture/config.json";
  const cfg = loadConfig(cfgPath);
  cfg.agents.defaults.model = "anthropic/claude-sonnet";
  cfg.agents.defaults.workspace = "/tmp/tarantul-tui-fixture/workspace";
  cfg.agents.defaults.reasoningEffort = "medium";
  cfg.providers.anthropic.apiKey = "sk-ant-fixture-key-1234567890";
  cfg.providers.openai.apiKey = "sk-openai-fixture-1234567890";
  const upsertModel = (models: ModelConfig[], model: ModelConfig): void => {
    const index = models.findIndex((m) => m.id === model.id);
    if (index >= 0) models[index] = model;
    else models.push(model);
  };
  upsertModel(cfg.providers.anthropic.models, {
    id: "claude-sonnet",
    displayName: "Claude Sonnet",
    modalities: ["text", "image", "video"],
    reasoningVariants: ["none", "low", "medium", "high", "xhigh", "max"],
  });
  upsertModel(cfg.providers.anthropic.models, {
    id: "claude-haiku",
    displayName: "Claude Haiku",
    modalities: ["text", "image"],
    reasoningEffort: "high",
    reasoningVariants: ["none", "low", "high"],
  });
  upsertModel(cfg.providers.openai.models, {
    id: "gpt-5",
    displayName: "GPT-5",
    modalities: ["text", "image", "audio"],
  });
  upsertModel(cfg.providers.openai.models, { id: "gpt-5-mini", displayName: "GPT-5 mini" });
  upsertModel(cfg.providers.openai.models, { id: "o4-mini" });
  upsertModel(cfg.providers.ollama.models, { id: "llama3.2", displayName: "Llama 3.2" });
  saveConfig(cfg, cfgPath);
  if (!existsSync(cfg.agents.defaults.workspace)) {
    mkdirSync(cfg.agents.defaults.workspace, { recursive: true });
  }
  const controller = new SettingsController(cfg, cfgPath);
  const skillsLoader = new SkillsLoader(cfg.agents.defaults.workspace);
  const usageSession = {
    metadata: {
      usage: {
        promptTokens: 12_480,
        completionTokens: 1_206,
        totalTokens: 13_686,
        cachedTokens: 0,
        costUsd: 0.0123,
        costKnown: true,
        callCount: 3,
        lastModel: "claude-sonnet",
        lastUpdatedAt: new Date().toISOString(),
      },
    },
    messages: [],
  } as unknown as Session;

  const actions: TuiActions = {
    submit: async (line) => {
      const cmd = line.trim();
      if (cmd === "/permission") {
        const decision = await new Promise<"yes" | "always" | "no">((resolve) =>
          bridge.emitEvent({
            t: "permission",
            prompt: {
              tool: "exec",
              action: "bun test",
              reason: "Shell command needs approval",
              args: { command: "bun test" },
              resolve,
            },
          }),
        );
        bridge.emitEvent({
          t: "alert",
          text: decision === "no" ? "Denied." : "Approved.",
          tone: "info",
        });
        return;
      }
      if (cmd === "/permission-write") {
        const decision = await new Promise<"yes" | "always" | "no">((resolve) =>
          bridge.emitEvent({
            t: "permission",
            prompt: {
              tool: "write_file",
              action: DEMO_FILE,
              reason: "Path is outside the workspace",
              args: {
                path: DEMO_FILE,
                content: DEMO_CONTENT.replace("- old line", "- new line\n+ added line"),
              },
              resolve,
            },
          }),
        );
        bridge.emitEvent({
          t: "alert",
          text: decision === "no" ? "Denied." : "Approved.",
          tone: "info",
        });
        return;
      }
      if (cmd === "/boom") {
        bridge.emitEvent({
          t: "alert",
          text: "web_fetch timed out. Press r to retry.",
          tone: "error",
        });
        return;
      }
      if (cmd.startsWith("/")) {
        bridge.emitEvent({ t: "alert", text: `Unknown command: ${cmd}`, tone: "info" });
        return;
      }
      stopRequested = false;
      busy = true;
      await playTurn(bridge);
      busy = false;
      pendingSummary = true;
    },
    stop: () => {
      if (!busy) return false;
      // The scripted turn emits the finalize + notice itself.
      stopRequested = true;
      return true;
    },
    pushHistory: () => {},
    status: () => ({
      version: "0.0.1",
      model: `${currentProvider}/${currentModel}`,
      reasoningEffort: controller.effectiveReasoningEffort(),
      displayName: controller.activeModelDisplayName(),
      uptimeMs: 252_000,
      contextWindow: "default",
      sessionMessages: 8,
    }),
    usage: () => ({
      calls: 3,
      lastModel: `${currentProvider}/${currentModel}`,
      promptTokens: 12_480,
      completionTokens: 1_206,
      totalTokens: 13_686,
    }),
    hasPendingSummary: () => pendingSummary && !neverSummarize,
    summarizeSession: async () => {
      bridge.emitEvent({ t: "busy", value: true, label: "Summarizing session…" });
      await sleep(600);
      bridge.emitEvent({ t: "busy", value: false });
      pendingSummary = false;
      bridge.emitEvent({ t: "alert", text: "Summary saved to memory.", tone: "info" });
    },
    skipSummary: async () => {
      pendingSummary = false;
    },
    neverSummarizeSession: async () => {
      neverSummarize = true;
      pendingSummary = false;
    },
    newSession: async () => {
      currentKey = `cli:demo-${sessions.length + 1}`;
      pendingSummary = false;
      neverSummarize = false;
      bridge.emitEvent({ t: "clear" });
      bridge.emitEvent({ t: "alert", text: "New session started.", tone: "info" });
    },
    listSessions: () =>
      sessions.map((s) => ({
        key: s.key,
        title: s.title,
        detail: s.detail,
        current: s.key === currentKey,
      })),
    switchSession: async (key) => {
      const target = sessions.find((s) => s.key === key);
      if (!target) return;
      currentKey = key;
      pendingSummary = false;
      neverSummarize = false;
      bridge.emitEvent({ t: "clear" });
      bridge.emitEvent({
        t: "replay",
        entries: [
          { role: "user", text: target.title },
          {
            role: "assistant",
            text: "Restored from session history with its tool calls.",
            tools: [
              {
                name: "read_file",
                ok: true,
                detail: "reading restored notes",
                output: DEMO_CONTENT,
              },
              {
                name: "read_file",
                ok: false,
                detail: "permission denied: /etc/shadow",
                output: "Error: permission denied: /etc/shadow",
              },
            ],
          },
        ],
      });
      bridge.emitEvent({ t: "alert", text: `Resumed: ${target.title}`, tone: "info" });
    },
    deleteSession: async (key) => {
      const target = sessions.find((s) => s.key === key);
      if (!target) return;
      sessions = sessions.filter((s) => s.key !== key);
      if (key === currentKey) {
        currentKey = `cli:demo-${sessions.length + 10}`;
        bridge.emitEvent({ t: "clear" });
        bridge.emitEvent({
          t: "alert",
          text: `Deleted "${target.title}". Started a new session.`,
          tone: "info",
        });
      } else {
        bridge.emitEvent({ t: "alert", text: `Deleted "${target.title}".`, tone: "info" });
      }
    },
    listProviders: () =>
      controller.configuredProviders().map((p) => ({ ...p, current: p.name === currentProvider })),
    listModels: (provider) =>
      controller.providerModels(provider).map((id) => {
        const displayName = controller.modelDisplayName(provider, id);
        return {
          id,
          ...(displayName ? { displayName } : {}),
          current: provider === currentProvider && id === currentModel,
        };
      }),
    setModel: (provider, modelId) => {
      const result = controller.setActiveModel(provider, modelId);
      if (!result.ok) {
        bridge.emitEvent({ t: "alert", text: result.error, tone: "error" });
        return { ok: false, error: result.error };
      }
      currentProvider = provider;
      currentModel = modelId;
      bridge.emitEvent({ t: "alert", text: `Model: ${provider}/${modelId}`, tone: "info" });
      return { ok: true };
    },
  };

  const chatSeed = [
    { role: "user" as const, text: "что мы решили про tarantul-engine? и прогони тесты" },
    { role: "assistant" as const, text: "Записал решение в notes/Tarantul Engine.md." },
  ];
  // A long session for the latency probe (bench/tui-render.bench.ts).
  const perfSeed = Array.from({ length: 2000 }, (_, i) => ({
    role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
    text:
      i % 2 === 0
        ? `вопрос ${i}: как устроен гибридный поиск и что мы решили про граф памяти?`
        : `ответ ${i}: помню три заметки о проекте и ссылки между ними; кратко перескажу суть.`,
  }));

  const app = await mountTui({
    bridge,
    actions,
    version: "0.0.1",
    model: `${currentProvider}/${currentModel}`,
    workspace: "~/.tarantul/workspace",
    initialTranscript: mode === "chat" ? chatSeed : mode === "perf" ? perfSeed : [],
    history: ["привет", "/status", "сделай сводку по заметкам"],
    settings: {
      controller,
      skillsLoader,
      getSession: () => usageSession,
    },
    ...(mode === "onboard" ? { initialView: { kind: "onboard" as const } } : {}),
  });

  await app.waitUntilExit();
}

await main();
