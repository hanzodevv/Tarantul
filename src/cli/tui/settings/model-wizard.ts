import {
  type Modality,
  type ModelConfig,
  REASONING_VARIANTS,
  type ReasoningVariant,
  normalizeModalities,
} from "../../../config/schema.js";
import type { ModelConfigInput } from "../../../config/settings.js";

/**
 * Pure state and validation for the "Add / edit model" wizard. Kept free of
 * React so the step rules, defaults and payload mapping are unit-testable.
 */

export const MODEL_WIZARD_STEPS = [
  "id",
  "displayName",
  "modalities",
  "variants",
  "effort",
  "maxTokens",
  "contextWindow",
  "temperature",
  "review",
] as const;

export type ModelWizardStepId = (typeof MODEL_WIZARD_STEPS)[number];

export type EffortChoice = "inherit" | ReasoningVariant;

export interface ModelWizardDraft {
  id: string;
  displayName: string;
  modalities: Modality[];
  reasoningVariants: ReasoningVariant[];
  reasoningEffort: EffortChoice;
  maxTokens: string;
  contextWindowTokens: string;
  temperature: string;
}

export interface ModelWizardDefaults {
  maxTokens: number;
  contextWindowTokens: number;
  temperature: number;
}

export type ModelStepCheck = { ok: true } | { ok: false; error: string };

/** Reasoning effort choices for the effort step: inherit + the selected variants. */
export function effortChoices(variants: readonly ReasoningVariant[]): EffortChoice[] {
  return ["inherit", ...REASONING_VARIANTS.filter((variant) => variants.includes(variant))];
}

/** Initial draft for a new model (`existing` omitted) or an existing entry. */
export function initialModelDraft(existing?: ModelConfig | null): ModelWizardDraft {
  let variants: ReasoningVariant[] = existing?.reasoningVariants
    ? REASONING_VARIANTS.filter((variant) => existing.reasoningVariants?.includes(variant))
    : [...REASONING_VARIANTS];
  let effort: EffortChoice = "inherit";
  if (existing) {
    if (existing.reasoningEffort === null) {
      effort = "none";
      // Legacy configs may carry an explicit null with variants that predate
      // the "none" option; keep the current off state valid in the draft.
      if (!variants.includes("none")) {
        variants = REASONING_VARIANTS.filter(
          (variant) => variant === "none" || variants.includes(variant),
        );
      }
    } else if (existing.reasoningEffort) {
      effort = variants.includes(existing.reasoningEffort) ? existing.reasoningEffort : "inherit";
    }
  }
  return {
    id: existing?.id ?? "",
    displayName: existing?.displayName ?? "",
    modalities: normalizeModalities(existing?.modalities),
    reasoningVariants: variants,
    reasoningEffort: effort,
    maxTokens: existing?.maxTokens !== undefined ? String(existing.maxTokens) : "",
    contextWindowTokens:
      existing?.contextWindowTokens !== undefined ? String(existing.contextWindowTokens) : "",
    temperature: existing?.temperature !== undefined ? String(existing.temperature) : "",
  };
}

function validatePositiveInt(raw: string, label: string): ModelStepCheck {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: true };
  if (!/^\d+$/.test(trimmed)) return { ok: false, error: `${label} must be a whole number.` };
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value <= 0) {
    return { ok: false, error: `${label} must be a positive whole number.` };
  }
  return { ok: true };
}

export function validateModelStep(
  step: ModelWizardStepId,
  draft: ModelWizardDraft,
  opts: { existingId?: string | null; existingIds?: readonly string[] } = {},
): ModelStepCheck {
  switch (step) {
    case "id": {
      const id = draft.id.trim();
      if (id.length === 0) return { ok: false, error: "Model id cannot be empty." };
      const taken = opts.existingIds ?? [];
      if (opts.existingId !== id && taken.includes(id)) {
        return { ok: false, error: `Model "${id}" already exists for this provider.` };
      }
      return { ok: true };
    }
    case "modalities":
      if (!draft.modalities.includes("text")) {
        return { ok: false, error: "Text modality cannot be disabled." };
      }
      return { ok: true };
    case "effort": {
      const effort = draft.reasoningEffort;
      if (effort !== "inherit" && !draft.reasoningVariants.includes(effort)) {
        return { ok: false, error: "Pick an effort from the model's reasoning variants." };
      }
      return { ok: true };
    }
    case "maxTokens":
      return validatePositiveInt(draft.maxTokens, "Max tokens");
    case "contextWindow":
      return validatePositiveInt(draft.contextWindowTokens, "Context window");
    case "temperature": {
      const trimmed = draft.temperature.trim();
      if (trimmed.length === 0) return { ok: true };
      const value = Number(trimmed);
      if (!Number.isFinite(value) || value < 0 || value > 2) {
        return { ok: false, error: "Temperature must be a number between 0 and 2." };
      }
      return { ok: true };
    }
    default:
      return { ok: true };
  }
}

/** Convert the wizard draft to the controller input; blank optional fields are omitted. */
export function buildModelInput(draft: ModelWizardDraft): ModelConfigInput {
  const input: ModelConfigInput = {
    id: draft.id.trim(),
    modalities: normalizeModalities(draft.modalities),
    reasoningVariants: REASONING_VARIANTS.filter((variant) =>
      draft.reasoningVariants.includes(variant),
    ),
  };
  const name = draft.displayName.trim();
  if (name.length > 0) input.displayName = name;
  if (draft.reasoningEffort === "none") input.reasoningEffort = null;
  else if (draft.reasoningEffort !== "inherit") input.reasoningEffort = draft.reasoningEffort;

  const maxTokens = draft.maxTokens.trim();
  if (maxTokens.length > 0) input.maxTokens = Number(maxTokens);
  const contextWindow = draft.contextWindowTokens.trim();
  if (contextWindow.length > 0) input.contextWindowTokens = Number(contextWindow);
  const temperature = draft.temperature.trim();
  if (temperature.length > 0) input.temperature = Number(temperature);
  return input;
}

/** Right-hand value for the review step, showing inherited defaults explicitly. */
export function modelReviewRows(
  providerLabel: string,
  draft: ModelWizardDraft,
  defaults: ModelWizardDefaults,
): { label: string; value: string }[] {
  const variantText =
    draft.reasoningVariants.length > 0 ? draft.reasoningVariants.join(", ") : "(none)";
  const effortText =
    draft.reasoningEffort === "inherit"
      ? "inherit (global default)"
      : draft.reasoningEffort === "none"
        ? "none"
        : draft.reasoningEffort;
  return [
    { label: "Provider", value: providerLabel },
    { label: "Model ID", value: draft.id.trim() },
    { label: "Display name", value: draft.displayName.trim() || "(uses model id)" },
    { label: "Modalities", value: normalizeModalities(draft.modalities).join(", ") },
    { label: "Reasoning variants", value: variantText },
    { label: "Reasoning effort", value: effortText },
    {
      label: "Max tokens",
      value: draft.maxTokens.trim() || `inherit (${defaults.maxTokens})`,
    },
    {
      label: "Context window",
      value: draft.contextWindowTokens.trim() || `inherit (${defaults.contextWindowTokens})`,
    },
    {
      label: "Temperature",
      value: draft.temperature.trim() || `inherit (${defaults.temperature})`,
    },
  ];
}
