import { PROVIDERS, findByName } from "../../providers/registry.js";

/**
 * Onboarding wizard data: the curated provider shortlist (the full provider
 * registry is reachable through "Other…") and the provider → key → model steps.
 * Pure data + lookups, shared by the TUI onboarding view and its tests.
 */

export interface CuratedProvider {
  name: string;
  defaultModel: string;
  keyUrl?: string;
  note?: string;
}

export const CURATED_PROVIDERS: readonly CuratedProvider[] = [
  {
    name: "anthropic",
    defaultModel: "claude-opus-4-5",
    keyUrl: "https://console.anthropic.com/settings/keys",
  },
  { name: "openai", defaultModel: "gpt-4o", keyUrl: "https://platform.openai.com/api-keys" },
  {
    name: "openrouter",
    defaultModel: "anthropic/claude-opus-4-5",
    keyUrl: "https://openrouter.ai/keys",
    note: "many models, one key",
  },
  { name: "gemini", defaultModel: "gemini-2.5-pro", keyUrl: "https://aistudio.google.com/apikey" },
  {
    name: "deepseek",
    defaultModel: "deepseek-chat",
    keyUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    name: "groq",
    defaultModel: "llama-3.3-70b-versatile",
    keyUrl: "https://console.groq.com/keys",
  },
  {
    name: "mistral",
    defaultModel: "mistral-large-latest",
    keyUrl: "https://console.mistral.ai/api-keys",
  },
  { name: "ollama", defaultModel: "llama3.1", note: "local, no key" },
];

export interface OnboardingProvider {
  name: string;
  label: string;
  defaultModel: string;
  needsKey: boolean;
}

export interface ProviderRow extends OnboardingProvider {
  hint: string;
  /** The "Other…" row: typing a provider name instead of picking one. */
  other?: boolean;
}

export function providerNeedsKey(name: string): boolean {
  const spec = findByName(name);
  return !(spec?.isLocal || spec?.isOauth);
}

/** Curated providers plus the trailing "Other…" row. */
export function providerRows(): ProviderRow[] {
  const rows: ProviderRow[] = CURATED_PROVIDERS.map((curated) => {
    const spec = findByName(curated.name);
    return {
      name: curated.name,
      label: spec?.label ?? curated.name,
      hint: curated.note ?? (providerNeedsKey(curated.name) ? "API key needed" : "no key"),
      defaultModel: curated.defaultModel,
      needsKey: providerNeedsKey(curated.name),
    };
  });
  rows.push({
    name: "other",
    label: "Other…",
    hint: `type any of the ${PROVIDERS.length} supported providers`,
    defaultModel: "",
    needsKey: true,
    other: true,
  });
  return rows;
}

/** Resolve a typed provider name against the registry; null when unknown. */
export function providerFromName(raw: string): OnboardingProvider | null {
  const spec = findByName(raw.trim());
  if (!spec) return null;
  return {
    name: spec.name,
    label: spec.label,
    defaultModel: "",
    needsKey: providerNeedsKey(spec.name),
  };
}
