import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CURATED_PROVIDERS,
  providerFromName,
  providerNeedsKey,
  providerRows,
} from "../src/cli/tui/onboarding.js";
import {
  MODEL_WIZARD_STEPS,
  buildModelInput,
  effortChoices,
  initialModelDraft,
  modelReviewRows,
  validateModelStep,
} from "../src/cli/tui/settings/model-wizard.js";
import {
  type SettingsEnv,
  type SettingsField,
  buildSection,
} from "../src/cli/tui/settings/registry.js";
import { loadConfig, saveConfig } from "../src/config/loader.js";
import { SettingsController } from "../src/config/settings.js";
import type { Session } from "../src/session/manager.js";
import { SkillsLoader } from "../src/skills/index.js";

const dirs: string[] = [];

function makeEnv(overrides: Partial<SettingsEnv> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "tarantul-settings-"));
  dirs.push(dir);
  const cfgPath = join(dir, "config.json");
  const cfg = loadConfig(cfgPath);
  cfg.agents.defaults.workspace = dir;
  cfg.providers.anthropic.apiKey = "sk-ant-test-1234567890";
  cfg.providers.anthropic.models.push({ id: "claude-sonnet" });
  cfg.agents.defaults.model = "anthropic/claude-sonnet";
  saveConfig(cfg, cfgPath);
  const controller = new SettingsController(cfg, cfgPath);
  let advancedPath = "";
  let exited = false;
  let configuredModels = false;
  let addedModel: string | null = null;
  let editedModel: { provider: string; modelId: string } | null = null;
  const session = {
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
  const env: SettingsEnv = {
    controller,
    skillsLoader: new SkillsLoader(dir),
    getSession: () => session,
    configureModels: () => {
      configuredModels = true;
    },
    addModel: (providerName) => {
      addedModel = providerName;
    },
    editModel: (providerName, modelId) => {
      editedModel = { provider: providerName, modelId };
    },
    exit: () => {
      exited = true;
    },
    advanced: {
      get: () => advancedPath,
      set: (path) => {
        advancedPath = path;
      },
    },
    ...overrides,
  };
  return {
    env,
    controller,
    dir,
    cfgPath,
    advancedPath: () => advancedPath,
    exited: () => exited,
    configuredModels: () => configuredModels,
    addedModel: () => addedModel,
    editedModel: () => editedModel,
  };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function field(fields: SettingsField[], id: string): SettingsField {
  const found = fields.find((f) => f.id === id);
  if (!found) throw new Error(`no field ${id}`);
  return found;
}

function labels(fields: SettingsField[]): string[] {
  return fields.map((f) => f.label);
}

describe("settings registry — root", () => {
  it("matches settings.png: labels, order and right-hand values", () => {
    const { env, controller, dir } = makeEnv();
    const root = buildSection("root", env);
    expect(root.heading).toBe("Settings");
    expect(root.title).toBe("");
    expect(labels(root.fields)).toEqual([
      "Model Configurations",
      "Provider / API keys",
      "Generation",
      "Tools",
      "API server",
      "Agent",
      "Skills",
      "Usage",
      "Advanced (raw get/set)",
      "Back to chat",
    ]);
    const read = (id: string): string => field(root.fields, id).display;
    expect(read("model")).toBe("1 provider · 1 model");
    expect(read("providers")).toBe("anthropic · key sk-a…7890");
    expect(read("generation")).toBe("0.1 · 8192 · 65536");
    expect(read("tools")).toBe("web on · exec on · memory on");
    expect(read("api")).toBe("127.0.0.1:8900");
    expect(read("agent")).toBe("UTC · standard");
    expect(read("skills")).toBe("");
    expect(read("usage")).toBe("");
    expect(read("advanced")).toBe("");
    expect(read("back")).toBe("");

    // Section rows open their child sections.
    expect(field(root.fields, "providers").opens).toBe("providers");
    expect(field(root.fields, "generation").opens).toBe("generation");
    expect(field(root.fields, "tools").opens).toBe("tools");
    expect(field(root.fields, "api").opens).toBe("api");
    expect(field(root.fields, "agent").opens).toBe("agent");
    expect(field(root.fields, "skills").opens).toBe("skills");
    expect(field(root.fields, "usage").opens).toBe("usage");
    expect(field(root.fields, "advanced").opens).toBe("advanced");
    expect(dir.length).toBeGreaterThan(0);
    expect(controller.overview().resolvedProvider).toBe("anthropic");
  });

  it("Model Configurations opens the config manager and Back to chat exits", () => {
    const { env, configuredModels, exited } = makeEnv();
    const root = buildSection("root", env);
    const model = field(root.fields, "model");
    expect(model.label).toBe("Model Configurations");
    expect(model.edit?.kind).toBe("action");
    if (model.edit?.kind === "action") void model.edit.run();
    expect(configuredModels()).toBe(true);
    const back = field(root.fields, "back");
    if (back.edit?.kind === "action") void back.edit.run();
    expect(exited()).toBe(true);
  });
});

describe("settings registry — tools", () => {
  it("matches settings_tools.png row by row", () => {
    const { env } = makeEnv();
    const tools = buildSection("tools", env);
    expect(tools.title).toBe("tools");
    expect(tools.heading).toBe("Tools");
    expect(labels(tools.fields)).toEqual([
      "Web tools",
      "Web search provider",
      "Web search API key",
      "SearXNG base URL",
      "Allow private web addresses",
      "Shell (exec)",
      "Shell timeout (s)",
      "Memory",
      "Restrict tools to workspace",
      "Back",
    ]);
    const read = (id: string): string => field(tools.fields, id).display;
    expect(read("web.enable")).toBe("on");
    expect(read("web.search.provider")).toBe("duckduckgo");
    expect(read("web.search.apiKey")).toBe("(not set)");
    expect(read("web.search.baseUrl")).toBe("(not set)");
    expect(read("web.allowPrivate")).toBe("off");
    expect(read("exec.enable")).toBe("on");
    expect(read("exec.timeout")).toBe("60");
    expect(read("memory.enable")).toBe("on");
    expect(read("restrict")).toBe("off");
    expect(field(tools.fields, "back").edit?.kind).toBe("back");
  });

  it("toggles, edits numbers, text, secrets and choices through the controller", () => {
    const { env, controller } = makeEnv();
    const tools = buildSection("tools", env);

    const web = field(tools.fields, "web.enable");
    if (web.edit?.kind !== "toggle") throw new Error("expected toggle");
    expect(web.edit.value()).toBe(true);
    expect(web.edit.apply(false)).toEqual({ ok: true });
    expect(controller.getValue("tools.web.enable")).toBe(false);
    expect(field(buildSection("tools", env).fields, "web.enable").display).toBe("off");

    const timeout = field(tools.fields, "exec.timeout");
    if (timeout.edit?.kind !== "number") throw new Error("expected number");
    expect(timeout.edit.apply("abc")).toEqual({ ok: false, error: "Not a number: abc" });
    expect(timeout.edit.apply("")).toEqual({ ok: false, error: "Enter a number." });
    expect(timeout.edit.apply("90")).toEqual({ ok: true });
    expect(controller.getValue("tools.exec.timeout")).toBe(90);

    const baseUrl = field(tools.fields, "web.search.baseUrl");
    if (baseUrl.edit?.kind !== "text") throw new Error("expected text");
    expect(baseUrl.edit.initial()).toBe("");
    expect(baseUrl.edit.apply("http://localhost:8080")).toEqual({ ok: true });
    expect(field(buildSection("tools", env).fields, "web.search.baseUrl").display).toBe(
      "http://localhost:8080",
    );

    const searchKey = field(tools.fields, "web.search.apiKey");
    if (searchKey.edit?.kind !== "text") throw new Error("expected text");
    expect(searchKey.edit.masked).toBe(true);
    expect(searchKey.edit.initial()).toBe("");
    expect(searchKey.edit.apply("brave-secret-key")).toEqual({ ok: true });
    expect(field(buildSection("tools", env).fields, "web.search.apiKey").display).toBe("brav…-key");

    const provider = field(tools.fields, "web.search.provider");
    if (provider.edit?.kind !== "choice") throw new Error("expected choice");
    expect(provider.edit.choices).toEqual(["duckduckgo", "searxng", "brave", "tavily"]);
    expect(provider.edit.apply("searxng")).toEqual({ ok: true });
    expect(controller.getValue("tools.web.search.provider")).toBe("searxng");
  });
});

describe("settings registry — generation, api, agent", () => {
  it("validates numbers and choices in Generation", () => {
    const { env, controller } = makeEnv();
    const gen = buildSection("generation", env);
    expect(labels(gen.fields)).toEqual([
      "Temperature",
      "Max tokens",
      "Context window",
      "Max tool iterations",
      "Reasoning effort",
      "Back",
    ]);
    expect(field(gen.fields, "reasoningEffort").display).toBe("none");

    const temp = field(gen.fields, "temperature");
    if (temp.edit?.kind !== "number") throw new Error("expected number");
    const tooHot = temp.edit.apply("5");
    expect(tooHot.ok).toBe(false);
    expect(temp.edit.apply("xyz")).toEqual({ ok: false, error: "Not a number: xyz" });
    expect(temp.edit.apply("0.5")).toEqual({ ok: true });
    expect(controller.overview().temperature).toBe(0.5);

    const maxTokens = field(gen.fields, "maxTokens");
    if (maxTokens.edit?.kind !== "number") throw new Error("expected number");
    expect(maxTokens.edit.apply("12.5")).toEqual({ ok: false, error: "Enter a whole number." });

    const effort = field(gen.fields, "reasoningEffort");
    if (effort.edit?.kind !== "choice") throw new Error("expected choice");
    expect(effort.edit.choices).toEqual(["none", "low", "medium", "high", "xhigh", "max"]);
    expect(effort.edit.apply("high")).toEqual({ ok: true });
    expect(controller.overview().reasoningEffort).toBe("high");
    expect(effort.edit.apply("xhigh")).toEqual({ ok: true });
    expect(controller.overview().reasoningEffort).toBe("xhigh");
    expect(effort.edit.apply("max")).toEqual({ ok: true });
    expect(controller.overview().reasoningEffort).toBe("max");
    expect(effort.edit.apply("none")).toEqual({ ok: true });
    expect(controller.overview().reasoningEffort).toBeNull();
  });

  it("API server: host, port and bearer key", () => {
    const { env, controller } = makeEnv();
    const api = buildSection("api", env);
    expect(api.title).toBe("api server");
    expect(labels(api.fields)).toEqual(["Host", "Port", "Bearer API key", "Back"]);
    expect(field(api.fields, "host").display).toBe("127.0.0.1");
    expect(field(api.fields, "port").display).toBe("8900");
    expect(field(api.fields, "apiKey").display).toBe("(not set)");

    const port = field(api.fields, "port");
    if (port.edit?.kind !== "number") throw new Error("expected number");
    expect(port.edit.apply("0").ok).toBe(false);
    expect(port.edit.apply("9000")).toEqual({ ok: true });
    expect(controller.getValue("api.port")).toBe(9000);

    const host = field(api.fields, "host");
    if (host.edit?.kind !== "text") throw new Error("expected text");
    expect(host.edit.apply("0.0.0.0")).toEqual({ ok: true });
    expect(field(buildSection("api", env).fields, "host").display).toBe("0.0.0.0");

    const bearer = field(api.fields, "apiKey");
    if (bearer.edit?.kind !== "text") throw new Error("expected text");
    expect(bearer.edit.apply("tok-secret-1234567890")).toEqual({ ok: true });
    expect(field(buildSection("api", env).fields, "apiKey").display).toBe("tok-…7890");
  });

  it("Agent: timezone, retry mode, max tool chars, nullable context block limit", () => {
    const { env, controller } = makeEnv();
    const agent = buildSection("agent", env);
    expect(agent.title).toBe("agent");
    expect(labels(agent.fields)).toEqual([
      "Timezone",
      "Provider retry mode",
      "Max tool result chars",
      "Context block limit",
      "Back",
    ]);
    expect(field(agent.fields, "timezone").display).toBe("UTC");
    expect(field(agent.fields, "providerRetryMode").display).toBe("standard");
    expect(field(agent.fields, "maxToolResultChars").display).toBe("16000");
    expect(field(agent.fields, "contextBlockLimit").display).toBe("(none)");

    const timezone = field(agent.fields, "timezone");
    if (timezone.edit?.kind !== "text") throw new Error("expected text");
    expect(timezone.edit.apply("Asia/Tashkent")).toEqual({ ok: true });
    expect(controller.getValue("agents.defaults.timezone")).toBe("Asia/Tashkent");

    const retry = field(agent.fields, "providerRetryMode");
    if (retry.edit?.kind !== "choice") throw new Error("expected choice");
    expect(retry.edit.choices).toEqual(["standard", "persistent"]);
    expect(retry.edit.apply("persistent")).toEqual({ ok: true });

    const limit = field(agent.fields, "contextBlockLimit");
    if (limit.edit?.kind !== "number") throw new Error("expected number");
    expect(limit.edit.nullable).toBe(true);
    expect(limit.edit.apply("4096")).toEqual({ ok: true });
    expect(field(buildSection("agent", env).fields, "contextBlockLimit").display).toBe("4096");
    expect(limit.edit.apply("")).toEqual({ ok: true });
    expect(controller.getValue("agents.defaults.contextBlockLimit")).toBeNull();
  });
});

describe("settings registry — providers, skills, usage, advanced", () => {
  it("lists routing plus every provider with its key state", () => {
    const { env, controller } = makeEnv();
    const providers = buildSection("providers", env);
    expect(providers.title).toBe("providers");
    expect(providers.heading).toBe("Provider / API keys");
    expect(providers.fields[0]?.label).toBe("Provider routing");
    expect(providers.fields[0]?.display).toBe("auto (anthropic)");
    const anthropic = field(providers.fields, "provider.anthropic");
    expect(anthropic.label).toBe("Anthropic");
    expect(anthropic.display).toBe("sk-a…7890");
    expect(anthropic.opens).toBe("provider:anthropic");
    expect(anthropic.edit).toBeUndefined();
    expect(field(providers.fields, "provider.openai").display).toBe("(not set)");
    expect(field(providers.fields, "provider.ollama").display).toBe("(not set) · local");
    expect(providers.fields[providers.fields.length - 1]?.edit?.kind).toBe("back");

    const routing = providers.fields[0];
    if (routing?.edit?.kind !== "choice") throw new Error("expected choice");
    expect(routing.edit.choices[0]).toBe("auto");
    expect(routing.edit.choices).toContain("anthropic");
    expect(routing.edit.apply("anthropic")).toEqual({ ok: true });
    expect(controller.overview().provider).toBe("anthropic");
  });

  it("groups configured providers first, then a divider and unconfigured providers", () => {
    const { env, controller } = makeEnv();
    controller.setApiKey("openrouter", "sk-or-test-1234567890");
    controller.addModel("ollama", { id: "llama3.2" });
    controller.setValue("providers.custom.apiBase", "https://example.com/v1");

    const providers = buildSection("providers", env);
    const ids = providers.fields.map((f) => f.id);
    const dividerIndex = ids.indexOf("separator.providers");
    expect(dividerIndex).toBeGreaterThan(0);

    const configuredIds = ids.slice(1, dividerIndex);
    expect(configuredIds).toEqual([
      "provider.custom",
      "provider.openrouter",
      "provider.anthropic",
      "provider.ollama",
    ]);
    const divider = providers.fields[dividerIndex];
    expect(divider?.separator).toBe(true);
    expect(divider?.edit).toBeUndefined();

    const unconfiguredIds = ids.slice(dividerIndex + 1, -1);
    expect(unconfiguredIds).toContain("provider.openai");
    expect(unconfiguredIds).toContain("provider.deepseek");
    expect(unconfiguredIds).toContain("provider.tokenrouter");
    expect(unconfiguredIds).not.toContain("provider.anthropic");
    expect(providers.fields[providers.fields.length - 1]?.edit?.kind).toBe("back");
  });

  it("provider detail shows the API key, model rows and Add model…", () => {
    const { env, controller, addedModel, editedModel } = makeEnv();
    const detail = buildSection("provider:anthropic", env);
    expect(detail.id).toBe("provider:anthropic");
    expect(detail.title).toBe("providers / Anthropic");
    expect(detail.heading).toBe("Anthropic");
    expect(labels(detail.fields)).toEqual(["API key", "claude-sonnet", "Add model…", "Back"]);

    const key = field(detail.fields, "apiKey");
    expect(key.display).toBe("sk-a…7890");
    if (key.edit?.kind !== "text") throw new Error("expected masked text edit");
    expect(key.edit.masked).toBe(true);
    expect(key.edit.apply("sk-new-key-abcdefghij")).toEqual({ ok: true });
    expect(controller.getValue("providers.anthropic.apiKey")).toBe("sk-new-key-abcdefghij");

    const modelRow = field(detail.fields, "model.claude-sonnet");
    expect(modelRow.display).toBe("inherit defaults");
    if (modelRow.edit?.kind !== "action") throw new Error("expected action");
    modelRow.edit.run();
    expect(editedModel()).toEqual({ provider: "anthropic", modelId: "claude-sonnet" });

    const add = field(detail.fields, "add-model");
    if (add.edit?.kind !== "action") throw new Error("expected action");
    add.edit.run();
    expect(addedModel()).toBe("anthropic");
  });

  it("provider detail summarizes display names, generation overrides and empty model lists", () => {
    const { env, controller } = makeEnv();
    const added = controller.addModel("anthropic", {
      id: "claude-haiku",
      displayName: "Claude Haiku",
      maxTokens: 4096,
      contextWindowTokens: 200000,
      temperature: 0.4,
      reasoningEffort: "high",
      reasoningVariants: ["low", "high"],
      modalities: ["audio", "image"],
    });
    expect(added).toEqual({ ok: true });
    const detail = buildSection("provider:anthropic", env);
    const haiku = field(detail.fields, "model.claude-haiku");
    expect(haiku.label).toBe("Claude Haiku");
    expect(haiku.display).toBe(
      "claude-haiku · max 4096 · ctx 200000 · t 0.4 · effort high · variants low/high · modalities text/image/audio",
    );

    const openai = buildSection("provider:openai", env);
    expect(labels(openai.fields)).toEqual([
      "API key",
      "(no models configured)",
      "Add model…",
      "Back",
    ]);
    expect(buildSection("provider:unknown", env).id).toBe("root");
  });

  it("root Model Configurations summarizes configured providers and models", () => {
    const { env, controller } = makeEnv();
    controller.addModel("openai", { id: "gpt-5" });
    controller.addModel("anthropic", { id: "claude-haiku" });
    const root = buildSection("root", env);
    const row = field(root.fields, "model");
    expect(row.label).toBe("Model Configurations");
    expect(row.display).toBe("2 providers · 3 models");

    // Display names/effort belong to chat, not the configuration summary.
    controller.updateModel("anthropic", "claude-sonnet", {
      id: "claude-sonnet",
      displayName: "Claude Sonnet",
      reasoningEffort: "medium",
    });
    expect(field(buildSection("root", env).fields, "model").display).toBe("2 providers · 3 models");
  });

  it("Skills lists the available skills read-only and ends with Back", () => {
    const { env } = makeEnv();
    const skills = buildSection("skills", env);
    expect(skills.heading).toBe("Skills");
    const names = labels(skills.fields);
    expect(names.length).toBeGreaterThan(1);
    expect(names[names.length - 1]).toBe("Back");
    expect(names).toContain("memory");
    expect(field(skills.fields, "skill.memory").edit).toBeUndefined();
  });

  it("Usage prints the session summary lines read-only", () => {
    const { env } = makeEnv();
    const usage = buildSection("usage", env);
    expect(usage.fields[0]?.label).toBe("Session usage (3 calls, last model: claude-sonnet):");
    expect(labels(usage.fields)).toContain("Total tokens:      13,686");
    expect(usage.fields[usage.fields.length - 1]?.label).toBe("Back");
  });

  it("Advanced gets and sets a raw dotted path", () => {
    const { env, controller, advancedPath } = makeEnv();
    const advanced = buildSection("advanced", env);
    expect(labels(advanced.fields)).toEqual(["Path", "Value", "Back"]);
    expect(field(advanced.fields, "path").display).toBe("(none)");
    expect(field(advanced.fields, "value").display).toBe("(set a path first)");

    const valueField = field(advanced.fields, "value");
    if (valueField.edit?.kind !== "text") throw new Error("expected text");
    expect(valueField.edit.apply("1").ok).toBe(false);

    const pathField = field(advanced.fields, "path");
    if (pathField.edit?.kind !== "text") throw new Error("expected text");
    expect(pathField.edit.apply("api.port")).toEqual({ ok: true });
    expect(advancedPath()).toBe("api.port");
    const rebuilt = buildSection("advanced", env);
    expect(field(rebuilt.fields, "path").display).toBe("api.port");
    expect(field(rebuilt.fields, "value").display).toBe("8900");

    const setValue = field(rebuilt.fields, "value");
    if (setValue.edit?.kind !== "text") throw new Error("expected text");
    expect(setValue.edit.apply("9000")).toEqual({ ok: true });
    expect(controller.getValue("api.port")).toBe(9000);

    if (pathField.edit?.kind !== "text") throw new Error("expected text");
    expect(pathField.edit.apply("nope.missing")).toEqual({ ok: true });
    const unknown = buildSection("advanced", env);
    expect(field(unknown.fields, "value").display).toBe("(unknown path)");
  });

  it("an unknown section id falls back to the root", () => {
    const { env } = makeEnv();
    expect(buildSection("does-not-exist", env).id).toBe("root");
  });
});

describe("model wizard helpers", () => {
  it("has the expected step order and initial drafts", () => {
    expect([...MODEL_WIZARD_STEPS]).toEqual([
      "id",
      "displayName",
      "modalities",
      "variants",
      "effort",
      "maxTokens",
      "contextWindow",
      "temperature",
      "review",
    ]);
    const fresh = initialModelDraft();
    expect(fresh).toEqual({
      id: "",
      displayName: "",
      modalities: ["text"],
      reasoningVariants: ["none", "low", "medium", "high", "xhigh", "max"],
      reasoningEffort: "inherit",
      maxTokens: "",
      contextWindowTokens: "",
      temperature: "",
    });

    const existing = initialModelDraft({
      id: "claude-sonnet",
      displayName: "Claude Sonnet",
      maxTokens: 4096,
      temperature: 0.4,
      reasoningEffort: null,
      reasoningVariants: ["high", "low", "high"],
      modalities: ["image", "text", "image"],
    });
    expect(existing).toEqual({
      id: "claude-sonnet",
      displayName: "Claude Sonnet",
      modalities: ["text", "image"],
      reasoningVariants: ["none", "low", "high"],
      reasoningEffort: "none",
      maxTokens: "4096",
      contextWindowTokens: "",
      temperature: "0.4",
    });
    expect(
      initialModelDraft({ id: "m", reasoningEffort: "high", reasoningVariants: ["low"] })
        .reasoningEffort,
    ).toBe("inherit");
  });

  it("validates ids, duplicates, numbers, temperature and effort consistency", () => {
    const base = initialModelDraft();
    expect(validateModelStep("id", base).ok).toBe(false);
    expect(validateModelStep("id", { ...base, id: "  claude-x " }).ok).toBe(true);
    expect(
      validateModelStep("id", { ...base, id: "claude-x" }, { existingIds: ["claude-x"] }).ok,
    ).toBe(false);
    expect(
      validateModelStep(
        "id",
        { ...base, id: "claude-x" },
        { existingId: "claude-x", existingIds: ["claude-x"] },
      ).ok,
    ).toBe(true);

    expect(validateModelStep("maxTokens", { ...base, maxTokens: "" }).ok).toBe(true);
    expect(validateModelStep("maxTokens", { ...base, maxTokens: "4096" }).ok).toBe(true);
    expect(validateModelStep("maxTokens", { ...base, maxTokens: "abc" }).ok).toBe(false);
    expect(validateModelStep("maxTokens", { ...base, maxTokens: "0" }).ok).toBe(false);
    expect(validateModelStep("contextWindow", { ...base, contextWindowTokens: "1.5" }).ok).toBe(
      false,
    );

    expect(validateModelStep("temperature", { ...base, temperature: "" }).ok).toBe(true);
    expect(validateModelStep("temperature", { ...base, temperature: "1.25" }).ok).toBe(true);
    expect(validateModelStep("temperature", { ...base, temperature: "2.1" }).ok).toBe(false);
    expect(validateModelStep("temperature", { ...base, temperature: "-0.1" }).ok).toBe(false);
    expect(validateModelStep("temperature", { ...base, temperature: "warm" }).ok).toBe(false);

    expect(validateModelStep("modalities", base).ok).toBe(true);
    expect(
      validateModelStep("modalities", { ...base, modalities: ["text", "image", "video"] }).ok,
    ).toBe(true);
    expect(validateModelStep("modalities", { ...base, modalities: ["image"] })).toEqual({
      ok: false,
      error: "Text modality cannot be disabled.",
    });

    expect(
      validateModelStep("effort", {
        ...base,
        reasoningVariants: ["low"],
        reasoningEffort: "high",
      }).ok,
    ).toBe(false);
    expect(
      validateModelStep("effort", {
        ...base,
        reasoningVariants: ["low"],
        reasoningEffort: "inherit",
      }).ok,
    ).toBe(true);
    expect(
      validateModelStep("effort", {
        ...base,
        reasoningVariants: ["low"],
        reasoningEffort: "none",
      }).ok,
    ).toBe(false);
    expect(
      validateModelStep("effort", {
        ...base,
        reasoningVariants: ["none", "low", "xhigh", "max"],
        reasoningEffort: "max",
      }).ok,
    ).toBe(true);
  });

  it("maps the draft to controller input and lists effort choices", () => {
    const draft = {
      ...initialModelDraft(),
      id: "  claude-sonnet  ",
      displayName: " Claude Sonnet ",
      modalities: ["video", "text", "image"] as ("text" | "image" | "video" | "audio")[],
      reasoningVariants: ["high", "low"] as (
        | "none"
        | "low"
        | "medium"
        | "high"
        | "xhigh"
        | "max"
      )[],
      reasoningEffort: "high" as const,
      maxTokens: "4096",
      contextWindowTokens: "200000",
      temperature: "0.4",
    };
    expect(buildModelInput(draft)).toEqual({
      id: "claude-sonnet",
      displayName: "Claude Sonnet",
      modalities: ["text", "image", "video"],
      reasoningVariants: ["low", "high"],
      reasoningEffort: "high",
      maxTokens: 4096,
      contextWindowTokens: 200000,
      temperature: 0.4,
    });
    expect(buildModelInput({ ...initialModelDraft(), id: "m", reasoningEffort: "none" })).toEqual({
      id: "m",
      modalities: ["text"],
      reasoningVariants: ["none", "low", "medium", "high", "xhigh", "max"],
      reasoningEffort: null,
    });
    expect(
      buildModelInput({ ...initialModelDraft(), id: "m", reasoningEffort: "inherit" }),
    ).toEqual({
      id: "m",
      modalities: ["text"],
      reasoningVariants: ["none", "low", "medium", "high", "xhigh", "max"],
    });
    expect(
      buildModelInput({ ...initialModelDraft(), id: "m", modalities: ["image"] }),
    ).toMatchObject({ modalities: ["text", "image"] });

    expect(effortChoices(["high", "low"])).toEqual(["inherit", "low", "high"]);
    expect(effortChoices(["none", "xhigh", "max"])).toEqual(["inherit", "none", "xhigh", "max"]);
    expect(effortChoices([])).toEqual(["inherit"]);
  });

  it("renders review rows with inherited defaults made explicit", () => {
    const draft = initialModelDraft();
    const rows = modelReviewRows(
      "Anthropic",
      { ...draft, id: "claude-x" },
      {
        maxTokens: 8192,
        contextWindowTokens: 65536,
        temperature: 0.1,
      },
    );
    expect(rows).toContainEqual({ label: "Provider", value: "Anthropic" });
    expect(rows).toContainEqual({ label: "Display name", value: "(uses model id)" });
    expect(rows).toContainEqual({ label: "Modalities", value: "text" });
    expect(rows).toContainEqual({
      label: "Reasoning variants",
      value: "none, low, medium, high, xhigh, max",
    });
    expect(rows).toContainEqual({ label: "Reasoning effort", value: "inherit (global default)" });
    expect(rows).toContainEqual({ label: "Max tokens", value: "inherit (8192)" });
    expect(rows).toContainEqual({ label: "Context window", value: "inherit (65536)" });
    expect(rows).toContainEqual({ label: "Temperature", value: "inherit (0.1)" });
  });
});

describe("onboarding helpers", () => {
  it("curated list covers the common providers and ends with Other…", () => {
    const names = CURATED_PROVIDERS.map((p) => p.name);
    expect(names).toContain("anthropic");
    expect(names).toContain("openai");
    expect(names).toContain("ollama");
    const rows = providerRows();
    expect(rows.length).toBe(CURATED_PROVIDERS.length + 1);
    expect(rows[rows.length - 1]?.other).toBe(true);
    expect(rows[rows.length - 1]?.label).toBe("Other…");
    const anthropic = rows.find((r) => r.name === "anthropic");
    expect(anthropic?.hint).toBe("API key needed");
    expect(anthropic?.defaultModel).toBe("claude-opus-4-5");
    const ollama = rows.find((r) => r.name === "ollama");
    expect(ollama?.hint).toBe("local, no key");
    expect(ollama?.needsKey).toBe(false);
    const openrouter = rows.find((r) => r.name === "openrouter");
    expect(openrouter?.hint).toBe("many models, one key");
  });

  it("knows which providers need a key", () => {
    expect(providerNeedsKey("anthropic")).toBe(true);
    expect(providerNeedsKey("ollama")).toBe(false);
  });

  it("resolves typed provider names through the registry", () => {
    const groq = providerFromName("groq");
    expect(groq?.name).toBe("groq");
    expect(groq?.needsKey).toBe(true);
    expect(groq?.defaultModel).toBe("");
    expect(providerFromName("ollama")?.needsKey).toBe(false);
    expect(providerFromName("not-a-provider")).toBeNull();
  });
});
