import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadConfig } from "../src/config/loader.js";
import { ConfigSchema } from "../src/config/schema.js";
import { SettingsController, maskKey } from "../src/config/settings.js";

let tmpDir: string;
let configPath: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "tarantul-settings-test-"));
  configPath = join(tmpDir, "config.json");
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

describe("maskKey", () => {
  it("reports unset keys", () => {
    expect(maskKey("")).toBe("(not set)");
  });

  it("masks short keys entirely", () => {
    expect(maskKey("sk-123")).toBe("•".repeat(6));
  });

  it("masks long keys with head/tail", () => {
    expect(maskKey("sk-abcdefghijklmnop")).toBe("sk-a…mnop");
  });
});

describe("SettingsController", () => {
  it("setModel persists to disk and survives reload", () => {
    const cfg = ConfigSchema.parse({});
    const settings = new SettingsController(cfg, configPath);

    const result = settings.setModel("gpt-4o");
    expect(result.ok).toBe(true);
    expect(cfg.agents.defaults.model).toBe("gpt-4o");

    const reloaded = loadConfig(configPath);
    expect(reloaded.agents.defaults.model).toBe("gpt-4o");
  });

  it("setApiKey persists to disk and survives reload", () => {
    const cfg = ConfigSchema.parse({});
    const settings = new SettingsController(cfg, configPath);

    const result = settings.setApiKey("anthropic", "sk-ant-test");
    expect(result.ok).toBe(true);
    expect(cfg.providers.anthropic.apiKey).toBe("sk-ant-test");

    const reloaded = loadConfig(configPath);
    expect(reloaded.providers.anthropic.apiKey).toBe("sk-ant-test");
  });

  it("setApiKey rejects unknown providers", () => {
    const cfg = ConfigSchema.parse({});
    const settings = new SettingsController(cfg, configPath);

    const result = settings.setApiKey("not-a-provider", "sk-test");
    expect(result.ok).toBe(false);
  });

  it("setTemperature persists to disk", () => {
    const cfg = ConfigSchema.parse({});
    const settings = new SettingsController(cfg, configPath);

    const result = settings.setTemperature(0.7);
    expect(result.ok).toBe(true);
    expect(cfg.agents.defaults.temperature).toBe(0.7);

    const reloaded = loadConfig(configPath);
    expect(reloaded.agents.defaults.temperature).toBe(0.7);
  });

  it("setTemperature rejects out-of-range values and leaves cfg unchanged", () => {
    const cfg = ConfigSchema.parse({});
    const settings = new SettingsController(cfg, configPath);

    const before = cfg.agents.defaults.temperature;
    const result = settings.setTemperature(9);
    expect(result.ok).toBe(false);
    expect(cfg.agents.defaults.temperature).toBe(before);
  });

  it("setValue applies a valid dotted path with type coercion", () => {
    const cfg = ConfigSchema.parse({});
    const settings = new SettingsController(cfg, configPath);

    const result = settings.setValue("agents.defaults.maxTokens", "4096");
    expect(result.ok).toBe(true);
    expect(cfg.agents.defaults.maxTokens).toBe(4096);

    const reloaded = loadConfig(configPath);
    expect(reloaded.agents.defaults.maxTokens).toBe(4096);
  });

  it("setValue rejects invalid values and leaves cfg unchanged", () => {
    const cfg = ConfigSchema.parse({});
    const settings = new SettingsController(cfg, configPath);

    const before = cfg.agents.defaults.temperature;
    const result = settings.setValue("agents.defaults.temperature", "9");
    expect(result.ok).toBe(false);
    expect(cfg.agents.defaults.temperature).toBe(before);
  });

  it("setValue rejects unknown paths", () => {
    const cfg = ConfigSchema.parse({});
    const settings = new SettingsController(cfg, configPath);

    const result = settings.setValue("agents.defaults.doesNotExist", "1");
    expect(result.ok).toBe(false);
  });

  it("setValue preserves sibling object identity (in-place mutation)", () => {
    const cfg = ConfigSchema.parse({});
    const defaultsRef = cfg.agents.defaults;
    const settings = new SettingsController(cfg, configPath);

    settings.setValue("agents.defaults.maxTokens", "1234");
    expect(cfg.agents.defaults).toBe(defaultsRef);
    expect(cfg.agents.defaults.maxTokens).toBe(1234);
  });

  it("onProviderChange fires for setApiKey", () => {
    const cfg = ConfigSchema.parse({});
    let fired = 0;
    const settings = new SettingsController(cfg, configPath, {
      onProviderChange: () => fired++,
    });

    settings.setApiKey("anthropic", "sk-ant-test");
    expect(fired).toBe(1);
  });

  it("onProviderChange fires for setProvider", () => {
    const cfg = ConfigSchema.parse({});
    let fired = 0;
    const settings = new SettingsController(cfg, configPath, {
      onProviderChange: () => fired++,
    });

    settings.setProvider("openai");
    expect(fired).toBe(1);
  });

  it("onProviderChange fires when a model change resolves to a different provider", () => {
    const cfg = ConfigSchema.parse({
      providers: {
        anthropic: { apiKey: "sk-ant-test" },
        openai: { apiKey: "sk-openai-test" },
      },
    });
    let fired = 0;
    const settings = new SettingsController(cfg, configPath, {
      onProviderChange: () => fired++,
    });

    // Default model already resolves to anthropic (its key is configured),
    // so switching to another anthropic model is not a provider change.
    settings.setModel("anthropic/claude-opus-4");
    expect(fired).toBe(0);
    settings.setModel("gpt-4o");
    expect(fired).toBe(1);
    settings.setModel("anthropic/claude-opus-4");
    expect(fired).toBe(2);
  });

  it("onProviderChange does not fire for setTemperature/setMaxTokens", () => {
    const cfg = ConfigSchema.parse({});
    let fired = 0;
    const settings = new SettingsController(cfg, configPath, {
      onProviderChange: () => fired++,
    });

    settings.setTemperature(0.5);
    settings.setMaxTokens(2048);
    settings.setContextWindow(32_000);
    settings.setMaxToolIterations(50);
    settings.setReasoningEffort("high");
    expect(fired).toBe(0);
  });

  it("effectiveReasoningEffort prefers the active model override over the default", () => {
    const cfg = ConfigSchema.parse({
      agents: { defaults: { model: "anthropic/claude-sonnet", reasoningEffort: "medium" } },
      providers: {
        anthropic: {
          apiKey: "sk-ant-abcdefgh",
          models: [{ id: "claude-sonnet", reasoningEffort: "high" }, { id: "claude-haiku" }],
        },
      },
    });
    const settings = new SettingsController(cfg, configPath);

    expect(settings.effectiveReasoningEffort()).toBe("high");
    settings.setActiveModel("anthropic", "claude-haiku");
    expect(settings.effectiveReasoningEffort()).toBe("medium");
    settings.setReasoningEffort(null);
    expect(settings.effectiveReasoningEffort()).toBeNull();
  });

  it("activeModelReasoningChoices / setActiveModelReasoningEffort honor model variants", () => {
    const cfg = ConfigSchema.parse({
      agents: {
        defaults: {
          provider: "anthropic",
          model: "claude-sonnet",
          reasoningEffort: "medium",
        },
      },
      providers: {
        anthropic: {
          apiKey: "sk-ant-abcdefgh",
          models: [
            { id: "claude-sonnet", reasoningVariants: ["none", "low", "high"] },
            { id: "claude-haiku" },
          ],
        },
      },
    });
    const settings = new SettingsController(cfg, configPath);

    expect(settings.activeModelReasoningChoices()).toEqual(["none", "low", "high"]);
    const rejected = settings.setActiveModelReasoningEffort("medium");
    expect(rejected.ok).toBe(false);
    if (rejected.ok) throw new Error("expected rejection");
    expect(rejected.error).toContain("none, low, high");
    expect(settings.effectiveReasoningEffort()).toBe("medium");

    expect(settings.setActiveModelReasoningEffort("high")).toEqual({ ok: true });
    expect(cfg.providers.anthropic.models[0]?.reasoningEffort).toBe("high");
    expect(settings.effectiveReasoningEffort()).toBe("high");
    expect(loadConfig(configPath).providers.anthropic.models[0]?.reasoningEffort).toBe("high");

    expect(settings.setActiveModelReasoningEffort(null)).toEqual({ ok: true });
    expect(cfg.providers.anthropic.models[0]?.reasoningEffort).toBeNull();
    expect(settings.effectiveReasoningEffort()).toBeNull();

    settings.setActiveModel("anthropic", "claude-haiku");
    expect(settings.activeModelReasoningChoices()).toEqual([
      "none",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(settings.setActiveModelReasoningEffort("xhigh")).toEqual({ ok: true });
    expect(cfg.providers.anthropic.models[1]?.reasoningEffort).toBe("xhigh");
    expect(settings.setActiveModelReasoningEffort("max")).toEqual({ ok: true });
    expect(cfg.providers.anthropic.models[1]?.reasoningEffort).toBe("max");
  });

  it("/effort falls back to the global default without a model entry; variants gate every level", () => {
    const cfg = ConfigSchema.parse({
      agents: { defaults: { provider: "anthropic", model: "ghost" } },
      providers: {
        anthropic: {
          apiKey: "sk-ant-abcdefgh",
          models: [
            { id: "locked", reasoningVariants: [] },
            { id: "off-only", reasoningVariants: ["none"] },
          ],
        },
      },
    });
    const settings = new SettingsController(cfg, configPath);

    expect(settings.setActiveModelReasoningEffort("low")).toEqual({ ok: true });
    expect(cfg.agents.defaults.reasoningEffort).toBe("low");
    expect(loadConfig(configPath).agents.defaults.reasoningEffort).toBe("low");

    settings.setActiveModel("anthropic", "locked");
    expect(settings.activeModelReasoningChoices()).toEqual([]);
    const blocked = settings.setActiveModelReasoningEffort("low");
    expect(blocked.ok).toBe(false);
    if (blocked.ok) throw new Error("expected rejection");
    expect(blocked.error).toContain("allowed: no variants");
    expect(settings.setActiveModelReasoningEffort(null).ok).toBe(false);

    settings.setActiveModel("anthropic", "off-only");
    expect(settings.activeModelReasoningChoices()).toEqual(["none"]);
    expect(settings.setActiveModelReasoningEffort("low").ok).toBe(false);
    expect(settings.setActiveModelReasoningEffort(null)).toEqual({ ok: true });
    expect(cfg.providers.anthropic.models[1]?.reasoningEffort).toBeNull();
  });

  it("overview reflects live mutations", () => {
    const cfg = ConfigSchema.parse({
      providers: { anthropic: { apiKey: "sk-ant-abcdefgh" } },
    });
    const settings = new SettingsController(cfg, configPath);

    settings.setModel("anthropic/claude-opus-4");
    const overview = settings.overview();
    expect(overview.model).toBe("anthropic/claude-opus-4");
    expect(overview.resolvedProvider).toBe("anthropic");
    expect(overview.keyMasked).not.toBe("(not set)");
  });

  it("providerList reports hasKey per provider", () => {
    const cfg = ConfigSchema.parse({
      providers: { anthropic: { apiKey: "sk-ant-test" } },
    });
    const settings = new SettingsController(cfg, configPath);

    const list = settings.providerList();
    const anthropic = list.find((p) => p.name === "anthropic");
    const openai = list.find((p) => p.name === "openai");
    expect(anthropic?.hasKey).toBe(true);
    expect(openai?.hasKey).toBe(false);
  });
});

describe("SettingsController — model entries", () => {
  it("addModel persists a new entry with display name and normalized variants", () => {
    const cfg = ConfigSchema.parse({ providers: { anthropic: { apiKey: "k" } } });
    const settings = new SettingsController(cfg, configPath);

    const result = settings.addModel("anthropic", {
      id: "  claude-sonnet  ",
      displayName: " Claude Sonnet ",
      maxTokens: 4096,
      contextWindowTokens: 200000,
      temperature: 0.4,
      reasoningEffort: "high",
      reasoningVariants: ["high", "low", "high"],
      modalities: ["audio", "image", "audio"],
    });
    expect(result).toEqual({ ok: true });
    const entry = cfg.providers.anthropic.models[0];
    expect(entry?.id).toBe("claude-sonnet");
    expect(entry?.displayName).toBe("Claude Sonnet");
    expect(entry?.maxTokens).toBe(4096);
    expect(entry?.contextWindowTokens).toBe(200000);
    expect(entry?.temperature).toBe(0.4);
    expect(entry?.reasoningEffort).toBe("high");
    expect(entry?.reasoningVariants).toEqual(["low", "high"]);
    expect(entry?.modalities).toEqual(["text", "image", "audio"]);

    const reloaded = loadConfig(configPath);
    expect(reloaded.providers.anthropic.models[0]?.displayName).toBe("Claude Sonnet");
    expect(reloaded.providers.anthropic.models[0]?.reasoningVariants).toEqual(["low", "high"]);
    expect(reloaded.providers.anthropic.models[0]?.modalities).toEqual(["text", "image", "audio"]);
  });

  it("addModel rejects duplicates, unknown providers, empty ids and invalid fields", () => {
    const cfg = ConfigSchema.parse({
      providers: { anthropic: { apiKey: "k", models: [{ id: "claude-sonnet" }] } },
    });
    const settings = new SettingsController(cfg, configPath);

    expect(settings.addModel("anthropic", { id: "claude-sonnet" }).ok).toBe(false);
    expect(settings.addModel("nope", { id: "m" }).ok).toBe(false);
    expect(settings.addModel("anthropic", { id: "   " }).ok).toBe(false);
    expect(
      settings.addModel("anthropic", {
        id: "m",
        reasoningEffort: "high",
        reasoningVariants: ["low"],
      }).ok,
    ).toBe(false);
    expect(settings.addModel("anthropic", { id: "m2", maxTokens: -1 }).ok).toBe(false);
    expect(cfg.providers.anthropic.models.map((m) => m.id)).toEqual(["claude-sonnet"]);
  });

  it("updateModel edits fields, clears omitted overrides and preserves unmanaged ones", () => {
    const cfg = ConfigSchema.parse({
      providers: {
        anthropic: {
          apiKey: "k",
          models: [
            {
              id: "m",
              displayName: "Old",
              maxTokens: 100,
              maxToolIterations: 42,
              reasoningEffort: "low",
              reasoningVariants: ["low", "medium"],
              modalities: ["text", "image"],
            },
          ],
        },
      },
    });
    const settings = new SettingsController(cfg, configPath);

    const result = settings.updateModel("anthropic", "m", {
      id: "m2",
      displayName: "",
      reasoningEffort: null,
      reasoningVariants: ["high", "none"],
      modalities: ["video"],
    });
    expect(result).toEqual({ ok: true });
    const entry = cfg.providers.anthropic.models[0];
    expect(entry?.id).toBe("m2");
    expect(entry?.maxToolIterations).toBe(42);
    expect(entry?.displayName).toBeUndefined();
    expect(entry?.maxTokens).toBeUndefined();
    expect(entry?.reasoningEffort).toBeNull();
    expect(entry?.reasoningVariants).toEqual(["none", "high"]);
    expect(entry?.modalities).toEqual(["text", "video"]);
  });

  it("rejects an effort (including none) outside the model's variants", () => {
    const cfg = ConfigSchema.parse({
      providers: {
        anthropic: {
          apiKey: "k",
          models: [{ id: "m", reasoningEffort: "low", reasoningVariants: ["low"] }],
        },
      },
    });
    const settings = new SettingsController(cfg, configPath);
    expect(
      settings.updateModel("anthropic", "m", {
        id: "m",
        reasoningEffort: null,
        reasoningVariants: ["low"],
      }).ok,
    ).toBe(false);
    expect(
      settings.updateModel("anthropic", "m", {
        id: "m",
        reasoningEffort: "xhigh",
        reasoningVariants: ["low", "none"],
      }).ok,
    ).toBe(false);
    expect(
      settings.updateModel("anthropic", "m", {
        id: "m",
        reasoningEffort: "xhigh",
        reasoningVariants: ["none", "low", "xhigh", "max"],
      }),
    ).toEqual({ ok: true });
    expect(cfg.providers.anthropic.models[0]?.reasoningEffort).toBe("xhigh");
    expect(cfg.providers.anthropic.models[0]?.reasoningVariants).toEqual([
      "none",
      "low",
      "xhigh",
      "max",
    ]);
  });

  it("updateModel rejects duplicates / missing entries and keeps unmanaged traits valid", () => {
    const cfg = ConfigSchema.parse({
      providers: {
        anthropic: {
          apiKey: "k",
          models: [{ id: "a" }, { id: "b", providerRetryMode: "persistent" }],
        },
      },
    });
    const settings = new SettingsController(cfg, configPath);

    expect(settings.updateModel("anthropic", "missing", { id: "x" }).ok).toBe(false);
    expect(settings.updateModel("anthropic", "a", { id: "b" }).ok).toBe(false);
    expect(settings.updateModel("anthropic", "b", { id: "b" })).toEqual({ ok: true });
    expect(cfg.providers.anthropic.models[1]?.providerRetryMode).toBe("persistent");
  });

  it("renaming the active model updates agents.defaults.model; other models leave it", () => {
    const cfg = ConfigSchema.parse({
      agents: { defaults: { provider: "anthropic", model: "claude-sonnet" } },
      providers: {
        anthropic: {
          apiKey: "k",
          models: [{ id: "claude-sonnet" }, { id: "claude-haiku" }],
        },
      },
    });
    const settings = new SettingsController(cfg, configPath);

    settings.updateModel("anthropic", "claude-haiku", { id: "claude-haiku-2" });
    expect(cfg.agents.defaults.model).toBe("claude-sonnet");

    settings.updateModel("anthropic", "claude-sonnet", { id: "claude-sonnet-2" });
    expect(cfg.agents.defaults.model).toBe("claude-sonnet-2");
  });

  it("display-name helpers resolve configured names and fall back to null", () => {
    const cfg = ConfigSchema.parse({
      agents: { defaults: { provider: "anthropic", model: "claude-sonnet" } },
      providers: {
        anthropic: {
          apiKey: "k",
          models: [{ id: "claude-sonnet", displayName: "Claude Sonnet" }, { id: "claude-haiku" }],
        },
      },
    });
    const settings = new SettingsController(cfg, configPath);

    expect(settings.providerModelEntries("anthropic").length).toBe(2);
    expect(settings.modelDisplayName("anthropic", "claude-sonnet")).toBe("Claude Sonnet");
    expect(settings.modelDisplayName("anthropic", "anthropic/claude-sonnet")).toBe("Claude Sonnet");
    expect(settings.modelDisplayName("anthropic", "claude-haiku")).toBeNull();
    expect(settings.modelDisplayName("nope", "claude-sonnet")).toBeNull();
    expect(settings.activeModelDisplayName()).toBe("Claude Sonnet");

    settings.setActiveModel("anthropic", "claude-haiku");
    expect(settings.activeModelDisplayName()).toBeNull();
  });

  it("addModel and updateModel fire onProviderChange", () => {
    const cfg = ConfigSchema.parse({ providers: { anthropic: { apiKey: "k" } } });
    let fired = 0;
    const settings = new SettingsController(cfg, configPath, {
      onProviderChange: () => fired++,
    });

    settings.addModel("anthropic", { id: "m" });
    settings.updateModel("anthropic", "m", { id: "m" });
    expect(fired).toBe(2);
  });
});
