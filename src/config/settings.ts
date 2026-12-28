/**
 * Runtime settings mutation layer behind the `/settings` command. Wraps a
 * live `Config` reference: every setter validates, mutates the object
 * in place (never replaces `cfg` itself, and only replaces the specific
 * leaf touched — sibling objects keep their identity), persists to disk,
 * and optionally notifies the caller that the resolved provider changed
 * so it can rebuild the `LLMProvider` + `AgentRunner`.
 */

import { PROVIDERS, findByName } from "../providers/registry.js";
import { saveConfig } from "./loader.js";
import {
  type Config,
  ConfigSchema,
  type Modality,
  type ModelConfig,
  ModelConfigSchema,
  type ProviderConfig,
  REASONING_EFFORTS,
  REASONING_VARIANTS,
  type ReasoningEffort,
  type ReasoningVariant,
  getProviderName,
  normalizeModalities,
  resolveActiveModel,
} from "./schema.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SettingsHooks {
  /** Fired after a change that may have altered which provider/API key is in use. */
  onProviderChange?: () => void;
}

export interface SettingsOverview {
  model: string;
  /** "auto" or a forced provider name (agents.defaults.provider). */
  provider: string;
  /** Provider actually resolved for the current model, or null if none matched. */
  resolvedProvider: string | null;
  keyMasked: string;
  temperature: number;
  maxTokens: number;
  contextWindowTokens: number;
  maxToolIterations: number;
  reasoningEffort: ReasoningEffort | null;
  workspace: string;
}

export interface ProviderListEntry {
  name: string;
  label: string;
  hasKey: boolean;
  isOauth: boolean;
  isLocal: boolean;
}

export type SettingsResult = { ok: true } | { ok: false; error: string };

/** Fields the settings model wizard edits; omitted optional fields inherit or clear overrides. */
export interface ModelConfigInput {
  id: string;
  displayName?: string;
  maxTokens?: number;
  contextWindowTokens?: number;
  temperature?: number;
  reasoningEffort?: ReasoningEffort | null;
  reasoningVariants?: ReasoningVariant[];
  modalities?: Modality[];
}

// ---------------------------------------------------------------------------
// SettingsController
// ---------------------------------------------------------------------------

export class SettingsController {
  constructor(
    private readonly cfg: Config,
    private readonly configPath: string,
    private readonly hooks: SettingsHooks = {},
  ) {}

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  overview(): SettingsOverview {
    const d = this.cfg.agents.defaults;
    const resolvedProvider = getProviderName(this.cfg, d.model);
    const providers = this.cfg.providers as Record<string, ProviderConfig>;
    const key = resolvedProvider ? (providers[resolvedProvider]?.apiKey ?? "") : "";

    return {
      model: d.model,
      provider: d.provider,
      resolvedProvider,
      keyMasked: maskKey(key),
      temperature: d.temperature,
      maxTokens: d.maxTokens,
      contextWindowTokens: d.contextWindowTokens,
      maxToolIterations: d.maxToolIterations,
      reasoningEffort: d.reasoningEffort,
      workspace: d.workspace,
    };
  }

  /** Effective reasoning effort of the active model (per-model override or global default). */
  effectiveReasoningEffort(): ReasoningEffort | null {
    return resolveActiveModel(this.cfg).reasoningEffort;
  }

  private activeModelEntry(): ModelConfig | null {
    const active = resolveActiveModel(this.cfg);
    if (!active.provider) return null;
    const models =
      (this.cfg.providers as Record<string, ProviderConfig>)[active.provider]?.models ?? [];
    const bare = bareModelId(active.model);
    return models.find((m) => m.id === active.model) ?? models.find((m) => m.id === bare) ?? null;
  }

  /** Reasoning effort variants available for `/effort`: the active model's variants, else all. */
  activeModelReasoningChoices(): ReasoningVariant[] {
    const entry = this.activeModelEntry();
    if (entry?.reasoningVariants !== undefined) {
      const variants = entry.reasoningVariants;
      return REASONING_VARIANTS.filter((variant) => variants.includes(variant));
    }
    return [...REASONING_VARIANTS];
  }

  providerList(): ProviderListEntry[] {
    const providers = this.cfg.providers as Record<string, ProviderConfig>;
    return PROVIDERS.map((spec) => ({
      name: spec.name,
      label: spec.label,
      hasKey: Boolean(providers[spec.name]?.apiKey),
      isOauth: spec.isOauth,
      isLocal: spec.isLocal,
    }));
  }

  /** Providers that have ≥1 model configured — the `/model` level-1 list. */
  configuredProviders(): { name: string; label: string; modelCount: number }[] {
    const providers = this.cfg.providers as Record<string, ProviderConfig>;
    const out: { name: string; label: string; modelCount: number }[] = [];
    for (const spec of PROVIDERS) {
      const p = providers[spec.name];
      if (p && p.models.length > 0) {
        out.push({ name: spec.name, label: spec.label, modelCount: p.models.length });
      }
    }
    return out;
  }

  /** Model ids configured under a provider — the `/model` level-2 list. */
  providerModels(providerName: string): string[] {
    const spec = findByName(providerName);
    if (!spec) return [];
    const providers = this.cfg.providers as Record<string, ProviderConfig>;
    return (providers[spec.name]?.models ?? []).map((m) => m.id);
  }

  /** Full model entries configured under a provider (copies, safe for UI reads). */
  providerModelEntries(providerName: string): ModelConfig[] {
    const spec = findByName(providerName);
    if (!spec) return [];
    const providers = this.cfg.providers as Record<string, ProviderConfig>;
    return (providers[spec.name]?.models ?? []).map((m) => ({
      ...m,
      ...(m.reasoningVariants ? { reasoningVariants: [...m.reasoningVariants] } : {}),
      ...(m.modalities ? { modalities: [...m.modalities] } : {}),
    }));
  }

  /** Display name for a model, or null when none is configured / the model is unknown. */
  modelDisplayName(providerName: string, modelId: string): string | null {
    const spec = findByName(providerName);
    if (!spec) return null;
    const models = (this.cfg.providers as Record<string, ProviderConfig>)[spec.name]?.models ?? [];
    const bare = modelId.includes("/") ? modelId.split("/").slice(1).join("/") : modelId;
    const entry = models.find((m) => m.id === modelId) ?? models.find((m) => m.id === bare);
    const name = entry?.displayName?.trim();
    return name && name.length > 0 ? name : null;
  }

  /** Display name of the active model (null when it has none or is unconfigured). */
  activeModelDisplayName(): string | null {
    const active = resolveActiveModel(this.cfg);
    if (!active.provider) return null;
    return this.modelDisplayName(active.provider, active.model);
  }

  /** Read a dotted config path (e.g. "agents.defaults.temperature"). */
  getValue(path: string): unknown {
    const keys = path.split(".").filter(Boolean);
    let cursor: unknown = this.cfg;
    for (const key of keys) {
      if (typeof cursor !== "object" || cursor === null) return undefined;
      cursor = (cursor as Record<string, unknown>)[key];
    }
    return cursor;
  }

  // -------------------------------------------------------------------------
  // Focused setters
  // -------------------------------------------------------------------------

  setModel(model: string): SettingsResult {
    const trimmed = model.trim();
    if (!trimmed) return { ok: false, error: "Model name cannot be empty." };

    const before = getProviderName(this.cfg, this.cfg.agents.defaults.model);
    this.cfg.agents.defaults.model = trimmed;
    const after = getProviderName(this.cfg, trimmed);

    this.persist();
    if (before !== after) this.hooks.onProviderChange?.();
    return { ok: true };
  }

  setProvider(name: string): SettingsResult {
    const trimmed = name.trim();
    if (trimmed !== "auto" && !findByName(trimmed)) {
      return { ok: false, error: `Unknown provider: ${trimmed}` };
    }
    this.cfg.agents.defaults.provider = trimmed;
    this.persist();
    this.hooks.onProviderChange?.();
    return { ok: true };
  }

  /**
   * Switch the active model to `modelId` under `providerName` — the `/model`
   * command's action. Sets the provider explicit (not "auto") so resolution is
   * unambiguous, then the model id, and always fires `onProviderChange` so the
   * provider/runner rebuild picks up the new model + its per-model params.
   */
  setActiveModel(providerName: string, modelId: string): SettingsResult {
    const spec = findByName(providerName);
    if (!spec) return { ok: false, error: `Unknown provider: ${providerName}` };
    const id = modelId.trim();
    if (!id) return { ok: false, error: "Model id cannot be empty." };

    const d = this.cfg.agents.defaults;
    d.provider = spec.name;
    d.model = id;
    this.persist();
    this.hooks.onProviderChange?.();
    return { ok: true };
  }

  setApiKey(providerName: string, key: string): SettingsResult {
    const spec = findByName(providerName);
    if (!spec) return { ok: false, error: `Unknown provider: ${providerName}` };

    const providers = this.cfg.providers as Record<string, ProviderConfig>;
    const entry = providers[spec.name];
    if (!entry) return { ok: false, error: `Unknown provider: ${providerName}` };

    entry.apiKey = key.trim();
    this.persist();
    this.hooks.onProviderChange?.();
    return { ok: true };
  }

  /**
   * Add a model entry under `providerName`. Validates uniqueness and the model
   * schema, persists, and rebuilds the provider (the active model is unchanged).
   */
  addModel(providerName: string, input: ModelConfigInput): SettingsResult {
    const spec = findByName(providerName);
    if (!spec) return { ok: false, error: `Unknown provider: ${providerName}` };
    const entry = (this.cfg.providers as Record<string, ProviderConfig>)[spec.name];
    if (!entry) return { ok: false, error: `Unknown provider: ${providerName}` };
    const id = input.id.trim();
    if (!id) return { ok: false, error: "Model id cannot be empty." };
    if (entry.models.some((m) => m.id === id)) {
      return { ok: false, error: `Model "${id}" already exists under ${spec.name}.` };
    }
    const candidate = buildModelCandidate(null, id, input);
    const checked = validateModelCandidate(candidate);
    if (!checked.ok) return checked;
    entry.models.push(checked.model);
    this.persist();
    this.hooks.onProviderChange?.();
    return { ok: true };
  }

  /**
   * Edit an existing model entry. Generation fields outside the wizard's set
   * are preserved; renaming the active model keeps `agents.defaults.model` valid.
   */
  updateModel(providerName: string, originalId: string, input: ModelConfigInput): SettingsResult {
    const spec = findByName(providerName);
    if (!spec) return { ok: false, error: `Unknown provider: ${providerName}` };
    const entry = (this.cfg.providers as Record<string, ProviderConfig>)[spec.name];
    if (!entry) return { ok: false, error: `Unknown provider: ${providerName}` };
    const index = entry.models.findIndex((m) => m.id === originalId);
    const existing = index >= 0 ? entry.models[index] : undefined;
    if (!existing)
      return { ok: false, error: `Model "${originalId}" not found under ${spec.name}.` };
    const id = input.id.trim();
    if (!id) return { ok: false, error: "Model id cannot be empty." };
    if (entry.models.some((m, i) => i !== index && m.id === id)) {
      return { ok: false, error: `Model "${id}" already exists under ${spec.name}.` };
    }
    const candidate = buildModelCandidate(existing, id, input);
    const checked = validateModelCandidate(candidate);
    if (!checked.ok) return checked;

    const activeBefore = resolveActiveModel(this.cfg);
    const wasActive =
      activeBefore.provider === spec.name &&
      (activeBefore.model === originalId || bareModelId(activeBefore.model) === originalId);
    entry.models[index] = checked.model;
    if (id !== originalId && wasActive) {
      const raw = this.cfg.agents.defaults.model;
      this.cfg.agents.defaults.model = raw.includes("/") ? `${spec.name}/${id}` : id;
    }
    this.persist();
    this.hooks.onProviderChange?.();
    return { ok: true };
  }

  setTemperature(n: number): SettingsResult {
    if (!Number.isFinite(n) || n < 0 || n > 2) {
      return { ok: false, error: "Temperature must be a number between 0 and 2." };
    }
    this.cfg.agents.defaults.temperature = n;
    this.persist();
    return { ok: true };
  }

  setMaxTokens(n: number): SettingsResult {
    if (!Number.isInteger(n) || n <= 0) {
      return { ok: false, error: "Max tokens must be a positive integer." };
    }
    this.cfg.agents.defaults.maxTokens = n;
    this.persist();
    return { ok: true };
  }

  setContextWindow(n: number): SettingsResult {
    if (!Number.isInteger(n) || n <= 0) {
      return { ok: false, error: "Context window must be a positive integer." };
    }
    this.cfg.agents.defaults.contextWindowTokens = n;
    this.persist();
    return { ok: true };
  }

  setMaxToolIterations(n: number): SettingsResult {
    if (!Number.isInteger(n) || n <= 0) {
      return { ok: false, error: "Max tool iterations must be a positive integer." };
    }
    this.cfg.agents.defaults.maxToolIterations = n;
    this.persist();
    return { ok: true };
  }

  setReasoningEffort(v: ReasoningEffort | null): SettingsResult {
    if (v !== null && !(REASONING_EFFORTS as readonly string[]).includes(v)) {
      return {
        ok: false,
        error: `Reasoning effort must be one of: ${REASONING_EFFORTS.join(", ")}, or none.`,
      };
    }
    this.cfg.agents.defaults.reasoningEffort = v;
    this.persist();
    return { ok: true };
  }

  /**
   * Set reasoning effort for the active model (`/effort`): the model's
   * per-model override when it is configured, otherwise the global default.
   * `null` disables reasoning; `reasoningVariants` constraints are enforced.
   */
  setActiveModelReasoningEffort(effort: ReasoningEffort | null): SettingsResult {
    if (effort !== null && !(REASONING_EFFORTS as readonly string[]).includes(effort)) {
      return {
        ok: false,
        error: `Reasoning effort must be one of: ${REASONING_EFFORTS.join(", ")}, or none.`,
      };
    }
    const entry = this.activeModelEntry();
    if (!entry) return this.setReasoningEffort(effort);
    const variant = effort ?? "none";
    if (entry.reasoningVariants !== undefined && !entry.reasoningVariants.includes(variant)) {
      const allowed =
        entry.reasoningVariants.length > 0 ? entry.reasoningVariants.join(", ") : "no variants";
      return {
        ok: false,
        error: `Reasoning effort "${variant}" is not supported by this model (allowed: ${allowed}).`,
      };
    }
    entry.reasoningEffort = effort;
    this.persist();
    return { ok: true };
  }

  // -------------------------------------------------------------------------
  // Generic advanced setter
  // -------------------------------------------------------------------------

  /**
   * Set an arbitrary dotted config path from a raw string, coercing to the
   * existing leaf's type and re-validating the whole config against
   * {@link ConfigSchema} before committing. Only the touched leaf is written
   * back onto the live `cfg` — sibling objects keep their identity so
   * closures holding onto e.g. `cfg.agents.defaults` stay in sync.
   */
  setValue(path: string, rawValue: string): SettingsResult {
    const keys = path.split(".").filter(Boolean);
    if (keys.length === 0) return { ok: false, error: "Path cannot be empty." };

    const clone = structuredClone(this.cfg) as unknown as Record<string, unknown>;
    const cloneParent = walkToParent(clone, keys);
    const leafKey = keys.at(-1);
    if (!cloneParent || !leafKey || !(leafKey in cloneParent)) {
      return { ok: false, error: `Unknown config path: ${path}` };
    }
    cloneParent[leafKey] = coerceValue(rawValue, cloneParent[leafKey]);

    const parsed = ConfigSchema.safeParse(clone);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues.map((i) => i.message).join("; ") };
    }

    const liveParent = walkToParent(this.cfg as unknown as Record<string, unknown>, keys);
    const validatedParent = walkToParent(parsed.data as unknown as Record<string, unknown>, keys);
    if (!liveParent || !validatedParent) {
      return { ok: false, error: `Cannot walk config path: ${path}` };
    }
    liveParent[leafKey] = validatedParent[leafKey];

    this.persist();
    const touchesProvider =
      path.startsWith("providers.") ||
      path === "agents.defaults.model" ||
      path === "agents.defaults.provider";
    if (touchesProvider) this.hooks.onProviderChange?.();
    return { ok: true };
  }

  // -------------------------------------------------------------------------

  private persist(): void {
    saveConfig(this.cfg, this.configPath);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function maskKey(key: string): string {
  if (!key) return "(not set)";
  if (key.length <= 8) return "•".repeat(key.length);
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

function bareModelId(raw: string): string {
  return raw.includes("/") ? raw.split("/").slice(1).join("/") : raw;
}

type ModelCandidateResult = { ok: true; model: ModelConfig } | { ok: false; error: string };

/**
 * Build the raw config object for a model: generation fields outside the
 * wizard's set are carried over from `existing`, managed fields come from
 * `input` (omitted ones are absent so they inherit/clear on update).
 */
function buildModelCandidate(
  existing: ModelConfig | null,
  id: string,
  input: ModelConfigInput,
): Record<string, unknown> {
  const candidate: Record<string, unknown> = { id };
  if (existing) {
    if (existing.contextBlockLimit !== undefined) {
      candidate["contextBlockLimit"] = existing.contextBlockLimit;
    }
    if (existing.maxToolIterations !== undefined) {
      candidate["maxToolIterations"] = existing.maxToolIterations;
    }
    if (existing.maxToolResultChars !== undefined) {
      candidate["maxToolResultChars"] = existing.maxToolResultChars;
    }
    if (existing.providerRetryMode !== undefined) {
      candidate["providerRetryMode"] = existing.providerRetryMode;
    }
  }
  const displayName = input.displayName?.trim() ?? "";
  if (displayName.length > 0) candidate["displayName"] = displayName;
  if (input.maxTokens !== undefined) candidate["maxTokens"] = input.maxTokens;
  if (input.contextWindowTokens !== undefined) {
    candidate["contextWindowTokens"] = input.contextWindowTokens;
  }
  if (input.temperature !== undefined) candidate["temperature"] = input.temperature;
  if (input.reasoningEffort !== undefined) candidate["reasoningEffort"] = input.reasoningEffort;
  const variants = input.reasoningVariants;
  if (variants !== undefined) {
    candidate["reasoningVariants"] = REASONING_VARIANTS.filter((v) => variants.includes(v));
  }
  if (input.modalities !== undefined) {
    candidate["modalities"] = normalizeModalities(input.modalities);
  }
  return candidate;
}

function validateModelCandidate(candidate: Record<string, unknown>): ModelCandidateResult {
  const effort = candidate["reasoningEffort"];
  const variants = candidate["reasoningVariants"];
  const effortKey = effort === null ? "none" : typeof effort === "string" ? effort : null;
  if (effortKey !== null && Array.isArray(variants) && !variants.includes(effortKey)) {
    return {
      ok: false,
      error: `Reasoning effort "${effortKey}" is not one of the model's reasoning variants.`,
    };
  }
  const parsed = ModelConfigSchema.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => i.message).join("; ") };
  }
  return { ok: true, model: parsed.data };
}

function walkToParent(
  root: Record<string, unknown>,
  keys: string[],
): Record<string, unknown> | null {
  let cursor: Record<string, unknown> = root;
  for (let i = 0; i < keys.length - 1; i++) {
    const key = keys[i];
    if (key === undefined) return null;
    const next = cursor[key];
    if (typeof next !== "object" || next === null) return null;
    cursor = next as Record<string, unknown>;
  }
  return cursor;
}

function coerceValue(raw: string, existing: unknown): unknown {
  // `null` clears any nullable leaf, including one that currently holds a number.
  if (raw === "null") return null;
  if (typeof existing === "number") {
    const n = Number(raw);
    return Number.isNaN(n) ? raw : n;
  }
  if (typeof existing === "boolean") {
    if (raw === "true") return true;
    if (raw === "false") return false;
    return raw;
  }
  if (existing === null) {
    if (raw === "" || raw === "null") return null;
    const n = Number(raw);
    return Number.isNaN(n) ? raw : n;
  }
  return raw;
}
