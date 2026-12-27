/** @jsxImportSource @opentui/react */

import { homedir } from "node:os";
import { type KeyEvent, decodePasteBytes } from "@opentui/core";
import { useKeyboard, usePaste } from "@opentui/react";
import { useState } from "react";
import { saveConfig } from "../../../config/loader.js";
import {
  type Config,
  getWorkspacePath as getWorkspacePathFromConfig,
} from "../../../config/schema.js";
import { SettingsController } from "../../../config/settings.js";
import { Header, StatusBar } from "../components/frame.js";
import { glyphs } from "../glyphs.js";
import { ONBOARD_HINTS } from "../keymap.js";
import { type OnboardingProvider, providerFromName, providerRows } from "../onboarding.js";
import { mountScreen } from "../screen.js";
import { type ColorInput, palette } from "../theme.js";

export interface OnboardingResult {
  /** True once a provider was chosen (with or without a key); false on a full skip. */
  completed: boolean;
  /** Model applied at the last step, if any. */
  model: string | null;
}

type NoteTone = "success" | "muted" | "error";

type Step =
  | { kind: "provider" }
  | { kind: "other"; value: string; error: string | null }
  | { kind: "key"; provider: OnboardingProvider; value: string }
  | { kind: "model"; provider: OnboardingProvider; value: string };

function noteColor(tone: NoteTone): ColorInput {
  if (tone === "success") return palette.success;
  if (tone === "error") return palette.error;
  return palette.muted;
}

/**
 * First-run wizard inside the TUI (onboarding.png): provider → API key
 * (masked, skipped for local/oauth providers) → model. Esc skips the current
 * step or, at the first step, the whole wizard; every choice goes through
 * {@link SettingsController} so it validates and persists like a later edit.
 */
export function OnboardingView({
  controller,
  onDone,
}: {
  controller: SettingsController;
  onDone: (result: OnboardingResult) => void;
}) {
  const rows = providerRows();
  const [step, setStep] = useState<Step>({ kind: "provider" });
  const [index, setIndex] = useState(0);
  const [note, setNote] = useState<{ text: string; tone: NoteTone } | null>(null);

  const finish = (completed: boolean, model: string | null): void => {
    onDone({ completed, model });
  };

  const chooseProvider = (provider: OnboardingProvider): void => {
    controller.setProvider(provider.name);
    if (provider.needsKey) {
      setNote(null);
      setStep({ kind: "key", provider, value: "" });
    } else {
      setNote({ text: `${provider.label} runs locally — no API key needed.`, tone: "muted" });
      setStep({ kind: "model", provider, value: "" });
    }
  };

  useKeyboard((key: KeyEvent) => {
    if (step.kind === "provider") {
      if (key.name === "up" || (key.name === "k" && !key.ctrl && !key.meta)) {
        setIndex((i) => (i - 1 + rows.length) % rows.length);
        key.preventDefault();
      } else if (key.name === "down" || (key.name === "j" && !key.ctrl && !key.meta)) {
        setIndex((i) => (i + 1) % rows.length);
        key.preventDefault();
      } else if (key.name === "return" || key.name === "kpenter") {
        const row = rows[index];
        if (row?.other) setStep({ kind: "other", value: "", error: null });
        else if (row) chooseProvider(row);
        key.preventDefault();
      } else if (key.name === "escape") {
        finish(false, null);
        key.preventDefault();
      }
      return;
    }

    if (step.kind === "key") {
      if (key.name === "escape") {
        setNote({ text: "No key set — add one later with /settings.", tone: "muted" });
        setStep({ kind: "model", provider: step.provider, value: "" });
        key.preventDefault();
        return;
      }
      if (key.name === "return" || key.name === "kpenter") {
        const value = step.value.trim();
        if (value.length > 0) {
          const result = controller.setApiKey(step.provider.name, value);
          if (!result.ok) {
            setNote({ text: result.error, tone: "error" });
            key.preventDefault();
            return;
          }
          setNote({ text: "✓ API key saved.", tone: "success" });
        } else {
          setNote({ text: "No key set — add one later with /settings.", tone: "muted" });
        }
        setStep({ kind: "model", provider: step.provider, value: "" });
        key.preventDefault();
        return;
      }
      if (key.name === "backspace" || key.name === "delete") {
        setStep({ ...step, value: step.value.slice(0, -1) });
        key.preventDefault();
        return;
      }
      if (key.ctrl && key.name === "u") {
        setStep({ ...step, value: "" });
        key.preventDefault();
        return;
      }
      const seq = key.sequence;
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
        setStep({ ...step, value: step.value + seq });
        key.preventDefault();
      }
      return;
    }

    // Text steps: typing goes to the focused <input>; Enter / Esc are ours.
    if (step.kind === "other") {
      if (key.name === "escape") {
        setStep({ kind: "provider" });
        key.preventDefault();
        return;
      }
      if (key.name === "return" || key.name === "kpenter") {
        const found = providerFromName(step.value);
        if (!found) {
          setStep({
            ...step,
            error: `Unknown provider '${step.value.trim()}'. Pick from the list.`,
          });
        } else {
          chooseProvider(found);
        }
        key.preventDefault();
      }
      return;
    }

    if (step.kind === "model") {
      if (key.name === "escape") {
        finish(true, null);
        key.preventDefault();
        return;
      }
      if (key.name === "return" || key.name === "kpenter") {
        const model = step.value.trim() || step.provider.defaultModel;
        if (model.length > 0) {
          if (!controller.providerModels(step.provider.name).includes(model)) {
            const added = controller.addModel(step.provider.name, { id: model });
            if (!added.ok) {
              setNote({ text: added.error, tone: "error" });
              key.preventDefault();
              return;
            }
          }
          const result = controller.setModel(model);
          if (!result.ok) {
            setNote({ text: result.error, tone: "error" });
            key.preventDefault();
            return;
          }
          finish(true, model);
        } else {
          finish(true, null);
        }
        key.preventDefault();
      }
    }
  });

  usePaste((event) => {
    if (step.kind !== "key") return;
    const text = decodePasteBytes(event.bytes).replace(/\s+/g, "");
    if (text.length === 0) return;
    setStep({ ...step, value: step.value + text });
    event.preventDefault();
  });

  return (
    <box flexGrow={1} minHeight={0} flexDirection="column" paddingLeft={2} paddingRight={2}>
      <box height={1} />
      <text fg={palette.onSurface} attributes={palette.bold}>
        Welcome to tarantul
      </text>
      <text fg={palette.onSurface}>A quick setup to get your assistant talking to a model.</text>
      <text fg={palette.onSurface}>
        Press Esc at any step to skip and finish later with /settings.
      </text>

      {step.kind === "provider" ? (
        <box flexDirection="column" flexShrink={0}>
          <box height={1} />
          <text fg={palette.primary} attributes={palette.bold}>
            Step 1 — Choose your LLM provider
          </text>
          {rows.map((row, i) => {
            const selected = i === index;
            return (
              <box
                key={row.name}
                height={1}
                flexDirection="row"
                justifyContent="space-between"
                backgroundColor={
                  selected && !palette.monochrome ? palette.primary : palette.surface
                }
                onMouseDown={() => {
                  setIndex(i);
                  if (row.other) setStep({ kind: "other", value: "", error: null });
                  else chooseProvider(row);
                }}
              >
                <text fg={selected ? palette.onPrimary : palette.onSurface}>
                  {`${selected ? `${glyphs.prompt} ` : "  "}${row.label}`}
                </text>
                <text fg={selected ? palette.onPrimary : palette.muted}>{row.hint}</text>
              </box>
            );
          })}
        </box>
      ) : null}

      {step.kind === "other" ? (
        <box flexDirection="column" flexShrink={0}>
          <box height={1} />
          <text fg={palette.primary} attributes={palette.bold}>
            Step 1 — Provider name
          </text>
          <text fg={palette.muted}>
            Provider name (e.g. groq, ollama, mistral), Esc to go back:
          </text>
          <box height={1} flexDirection="row">
            <text fg={palette.primary}>{`${glyphs.prompt} `}</text>
            <input
              focused
              value={step.value}
              textColor={palette.onSurface}
              backgroundColor={palette.background}
              focusedBackgroundColor={palette.background}
              focusedTextColor={palette.onSurface}
              cursorColor={palette.primary}
              onInput={(value) => setStep({ ...step, value })}
              style={{ flexGrow: 1 }}
            />
          </box>
          {step.error ? <text fg={palette.error}>{`✗ ${step.error}`}</text> : null}
        </box>
      ) : null}

      {step.kind === "key" ? (
        <box flexDirection="column" flexShrink={0}>
          <box height={1} />
          <text fg={palette.primary} attributes={palette.bold}>
            {`Step 2 — API key for ${step.provider.label}`}
          </text>
          <text fg={palette.onSurface}>Paste your API key (input is masked; Esc to skip):</text>
          <text>
            <span fg={palette.primary}>{`${glyphs.prompt} `}</span>
            <span fg={palette.onSurface}>{`${"•".repeat(step.value.length)}▌`}</span>
          </text>
        </box>
      ) : null}

      {step.kind === "model" ? (
        <box flexDirection="column" flexShrink={0}>
          {note ? (
            <box flexDirection="column" flexShrink={0}>
              <box height={1} />
              <text fg={noteColor(note.tone)}>{note.text}</text>
            </box>
          ) : null}
          <box height={1} />
          <text fg={palette.primary} attributes={palette.bold}>
            Step 3 — Model
          </text>
          <box height={1} flexDirection="row">
            <text fg={palette.primary}>{`${glyphs.prompt} `}</text>
            <input
              focused
              value={step.value}
              textColor={palette.onSurface}
              backgroundColor={palette.background}
              focusedBackgroundColor={palette.background}
              focusedTextColor={palette.onSurface}
              cursorColor={palette.primary}
              onInput={(value) => setStep({ ...step, value })}
              style={{ flexGrow: 1 }}
            />
          </box>
        </box>
      ) : null}
    </box>
  );
}

/** Standalone onboarding screen (for `tarantul onboard`): header + view + status bar. */
export function OnboardingScreen({
  controller,
  workspace,
  onDone,
}: {
  controller: SettingsController;
  workspace: string;
  onDone: (result: OnboardingResult) => void;
}) {
  return (
    <box width="100%" height="100%" flexDirection="column" backgroundColor={palette.background}>
      <Header view="onboard" workspace={workspace} busySince={null} />
      <OnboardingView controller={controller} onDone={onDone} />
      <StatusBar hints={ONBOARD_HINTS} />
    </box>
  );
}

/**
 * Standalone TUI onboarding for the `onboard` subcommand. Writes the default
 * config first (like the legacy wizard) so a skipped run still leaves a usable
 * file, then runs the wizard in its own fullscreen mount.
 */
export async function runOnboardingTui(opts: {
  configPath: string;
  baseConfig: Config;
}): Promise<OnboardingResult> {
  saveConfig(opts.baseConfig, opts.configPath);
  const controller = new SettingsController(opts.baseConfig, opts.configPath);
  const workspace = getWorkspacePathFromConfig(opts.baseConfig).replace(homedir(), "~");
  let result: OnboardingResult = { completed: false, model: null };
  const handle = await mountScreen((exit) => (
    <OnboardingScreen
      controller={controller}
      workspace={workspace}
      onDone={(value) => {
        result = value;
        exit();
      }}
    />
  ));
  await handle.waitUntilExit();
  return result;
}
