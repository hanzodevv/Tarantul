/** @jsxImportSource @opentui/react */
import { type InputRenderable, type KeyEvent, decodePasteBytes } from "@opentui/core";
import { useKeyboard, usePaste, useTerminalDimensions } from "@opentui/react";
import { useEffect, useReducer, useRef, useState } from "react";
import type { SettingsResult } from "../../../config/settings.js";
import { displayWidth } from "../../render.js";
import { glyphs } from "../glyphs.js";
import {
  ROOT_SECTION,
  type SettingsEnv,
  type SettingsField,
  buildSection,
} from "../settings/registry.js";
import { type TuiStore, askModal } from "../store.js";
import { palette } from "../theme.js";

type EditMode =
  | { fieldId: string; kind: "text" | "number"; value: string }
  | { fieldId: string; kind: "masked"; value: string };

interface FieldError {
  fieldId: string;
  message: string;
}

export interface SettingsViewProps {
  env: SettingsEnv;
  store: TuiStore;
  /** True while a selector modal (choice / model picker) is open. */
  modalOpen: boolean;
  /** Reports the current section title for the `settings / <title>` header. */
  onTitle: (title: string) => void;
}

/**
 * Full-window `/settings` view (settings.png): a panel with the current
 * section's rows, `❯` on the highlighted one (filled with primary). Enter
 * toggles booleans, opens sections, opens a choice modal, or starts an inline
 * edit; Esc goes back one level and leaves settings from the root. Invalid
 * input turns the panel border to error with the reason under the row.
 */
export function SettingsView({ env, store, modalOpen, onTitle }: SettingsViewProps) {
  const { width, height } = useTerminalDimensions();
  const [sectionId, setSectionId] = useState(ROOT_SECTION);
  const [stack, setStack] = useState<string[]>([]);
  const [index, setIndex] = useState(0);
  const [edit, setEdit] = useState<EditMode | null>(null);
  const [error, setError] = useState<FieldError | null>(null);
  const [, forceRender] = useReducer((n: number) => n + 1, 0);
  const inputRef = useRef<InputRenderable | null>(null);

  const section = buildSection(sectionId, env);
  const total = section.fields.length;

  useEffect(() => {
    onTitle(section.title);
  }, [section.title, onTitle]);

  // Start an edit with the cursor at the end of the existing value.
  const editingFieldId = edit?.fieldId ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when a new row starts editing
  useEffect(() => {
    if (!edit || edit.kind === "masked") return;
    const input = inputRef.current;
    if (!input) return;
    input.setCursor(0, displayWidth(edit.value));
  }, [editingFieldId]);

  const openSection = (id: string): void => {
    setStack((prev) => [...prev, sectionId]);
    setSectionId(id);
    setIndex(0);
    setEdit(null);
    setError(null);
  };

  const goBack = (): void => {
    setEdit(null);
    setError(null);
    if (stack.length === 0) {
      env.exit();
      return;
    }
    const previous = stack[stack.length - 1] ?? ROOT_SECTION;
    setStack(stack.slice(0, -1));
    setSectionId(previous);
    setIndex(0);
  };

  const handleResult = (fieldId: string, result: SettingsResult): void => {
    if (result.ok) {
      setEdit(null);
      setError(null);
      forceRender();
    } else {
      setError({ fieldId, message: result.error });
    }
  };

  const applyEdit = (active: EditMode, field: SettingsField): void => {
    const spec = field.edit;
    if (!spec) {
      setEdit(null);
      return;
    }
    if (spec.kind === "text") {
      const raw = active.value.trim();
      if (spec.masked && raw.length === 0) {
        setEdit(null);
        setError(null);
        return;
      }
      handleResult(field.id, spec.apply(raw));
      return;
    }
    if (spec.kind === "number") {
      handleResult(field.id, spec.apply(active.value));
    }
  };

  const activate = (field: SettingsField, fieldIndex: number): void => {
    if (field.separator) return;
    setIndex(fieldIndex);
    setError(null);
    if (field.opens) {
      openSection(field.opens);
      return;
    }
    const spec = field.edit;
    if (!spec) return;
    switch (spec.kind) {
      case "toggle":
        handleResult(field.id, spec.apply(!spec.value()));
        break;
      case "back":
        goBack();
        break;
      case "action":
        void spec.run();
        break;
      case "text":
        setEdit({
          fieldId: field.id,
          kind: spec.masked ? "masked" : "text",
          value: spec.masked ? "" : spec.initial(),
        });
        break;
      case "number":
        setEdit({ fieldId: field.id, kind: "number", value: spec.initial() });
        break;
      case "choice": {
        const selected = Math.max(0, spec.choices.indexOf(spec.current()));
        void (async () => {
          const picked = await askModal(store, {
            title: field.label,
            options: spec.choices.map((choice) => ({ label: choice })),
            escResolvesTo: null,
            accent: "info",
            selectedIndex: selected,
          });
          if (picked === null) return;
          const choice = spec.choices[picked];
          if (choice) handleResult(field.id, spec.apply(choice));
        })();
        break;
      }
    }
  };

  const move = (delta: number): void => {
    let next = index + delta;
    while (next >= 0 && next < total) {
      if (!section.fields[next]?.separator) {
        setIndex(next);
        setError(null);
        return;
      }
      next += delta;
    }
    setError(null);
  };

  useKeyboard((key: KeyEvent) => {
    if (modalOpen) return;

    if (edit) {
      if (edit.kind === "masked") {
        if (key.name === "escape") {
          setEdit(null);
          setError(null);
          key.preventDefault();
          return;
        }
        if (key.name === "return" || key.name === "kpenter") {
          const field = section.fields.find((f) => f.id === edit.fieldId);
          if (field) applyEdit(edit, field);
          key.preventDefault();
          return;
        }
        if (key.name === "backspace" || key.name === "delete") {
          setEdit({ ...edit, value: edit.value.slice(0, -1) });
          key.preventDefault();
          return;
        }
        if (key.ctrl && key.name === "u") {
          setEdit({ ...edit, value: "" });
          key.preventDefault();
          return;
        }
        const seq = key.sequence;
        if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
          setEdit({ ...edit, value: edit.value + seq });
          key.preventDefault();
        }
        return;
      }
      if (key.name === "escape") {
        setEdit(null);
        setError(null);
        key.preventDefault();
        return;
      }
      if (key.name === "return" || key.name === "kpenter") {
        const field = section.fields.find((f) => f.id === edit.fieldId);
        if (field) applyEdit(edit, field);
        key.preventDefault();
      }
      return;
    }

    if (key.name === "up" || (key.name === "k" && !key.ctrl && !key.meta)) {
      move(-1);
      key.preventDefault();
      return;
    }
    if (key.name === "down" || (key.name === "j" && !key.ctrl && !key.meta)) {
      move(1);
      key.preventDefault();
      return;
    }
    if (key.name === "escape") {
      goBack();
      key.preventDefault();
      return;
    }
    if (key.name === "return" || key.name === "kpenter") {
      const field = section.fields[index];
      if (field) activate(field, index);
      key.preventDefault();
    }
  });

  usePaste((event) => {
    if (!edit || edit.kind !== "masked") return;
    const text = decodePasteBytes(event.bytes).replace(/\s+/g, "");
    if (text.length === 0) return;
    setEdit({ ...edit, value: edit.value + text });
    event.preventDefault();
  });

  const maxVisible = Math.max(4, height - 11);
  const visibleCount = Math.min(total, maxVisible);
  const start =
    total > visibleCount
      ? Math.max(0, Math.min(index - Math.floor(visibleCount / 2), total - visibleCount))
      : 0;
  const visible = section.fields.slice(start, start + visibleCount);

  return (
    <box flexGrow={1} minHeight={0} flexDirection="column" paddingLeft={2} paddingRight={2}>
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
          {section.heading}
        </text>
        {visible.map((field, i) => {
          const fieldIndex = start + i;
          if (field.separator) {
            return (
              <box key={field.id} height={1} flexShrink={0}>
                <text fg={palette.muted}>{"─".repeat(Math.max(4, width - 10))}</text>
              </box>
            );
          }
          const selected = fieldIndex === index && !edit;
          const editing = edit !== null && edit.fieldId === field.id;
          const selectedBg = selected && !palette.monochrome ? palette.primary : palette.surface;
          const selectedFg = selected ? palette.onPrimary : palette.onSurface;
          const metaFg = selected ? palette.onPrimary : palette.muted;
          const emphasis = selected && palette.monochrome ? palette.inverse : 0;
          const showError = error !== null && error.fieldId === field.id;

          return (
            <box key={field.id} flexDirection="column" flexShrink={0}>
              <box
                height={1}
                flexDirection="row"
                justifyContent="space-between"
                backgroundColor={selectedBg}
                onMouseDown={() => {
                  if (edit) return;
                  if (fieldIndex === index) activate(field, fieldIndex);
                  else {
                    setIndex(fieldIndex);
                    setError(null);
                  }
                }}
              >
                <text fg={selectedFg} attributes={emphasis}>
                  {`${selected ? `${glyphs.prompt} ` : "  "}${field.label}`}
                </text>
                {editing && edit?.kind === "masked" ? (
                  <text fg={palette.primary}>
                    {`${glyphs.prompt} ${"•".repeat(edit.value.length)}▌`}
                  </text>
                ) : editing && edit ? (
                  <input
                    ref={inputRef}
                    focused
                    value={edit.value}
                    textColor={palette.onSurface}
                    backgroundColor={palette.surface}
                    focusedBackgroundColor={palette.surface}
                    focusedTextColor={palette.onSurface}
                    cursorColor={palette.primary}
                    onInput={(value) => {
                      setEdit((current) => (current ? { ...current, value } : current));
                    }}
                    style={{ width: 36 }}
                  />
                ) : (
                  <text fg={metaFg} attributes={emphasis}>
                    {field.display}
                  </text>
                )}
              </box>
              {showError ? <text fg={palette.error}>{`  ${error?.message ?? ""}`}</text> : null}
            </box>
          );
        })}
      </box>
    </box>
  );
}
