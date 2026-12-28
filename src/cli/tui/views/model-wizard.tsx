/** @jsxImportSource @opentui/react */

import type { InputRenderable, KeyEvent } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useEffect, useRef, useState } from "react";
import {
  MODALITIES,
  type ModelConfig,
  REASONING_VARIANTS,
  normalizeModalities,
} from "../../../config/schema.js";
import type { ModelConfigInput, SettingsController } from "../../../config/settings.js";
import { displayWidth } from "../../render.js";
import { Header, StatusBar } from "../components/frame.js";
import { glyphs } from "../glyphs.js";
import { MODEL_WIZARD_HINTS } from "../keymap.js";
import {
  MODEL_WIZARD_STEPS,
  type ModelWizardDraft,
  type ModelWizardStepId,
  buildModelInput,
  effortChoices,
  initialModelDraft,
  modelReviewRows,
  validateModelStep,
} from "../settings/model-wizard.js";
import { palette } from "../theme.js";

export interface ModelWizardResult {
  saved: boolean;
  input: ModelConfigInput | null;
}

export interface ModelWizardProps {
  controller: SettingsController;
  providerName: string;
  providerLabel: string;
  existing?: ModelConfig | null;
  workspace: string;
  onDone: (result: ModelWizardResult) => void;
}

const STEP_TITLES: Record<ModelWizardStepId, string> = {
  id: "Model ID",
  displayName: "Display name",
  modalities: "Multimodality",
  variants: "Reasoning variants",
  effort: "Reasoning effort",
  maxTokens: "Max tokens",
  contextWindow: "Context window",
  temperature: "Temperature",
  review: "Review",
};

function isTextStep(step: ModelWizardStepId): boolean {
  return (
    step === "id" ||
    step === "displayName" ||
    step === "maxTokens" ||
    step === "contextWindow" ||
    step === "temperature"
  );
}

function textValue(step: ModelWizardStepId, draft: ModelWizardDraft): string {
  switch (step) {
    case "id":
      return draft.id;
    case "displayName":
      return draft.displayName;
    case "maxTokens":
      return draft.maxTokens;
    case "contextWindow":
      return draft.contextWindowTokens;
    case "temperature":
      return draft.temperature;
    default:
      return "";
  }
}

function withTextValue(
  step: ModelWizardStepId,
  draft: ModelWizardDraft,
  value: string,
): ModelWizardDraft {
  switch (step) {
    case "id":
      return { ...draft, id: value };
    case "displayName":
      return { ...draft, displayName: value };
    case "maxTokens":
      return { ...draft, maxTokens: value };
    case "contextWindow":
      return { ...draft, contextWindowTokens: value };
    case "temperature":
      return { ...draft, temperature: value };
    default:
      return draft;
  }
}

function stepPrompt(
  step: ModelWizardStepId,
  defaults: { maxTokens: number; contextWindowTokens: number; temperature: number },
): string {
  switch (step) {
    case "id":
      return "Unique model id used in API calls (required):";
    case "displayName":
      return "Name shown in the UI (blank uses the model id):";
    case "modalities":
      return "Select input modalities (space toggles; text is always enabled):";
    case "variants":
      return "Select the reasoning variants this model supports (space toggles):";
    case "effort":
      return "Default reasoning effort for this model:";
    case "maxTokens":
      return `Output token limit (blank inherits ${defaults.maxTokens}):`;
    case "contextWindow":
      return `Context window in tokens (blank inherits ${defaults.contextWindowTokens}):`;
    case "temperature":
      return `Sampling temperature 0-2 (blank inherits ${defaults.temperature}):`;
    case "review":
      return "Save this model configuration?";
  }
}

/**
 * Step-by-step model editor used by /settings (provider detail → Add model… /
 * a model row, and Settings → Model → Add model…). Full-screen overlay with
 * its own header/status bar so the settings view underneath keeps its section
 * stack when the wizard closes.
 */
export function ModelWizard({
  controller,
  providerName,
  providerLabel,
  existing = null,
  workspace,
  onDone,
}: ModelWizardProps) {
  const defaults = controller.overview();
  const existingIds = controller.providerModels(providerName);
  const [stepIndex, setStepIndex] = useState(0);
  const [draft, setDraft] = useState<ModelWizardDraft>(() => initialModelDraft(existing));
  const [listIndex, setListIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<InputRenderable | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const currentStep = MODEL_WIZARD_STEPS[stepIndex] ?? "id";

  const goToStep = (index: number, from: ModelWizardDraft): void => {
    const step = MODEL_WIZARD_STEPS[index] ?? "id";
    setStepIndex(index);
    setError(null);
    if (step === "effort") {
      const choices = effortChoices(from.reasoningVariants);
      const active = choices.indexOf(from.reasoningEffort);
      setListIndex(active >= 0 ? active : 0);
    } else {
      setListIndex(0);
    }
  };

  useEffect(() => {
    if (!isTextStep(currentStep)) return;
    const input = inputRef.current;
    if (!input) return;
    input.setCursor(0, displayWidth(textValue(currentStep, draftRef.current)));
  }, [currentStep]);

  const back = (): void => {
    if (stepIndex === 0) {
      onDone({ saved: false, input: null });
      return;
    }
    goToStep(stepIndex - 1, draft);
  };

  const save = (): void => {
    const input = buildModelInput(draft);
    const result = existing
      ? controller.updateModel(providerName, existing.id, input)
      : controller.addModel(providerName, input);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onDone({ saved: true, input });
  };

  const next = (): void => {
    const check = validateModelStep(currentStep, draft, {
      existingId: existing?.id ?? null,
      existingIds,
    });
    if (!check.ok) {
      setError(check.error);
      return;
    }
    if (currentStep === "review") {
      save();
      return;
    }
    let nextDraft = draft;
    if (currentStep === "variants") {
      const choices = effortChoices(draft.reasoningVariants);
      if (!choices.includes(draft.reasoningEffort)) {
        nextDraft = { ...draft, reasoningEffort: choices[0] ?? "inherit" };
        setDraft(nextDraft);
      }
    }
    goToStep(stepIndex + 1, nextDraft);
  };

  const toggleVariantAt = (index: number): void => {
    const effort = REASONING_VARIANTS[index];
    if (!effort) return;
    setError(null);
    setDraft((prev) => {
      const selected = prev.reasoningVariants.includes(effort);
      const raw = selected
        ? prev.reasoningVariants.filter((e) => e !== effort)
        : [...prev.reasoningVariants, effort];
      const reasoningVariants = REASONING_VARIANTS.filter((e) => raw.includes(e));
      const choices = effortChoices(reasoningVariants);
      const reasoningEffort = choices.includes(prev.reasoningEffort)
        ? prev.reasoningEffort
        : (choices[0] ?? "inherit");
      return { ...prev, reasoningVariants, reasoningEffort };
    });
  };

  const toggleModalityAt = (index: number): void => {
    const modality = MODALITIES[index];
    if (!modality || modality === "text") return;
    setError(null);
    setDraft((prev) => {
      const selected = prev.modalities.includes(modality);
      const raw = selected
        ? prev.modalities.filter((m) => m !== modality)
        : [...prev.modalities, modality];
      return { ...prev, modalities: normalizeModalities(raw) };
    });
  };

  const chooseEffort = (index: number): void => {
    const choices = effortChoices(draft.reasoningVariants);
    const choice = choices[index];
    if (!choice) return;
    const nextDraft = { ...draft, reasoningEffort: choice };
    setDraft(nextDraft);
    setError(null);
    goToStep(stepIndex + 1, nextDraft);
  };

  useKeyboard((key: KeyEvent) => {
    if (currentStep === "modalities") {
      const count = MODALITIES.length;
      if (key.name === "up" || (key.name === "k" && !key.ctrl && !key.meta)) {
        setListIndex((i) => (i - 1 + count) % count);
        key.preventDefault();
        return;
      }
      if (key.name === "down" || (key.name === "j" && !key.ctrl && !key.meta)) {
        setListIndex((i) => (i + 1) % count);
        key.preventDefault();
        return;
      }
      if (key.name === "space" || key.sequence === " ") {
        toggleModalityAt(listIndex);
        key.preventDefault();
        return;
      }
      if (key.name === "return" || key.name === "kpenter") {
        next();
        key.preventDefault();
        return;
      }
      if (key.name === "escape") {
        back();
        key.preventDefault();
      }
      return;
    }

    if (currentStep === "variants") {
      if (key.name === "up" || (key.name === "k" && !key.ctrl && !key.meta)) {
        setListIndex((i) => (i - 1 + REASONING_VARIANTS.length) % REASONING_VARIANTS.length);
        key.preventDefault();
        return;
      }
      if (key.name === "down" || (key.name === "j" && !key.ctrl && !key.meta)) {
        setListIndex((i) => (i + 1) % REASONING_VARIANTS.length);
        key.preventDefault();
        return;
      }
      if (key.name === "space" || key.sequence === " ") {
        toggleVariantAt(listIndex);
        key.preventDefault();
        return;
      }
      if (key.name === "return" || key.name === "kpenter") {
        next();
        key.preventDefault();
        return;
      }
      if (key.name === "escape") {
        back();
        key.preventDefault();
      }
      return;
    }

    if (currentStep === "effort") {
      const choices = effortChoices(draft.reasoningVariants);
      if (key.name === "up" || (key.name === "k" && !key.ctrl && !key.meta)) {
        setListIndex((i) => (i - 1 + choices.length) % choices.length);
        key.preventDefault();
        return;
      }
      if (key.name === "down" || (key.name === "j" && !key.ctrl && !key.meta)) {
        setListIndex((i) => (i + 1) % choices.length);
        key.preventDefault();
        return;
      }
      if (key.name === "return" || key.name === "kpenter") {
        chooseEffort(listIndex);
        key.preventDefault();
        return;
      }
      if (key.name === "escape") {
        back();
        key.preventDefault();
      }
      return;
    }

    if (key.name === "escape") {
      back();
      key.preventDefault();
      return;
    }
    if (key.name === "return" || key.name === "kpenter") {
      next();
      key.preventDefault();
    }
  });

  const choices = effortChoices(draft.reasoningVariants);

  return (
    <box
      position="absolute"
      left={0}
      top={0}
      width="100%"
      height="100%"
      flexDirection="column"
      backgroundColor={palette.background}
    >
      <Header view="settings / model" workspace={workspace} busySince={null} />
      <box flexGrow={1} minHeight={0} flexDirection="column" paddingLeft={2} paddingRight={2}>
        <box height={1} />
        <text fg={palette.onSurface} attributes={palette.bold}>
          {existing ? `Edit model — ${providerLabel}` : `Add model — ${providerLabel}`}
        </text>
        <text fg={palette.muted}>{`Step ${stepIndex + 1} of ${MODEL_WIZARD_STEPS.length}`}</text>
        <box height={1} />
        <box
          border
          borderStyle="rounded"
          borderColor={error ? palette.error : palette.primary}
          backgroundColor={palette.surface}
          flexDirection="column"
          paddingLeft={2}
          paddingRight={2}
          flexShrink={0}
        >
          <text fg={error ? palette.error : palette.primary} attributes={palette.bold}>
            {STEP_TITLES[currentStep]}
          </text>
          <text fg={palette.muted}>{stepPrompt(currentStep, defaults)}</text>

          {isTextStep(currentStep) ? (
            <box height={1} flexDirection="row">
              <text fg={palette.primary} flexShrink={0}>
                {`${glyphs.prompt} `}
              </text>
              <input
                key={currentStep}
                ref={inputRef}
                focused
                value={textValue(currentStep, draft)}
                textColor={palette.onSurface}
                backgroundColor={palette.surface}
                focusedBackgroundColor={palette.surface}
                focusedTextColor={palette.onSurface}
                cursorColor={palette.primary}
                onInput={(value) => {
                  setError(null);
                  setDraft((prev) => withTextValue(currentStep, prev, value));
                }}
                style={{ flexGrow: 1 }}
              />
            </box>
          ) : null}

          {currentStep === "modalities"
            ? MODALITIES.map((modality, i) => {
                const selected = i === listIndex;
                const checked = draft.modalities.includes(modality);
                const locked = modality === "text";
                return (
                  <box
                    key={modality}
                    height={1}
                    flexDirection="row"
                    backgroundColor={
                      selected && !palette.monochrome ? palette.primary : palette.surface
                    }
                    onMouseDown={() => {
                      if (i !== listIndex) setListIndex(i);
                      else toggleModalityAt(i);
                    }}
                  >
                    <text
                      fg={selected ? palette.onPrimary : palette.onSurface}
                      attributes={selected && palette.monochrome ? palette.inverse : 0}
                    >
                      {`${selected ? `${glyphs.prompt} ` : "  "}${checked ? "[x]" : "[ ]"} ${modality}${locked ? " (default)" : ""}`}
                    </text>
                  </box>
                );
              })
            : null}

          {currentStep === "variants"
            ? REASONING_VARIANTS.map((effort, i) => {
                const selected = i === listIndex;
                const checked = draft.reasoningVariants.includes(effort);
                return (
                  <box
                    key={effort}
                    height={1}
                    flexDirection="row"
                    backgroundColor={
                      selected && !palette.monochrome ? palette.primary : palette.surface
                    }
                    onMouseDown={() => {
                      if (i === listIndex) toggleVariantAt(i);
                      else setListIndex(i);
                    }}
                  >
                    <text
                      fg={selected ? palette.onPrimary : palette.onSurface}
                      attributes={selected && palette.monochrome ? palette.inverse : 0}
                    >
                      {`${selected ? `${glyphs.prompt} ` : "  "}${checked ? "[x]" : "[ ]"} ${effort}`}
                    </text>
                  </box>
                );
              })
            : null}

          {currentStep === "effort"
            ? choices.map((choice, i) => {
                const selected = i === listIndex;
                const label = choice === "inherit" ? "inherit (global default)" : choice;
                return (
                  <box
                    key={choice}
                    height={1}
                    flexDirection="row"
                    backgroundColor={
                      selected && !palette.monochrome ? palette.primary : palette.surface
                    }
                    onMouseDown={() => {
                      if (i === listIndex) chooseEffort(i);
                      else setListIndex(i);
                    }}
                  >
                    <text
                      fg={selected ? palette.onPrimary : palette.onSurface}
                      attributes={selected && palette.monochrome ? palette.inverse : 0}
                    >
                      {`${selected ? `${glyphs.prompt} ` : "  "}${label}`}
                    </text>
                  </box>
                );
              })
            : null}

          {currentStep === "review"
            ? modelReviewRows(providerLabel, draft, defaults).map((row) => (
                <box key={row.label} height={1} flexDirection="row" justifyContent="space-between">
                  <text fg={palette.muted}>{row.label}</text>
                  <text fg={palette.onSurface}>{row.value}</text>
                </box>
              ))
            : null}

          {error ? <text fg={palette.error}>{`✗ ${error}`}</text> : null}
        </box>
      </box>
      <StatusBar hints={MODEL_WIZARD_HINTS} />
    </box>
  );
}
