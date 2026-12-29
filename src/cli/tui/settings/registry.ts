import { formatUsageSummary, getSessionUsage } from "../../../agent/usage.js";
import {
  type ModelConfig,
  REASONING_VARIANTS,
  type ReasoningEffort,
  normalizeModalities,
} from "../../../config/schema.js";
import {
  type ProviderListEntry,
  type SettingsController,
  type SettingsResult,
  maskKey,
} from "../../../config/settings.js";
import type { Session } from "../../../session/manager.js";
import type { SkillsLoader } from "../../../skills/index.js";

/**
 * Declarative settings sections over {@link SettingsController}.
 *
 * Every row knows how to show its current value and how to edit it; the view
 * renders sections, owns navigation and applies edits, so the field list here
 * stays testable without a renderer. Mutations always go through the
 * controller, which validates against the config schema and persists.
 */

export type SettingsEdit =
  | { kind: "toggle"; value: () => boolean; apply: (next: boolean) => SettingsResult }
  | {
      kind: "text";
      initial: () => string;
      /** Secret: the value is masked on screen and never pre-filled. */
      masked?: boolean;
      apply: (raw: string) => SettingsResult;
    }
  | {
      kind: "number";
      initial: () => string;
      nullable?: boolean;
      apply: (raw: string) => SettingsResult;
    }
  | {
      kind: "choice";
      current: () => string;
      choices: readonly string[];
      apply: (value: string) => SettingsResult;
    }
  | { kind: "action"; run: () => void | Promise<void> }
  | { kind: "back" };

export interface SettingsField {
  id: string;
  label: string;
  /** Right-hand text (`claude-sonnet`, `on`, `(not set)`, `••••`, …). */
  display: string;
  /** Section opened on Enter. */
  opens?: string;
  /** Edit behaviour on Enter; absent = inert row. */
  edit?: SettingsEdit;
  /** Horizontal divider row: rendered as a rule and skipped by navigation. */
  separator?: boolean;
}

export interface SettingsSection {
  id: string;
  /** Header suffix: `settings / <title>`; empty for the root. */
  title: string;
  /** First line inside the panel. */
  heading: string;
  fields: SettingsField[];
}

export interface SettingsEnv {
  controller: SettingsController;
  skillsLoader: SkillsLoader;
  getSession: () => Session;
  /** TUI-owned: opens the settings model configuration manager (provider → models + add/edit). */
  configureModels: () => void | Promise<void>;
  /** TUI-owned: opens the add-model wizard for a provider. */
  addModel: (providerName: string) => void;
  /** TUI-owned: opens the edit-model wizard for an existing entry. */
  editModel: (providerName: string, modelId: string) => void;
  /** Leaves settings back to chat. */
  exit: () => void;
  /** View-local draft path for the Advanced section. */
  advanced: { get: () => string; set: (path: string) => void };
}

export const SEARCH_PROVIDERS = ["duckduckgo", "searxng", "brave", "tavily"] as const;
export const REASONING_CHOICES = REASONING_VARIANTS;
export const RETRY_MODES = ["standard", "persistent"] as const;

export const ROOT_SECTION = "root";

function onOff(value: unknown): string {
  return value ? "on" : "off";
}

function orNotSet(value: unknown): string {
  const text = typeof value === "string" ? value : "";
  return text.length > 0 ? text : "(not set)";
}

function backField(): SettingsField {
  return { id: "back", label: "Back", display: "", edit: { kind: "back" } };
}

function toggleField(
  controller: SettingsController,
  id: string,
  label: string,
  path: string,
): SettingsField {
  return {
    id,
    label,
    display: onOff(controller.getValue(path)),
    edit: {
      kind: "toggle",
      value: () => Boolean(controller.getValue(path)),
      apply: (next) => controller.setValue(path, String(next)),
    },
  };
}

function textField(
  controller: SettingsController,
  id: string,
  label: string,
  path: string,
  opts: { emptyLabel?: boolean } = {},
): SettingsField {
  return {
    id,
    label,
    display: opts.emptyLabel
      ? orNotSet(controller.getValue(path))
      : String(controller.getValue(path)),
    edit: {
      kind: "text",
      initial: () => String(controller.getValue(path) ?? ""),
      apply: (raw) => controller.setValue(path, raw),
    },
  };
}

function fieldId(id: string, label: string): string {
  return id.length > 0 ? id : label;
}

function secretField(
  controller: SettingsController,
  id: string,
  label: string,
  path: string,
): SettingsField {
  return {
    id: fieldId(id, label),
    label,
    display: maskKey(String(controller.getValue(path) ?? "")),
    edit: {
      kind: "text",
      masked: true,
      initial: () => "",
      apply: (raw) => {
        const trimmed = raw.trim();
        if (trimmed.length === 0) return { ok: true };
        return controller.setValue(path, trimmed);
      },
    },
  };
}

function numberField(
  controller: SettingsController,
  id: string,
  label: string,
  path: string,
  opts: { nullable?: boolean } = {},
): SettingsField {
  const current = controller.getValue(path);
  const nullable = opts.nullable === true;
  const display = current === null || current === undefined ? "(none)" : String(current);
  return {
    id,
    label,
    display,
    edit: {
      kind: "number",
      nullable,
      initial: () => (current === null || current === undefined ? "" : String(current)),
      apply: (raw) => {
        const trimmed = raw.trim();
        if (trimmed.length === 0) {
          if (nullable) return controller.setValue(path, "null");
          return { ok: false, error: "Enter a number." };
        }
        if (!Number.isFinite(Number(trimmed))) {
          return { ok: false, error: `Not a number: ${trimmed}` };
        }
        return controller.setValue(path, trimmed);
      },
    },
  };
}

function choiceField(
  controller: SettingsController,
  id: string,
  label: string,
  path: string,
  choices: readonly string[],
): SettingsField {
  return {
    id,
    label,
    display: String(controller.getValue(path)),
    edit: {
      kind: "choice",
      current: () => String(controller.getValue(path)),
      choices,
      apply: (value) => controller.setValue(path, value),
    },
  };
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

function rootSection(env: SettingsEnv): SettingsSection {
  const c = env.controller;
  const g = (path: string): unknown => c.getValue(path);
  const o = c.overview();
  const configured = c.configuredProviders();
  const totalModels = configured.reduce((sum, p) => sum + p.modelCount, 0);
  const modelConfigSummary =
    totalModels === 0
      ? "no models"
      : `${configured.length} provider${configured.length === 1 ? "" : "s"} · ${totalModels} model${totalModels === 1 ? "" : "s"}`;
  return {
    id: ROOT_SECTION,
    title: "",
    heading: "Settings",
    fields: [
      {
        id: "model",
        label: "Model Configurations",
        display: modelConfigSummary,
        edit: { kind: "action", run: () => env.configureModels() },
      },
      {
        id: "providers",
        label: "Provider / API keys",
        display: `${o.resolvedProvider ?? "none"} · key ${o.keyMasked}`,
        opens: "providers",
      },
      {
        id: "generation",
        label: "Generation",
        display: `${o.temperature} · ${o.maxTokens} · ${o.contextWindowTokens}`,
        opens: "generation",
      },
      {
        id: "tools",
        label: "Tools",
        display: `web ${onOff(g("tools.web.enable"))} · exec ${onOff(g("tools.exec.enable"))} · memory ${onOff(g("tools.memory.enable"))}`,
        opens: "tools",
      },
      {
        id: "api",
        label: "API server",
        display: `${g("api.host")}:${g("api.port")}`,
        opens: "api",
      },
      {
        id: "agent",
        label: "Agent",
        display: `${g("agents.defaults.timezone")} · ${g("agents.defaults.providerRetryMode")}`,
        opens: "agent",
      },
      { id: "skills", label: "Skills", display: "", opens: "skills" },
      { id: "usage", label: "Usage", display: "", opens: "usage" },
      { id: "advanced", label: "Advanced (raw get/set)", display: "", opens: "advanced" },
      {
        id: "back",
        label: "Back to chat",
        display: "",
        edit: { kind: "action", run: () => env.exit() },
      },
    ],
  };
}

function toolsSection(env: SettingsEnv): SettingsSection {
  const c = env.controller;
  return {
    id: "tools",
    title: "tools",
    heading: "Tools",
    fields: [
      toggleField(c, "web.enable", "Web tools", "tools.web.enable"),
      choiceField(
        c,
        "web.search.provider",
        "Web search provider",
        "tools.web.search.provider",
        SEARCH_PROVIDERS,
      ),
      secretField(c, "web.search.apiKey", "Web search API key", "tools.web.search.apiKey"),
      {
        ...textField(c, "web.search.baseUrl", "SearXNG base URL", "tools.web.search.baseUrl", {
          emptyLabel: true,
        }),
      },
      toggleField(
        c,
        "web.allowPrivate",
        "Allow private web addresses",
        "tools.web.allowPrivateAddresses",
      ),
      toggleField(c, "exec.enable", "Shell (exec)", "tools.exec.enable"),
      numberField(c, "exec.timeout", "Shell timeout (s)", "tools.exec.timeout"),
      toggleField(c, "memory.enable", "Memory", "tools.memory.enable"),
      toggleField(c, "restrict", "Restrict tools to workspace", "tools.restrictToWorkspace"),
      backField(),
    ],
  };
}

function generationSection(env: SettingsEnv): SettingsSection {
  const c = env.controller;
  return {
    id: "generation",
    title: "generation",
    heading: "Generation",
    fields: [
      {
        id: "temperature",
        label: "Temperature",
        display: String(c.overview().temperature),
        edit: {
          kind: "number",
          initial: () => String(c.overview().temperature),
          apply: (raw) => {
            const trimmed = raw.trim();
            if (!Number.isFinite(Number(trimmed))) {
              return { ok: false, error: `Not a number: ${trimmed}` };
            }
            return c.setTemperature(Number(trimmed));
          },
        },
      },
      {
        id: "maxTokens",
        label: "Max tokens",
        display: String(c.overview().maxTokens),
        edit: {
          kind: "number",
          initial: () => String(c.overview().maxTokens),
          apply: (raw) => {
            const trimmed = raw.trim();
            if (!Number.isInteger(Number(trimmed))) {
              return { ok: false, error: "Enter a whole number." };
            }
            return c.setMaxTokens(Number(trimmed));
          },
        },
      },
      {
        id: "contextWindow",
        label: "Context window",
        display: String(c.overview().contextWindowTokens),
        edit: {
          kind: "number",
          initial: () => String(c.overview().contextWindowTokens),
          apply: (raw) => {
            const trimmed = raw.trim();
            if (!Number.isInteger(Number(trimmed))) {
              return { ok: false, error: "Enter a whole number." };
            }
            return c.setContextWindow(Number(trimmed));
          },
        },
      },
      {
        id: "maxToolIterations",
        label: "Max tool iterations",
        display: String(c.overview().maxToolIterations),
        edit: {
          kind: "number",
          initial: () => String(c.overview().maxToolIterations),
          apply: (raw) => {
            const trimmed = raw.trim();
            if (!Number.isInteger(Number(trimmed))) {
              return { ok: false, error: "Enter a whole number." };
            }
            return c.setMaxToolIterations(Number(trimmed));
          },
        },
      },
      {
        id: "reasoningEffort",
        label: "Reasoning effort",
        display: c.overview().reasoningEffort ?? "none",
        edit: {
          kind: "choice",
          current: () => c.overview().reasoningEffort ?? "none",
          choices: REASONING_CHOICES,
          apply: (value) =>
            c.setReasoningEffort(value === "none" ? null : (value as ReasoningEffort)),
        },
      },
      backField(),
    ],
  };
}

function providerSuffix(p: { isOauth: boolean; isLocal: boolean }): string {
  const badges = [p.isOauth ? "oauth" : null, p.isLocal ? "local" : null].filter(Boolean);
  return badges.length > 0 ? ` · ${badges.join(", ")}` : "";
}

function providerApiKeyField(controller: SettingsController, providerName: string): SettingsField {
  const key = maskKey(String(controller.getValue(`providers.${providerName}.apiKey`) ?? ""));
  return {
    id: "apiKey",
    label: "API key",
    display: key,
    edit: {
      kind: "text",
      masked: true,
      initial: () => "",
      apply: (raw) => {
        const trimmed = raw.trim();
        if (trimmed.length === 0) return { ok: true };
        return controller.setApiKey(providerName, trimmed);
      },
    },
  };
}

function modelDisplaySummary(model: ModelConfig): string {
  const parts: string[] = [];
  const displayName = model.displayName?.trim();
  if (displayName && displayName !== model.id) parts.push(model.id);
  if (model.maxTokens !== undefined) parts.push(`max ${model.maxTokens}`);
  if (model.contextWindowTokens !== undefined) parts.push(`ctx ${model.contextWindowTokens}`);
  if (model.temperature !== undefined) parts.push(`t ${model.temperature}`);
  if (model.reasoningEffort !== undefined) {
    parts.push(`effort ${model.reasoningEffort ?? "none"}`);
  }
  if (model.reasoningVariants !== undefined) {
    parts.push(
      `variants ${model.reasoningVariants.length > 0 ? model.reasoningVariants.join("/") : "none"}`,
    );
  }
  if (model.modalities !== undefined) {
    parts.push(`modalities ${normalizeModalities(model.modalities).join("/")}`);
  }
  return parts.length > 0 ? parts.join(" · ") : "inherit defaults";
}

const PROVIDER_SECTION_PREFIX = "provider:";

function isProviderConfigured(
  controller: SettingsController,
  provider: ProviderListEntry,
): boolean {
  if (provider.hasKey) return true;
  if (controller.providerModels(provider.name).length > 0) return true;
  const apiBase = controller.getValue(`providers.${provider.name}.apiBase`);
  return typeof apiBase === "string" && apiBase.trim().length > 0;
}

function providerRow(controller: SettingsController, provider: ProviderListEntry): SettingsField {
  const key = maskKey(String(controller.getValue(`providers.${provider.name}.apiKey`) ?? ""));
  return {
    id: `provider.${provider.name}`,
    label: provider.label,
    display: `${key}${providerSuffix(provider)}`,
    opens: `${PROVIDER_SECTION_PREFIX}${provider.name}`,
  };
}

function providersSection(env: SettingsEnv): SettingsSection {
  const c = env.controller;
  const o = c.overview();
  const fields: SettingsField[] = [
    {
      id: "routing",
      label: "Provider routing",
      display: o.provider === "auto" ? `auto (${o.resolvedProvider ?? "none"})` : o.provider,
      edit: {
        kind: "choice",
        current: () => c.overview().provider,
        choices: ["auto", ...c.providerList().map((p) => p.name)],
        apply: (value) => c.setProvider(value),
      },
    },
  ];
  const providers = c.providerList();
  const configured: ProviderListEntry[] = [];
  const unconfigured: ProviderListEntry[] = [];
  for (const provider of providers) {
    if (isProviderConfigured(c, provider)) configured.push(provider);
    else unconfigured.push(provider);
  }
  for (const provider of configured) fields.push(providerRow(c, provider));
  if (configured.length > 0 && unconfigured.length > 0) {
    fields.push({ id: "separator.providers", label: "", display: "", separator: true });
  }
  for (const provider of unconfigured) fields.push(providerRow(c, provider));
  fields.push(backField());
  return { id: "providers", title: "providers", heading: "Provider / API keys", fields };
}

function providerDetailSection(providerName: string, env: SettingsEnv): SettingsSection | null {
  const c = env.controller;
  const provider = c.providerList().find((p) => p.name === providerName);
  if (!provider) return null;
  const keyField = providerApiKeyField(c, provider.name);
  keyField.display = `${keyField.display}${providerSuffix(provider)}`;
  const fields: SettingsField[] = [keyField];
  const models = c.providerModelEntries(provider.name);
  if (models.length === 0) {
    fields.push({ id: "models.empty", label: "(no models configured)", display: "" });
  } else {
    for (const model of models) {
      fields.push({
        id: `model.${model.id}`,
        label: model.displayName?.trim() || model.id,
        display: modelDisplaySummary(model),
        edit: { kind: "action", run: () => env.editModel(provider.name, model.id) },
      });
    }
  }
  fields.push({
    id: "add-model",
    label: "Add model…",
    display: "",
    edit: { kind: "action", run: () => env.addModel(provider.name) },
  });
  fields.push(backField());
  return {
    id: `${PROVIDER_SECTION_PREFIX}${provider.name}`,
    title: `providers / ${provider.label}`,
    heading: provider.label,
    fields,
  };
}

function apiSection(env: SettingsEnv): SettingsSection {
  const c = env.controller;
  return {
    id: "api",
    title: "api server",
    heading: "API server",
    fields: [
      textField(c, "host", "Host", "api.host"),
      numberField(c, "port", "Port", "api.port"),
      secretField(c, "apiKey", "Bearer API key", "api.apiKey"),
      backField(),
    ],
  };
}

function agentSection(env: SettingsEnv): SettingsSection {
  const c = env.controller;
  return {
    id: "agent",
    title: "agent",
    heading: "Agent",
    fields: [
      textField(c, "timezone", "Timezone", "agents.defaults.timezone"),
      choiceField(
        c,
        "providerRetryMode",
        "Provider retry mode",
        "agents.defaults.providerRetryMode",
        RETRY_MODES,
      ),
      numberField(
        c,
        "maxToolResultChars",
        "Max tool result chars",
        "agents.defaults.maxToolResultChars",
      ),
      numberField(
        c,
        "contextBlockLimit",
        "Context block limit",
        "agents.defaults.contextBlockLimit",
        {
          nullable: true,
        },
      ),
      backField(),
    ],
  };
}

function skillsSection(env: SettingsEnv): SettingsSection {
  const all = env.skillsLoader.listSkills(false);
  const available = new Set(env.skillsLoader.listSkills(true).map((s) => s.name));
  const always = new Set(env.skillsLoader.getAlwaysSkills());
  const fields: SettingsField[] =
    all.length === 0
      ? [{ id: "none", label: "(none found)", display: "" }]
      : all.map((skill) => {
          const flags = [
            available.has(skill.name) ? null : "unavailable",
            always.has(skill.name) ? "always" : null,
          ]
            .filter(Boolean)
            .join(", ");
          return {
            id: `skill.${skill.name}`,
            label: skill.name,
            display: flags.length > 0 ? `${skill.source} · ${flags}` : skill.source,
          };
        });
  fields.push(backField());
  return { id: "skills", title: "skills", heading: "Skills", fields };
}

function usageSection(env: SettingsEnv): SettingsSection {
  const summary = formatUsageSummary(getSessionUsage(env.getSession()));
  const fields: SettingsField[] = summary.split("\n").map((line, i) => ({
    id: `usage.${i}`,
    label: line.trim(),
    display: "",
  }));
  fields.push(backField());
  return { id: "usage", title: "usage", heading: "Usage", fields };
}

function advancedSection(env: SettingsEnv): SettingsSection {
  const c = env.controller;
  const path = env.advanced.get().trim();
  let current = "(set a path first)";
  if (path.length > 0) {
    const value = c.getValue(path);
    current = value === undefined ? "(unknown path)" : JSON.stringify(value);
  }
  if (current.length > 40) current = `${current.slice(0, 39)}…`;
  return {
    id: "advanced",
    title: "advanced",
    heading: "Advanced (raw get/set)",
    fields: [
      {
        id: "path",
        label: "Path",
        display: path.length > 0 ? path : "(none)",
        edit: {
          kind: "text",
          initial: () => env.advanced.get(),
          apply: (raw) => {
            env.advanced.set(raw.trim());
            return { ok: true };
          },
        },
      },
      {
        id: "value",
        label: "Value",
        display: current,
        edit: {
          kind: "text",
          initial: () => "",
          apply: (raw) => {
            const p = env.advanced.get().trim();
            if (p.length === 0) return { ok: false, error: "Set a path first." };
            const trimmed = raw.trim();
            if (trimmed.length === 0) return { ok: false, error: "Enter a value." };
            return c.setValue(p, trimmed);
          },
        },
      },
      backField(),
    ],
  };
}

/** Build a section by id; an unknown id falls back to the root. */
export function buildSection(id: string, env: SettingsEnv): SettingsSection {
  if (id.startsWith(PROVIDER_SECTION_PREFIX)) {
    return providerDetailSection(id.slice(PROVIDER_SECTION_PREFIX.length), env) ?? rootSection(env);
  }
  switch (id) {
    case "tools":
      return toolsSection(env);
    case "generation":
      return generationSection(env);
    case "providers":
      return providersSection(env);
    case "api":
      return apiSection(env);
    case "agent":
      return agentSection(env);
    case "skills":
      return skillsSection(env);
    case "usage":
      return usageSection(env);
    case "advanced":
      return advancedSection(env);
    default:
      return rootSection(env);
  }
}
