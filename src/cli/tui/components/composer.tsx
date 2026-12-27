/** @jsxImportSource @opentui/react */
import type { TextareaRenderable } from "@opentui/core";
import { type RefObject, useEffect, useState } from "react";
import { displayWidth } from "../../render.js";
import type { CommandDef } from "../commands.js";
import { modelLabel } from "../format.js";
import { glyphs } from "../glyphs.js";
import { palette } from "../theme.js";

export const COMPOSER_MIN_ROWS = 1;
export const COMPOSER_MAX_ROWS = 8;

function clampRows(n: number): number {
  return Math.min(COMPOSER_MAX_ROWS, Math.max(COMPOSER_MIN_ROWS, n));
}

export interface ComposerProps {
  textareaRef: RefObject<TextareaRenderable | null>;
  model: string;
  /** Effective reasoning effort for the active model; shown as `model [effort]`. */
  reasoningEffort?: string | null;
  /** Display name of the active model; falls back to the short model id. */
  displayName?: string | null;
  focused: boolean;
  /** Enter submitted the draft (Ctrl+J inserts a newline). */
  onSubmit: () => void;
  /** Every content change: the whole draft. */
  onDraft: (text: string) => void;
  /** Draft restored when the composer mounts (survives modals and resizes). */
  draft: string;
  /** Messages waiting for the running turn to finish. */
  queued?: number;
  /** Click on the model name opens the model picker. */
  onModelClick?: () => void;
}

/**
 * Rounded input box: `❯` prompt and a 1..8 line textarea (scrolls after that);
 * the model name (start-screen.png) and `queued: N` sit on a row directly
 * below the box, right-aligned. No placeholder text — the mockups show an
 * empty box with the block cursor.
 */
export function Composer({
  textareaRef,
  model,
  reasoningEffort = null,
  displayName = null,
  focused,
  onSubmit,
  onDraft,
  draft,
  queued = 0,
  onModelClick,
}: ComposerProps) {
  const [rows, setRows] = useState(() => clampRows(draft.split("\n").length));

  // Freshly mounted after an overlay or a resize: `initialValue` restores the
  // text but parks the cursor at 0, so put it back at the end.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per mount
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || draft.length === 0) return;
    const lines = draft.split("\n");
    textarea.setCursor(lines.length - 1, displayWidth(lines[lines.length - 1] ?? ""));
  }, []);

  const sync = (): void => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    setRows(clampRows(textarea.lineCount));
    onDraft(textarea.plainText);
  };

  return (
    <box flexShrink={0} paddingLeft={2} paddingRight={2} marginBottom={1} flexDirection="column">
      <box
        border
        borderStyle="rounded"
        borderColor={palette.border}
        backgroundColor={palette.surface}
        flexDirection="row"
        height={rows + 2}
        paddingLeft={1}
        paddingRight={1}
      >
        <text fg={palette.primary} flexShrink={0}>
          {`${glyphs.prompt} `}
        </text>
        <textarea
          ref={textareaRef}
          initialValue={draft}
          focused={focused}
          textColor={palette.onSurface}
          backgroundColor={palette.surface}
          focusedBackgroundColor={palette.surface}
          focusedTextColor={palette.onSurface}
          cursorColor={palette.primary}
          keyBindings={[{ name: "return", action: "submit" }]}
          style={{ flexGrow: 1, height: rows }}
          onSubmit={onSubmit}
          onContentChange={sync}
        />
      </box>
      <box
        height={1}
        flexDirection="row"
        justifyContent="flex-end"
        paddingLeft={1}
        paddingRight={1}
        gap={2}
      >
        {queued > 0 ? <text fg={palette.secondary}>{`queued: ${queued}`}</text> : null}
        <text fg={palette.muted} onMouseDown={() => onModelClick?.()}>
          {modelLabel(model, reasoningEffort, displayName)}
        </text>
      </box>
    </box>
  );
}

/**
 * Slash-command popup above the composer (commands.png): name on the left,
 * description on the right, the highlighted row filled with the border token.
 */
export function Autocomplete({
  items,
  index,
  onPick,
}: {
  items: readonly CommandDef[];
  index: number;
  onPick?: (index: number) => void;
}) {
  return (
    <box flexShrink={0} paddingLeft={2} paddingRight={2} marginBottom={1}>
      <box
        border
        borderStyle="rounded"
        borderColor={palette.primary}
        backgroundColor={palette.surface}
        flexDirection="column"
      >
        {items.map((command, i) => {
          const selected = i === index;
          const emphasis = selected ? (palette.monochrome ? palette.inverse : palette.bold) : 0;
          return (
            <box
              key={command.id}
              height={1}
              flexDirection="row"
              justifyContent="space-between"
              paddingLeft={2}
              paddingRight={2}
              backgroundColor={selected && !palette.monochrome ? palette.border : palette.surface}
              onMouseDown={() => onPick?.(i)}
            >
              <text fg={palette.primary} attributes={emphasis}>
                {command.slash}
              </text>
              <text fg={selected ? palette.onSurface : palette.muted} attributes={emphasis}>
                {command.description}
              </text>
            </box>
          );
        })}
      </box>
    </box>
  );
}
