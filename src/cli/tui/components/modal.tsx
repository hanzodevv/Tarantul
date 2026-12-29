/** @jsxImportSource @opentui/react */
import { useTerminalDimensions } from "@opentui/react";
import { glyphs } from "../glyphs.js";
import { stripEmoji } from "../markdown.js";
import { palette } from "../theme.js";
import type { SelectorSpec } from "../types.js";

export interface ModalProps {
  spec: SelectorSpec;
  index: number;
  /** Row picked with the mouse. */
  onPick?: ((index: number) => void) | undefined;
  /** Wheel step over the modal (+1 down, -1 up). */
  onStep?: ((delta: number) => void) | undefined;
  /** Muted line under the box, e.g. `Model: anthropic/claude-haiku`. */
  preview?: string | undefined;
}

/**
 * Selector overlay, bottom-anchored above the status bar (sessions.png,
 * delete.png, model-*.png). Border and title take the spec's accent; the
 * highlighted row is filled with primary and prefixed with `❯`.
 * No vertical padding rows inside the border — the mockups go title, body,
 * options back to back. Long lists scroll a window around the highlight.
 */
export function Modal({ spec, index, onPick, onStep, preview }: ModalProps) {
  const accent = spec.accent === "warn" ? palette.warning : palette.primary;
  const body = spec.body ?? [];
  const { height } = useTerminalDimensions();

  const total = spec.options.length;
  const visibleCount = Math.min(total, Math.max(3, height - 14));
  let start = 0;
  if (total > visibleCount) {
    start = Math.max(0, Math.min(index - Math.floor(visibleCount / 2), total - visibleCount));
  }
  const visible = spec.options.slice(start, start + visibleCount);

  return (
    <box flexShrink={0} flexDirection="column" paddingLeft={2} paddingRight={2} marginBottom={1}>
      <box
        border
        borderStyle="rounded"
        borderColor={accent}
        backgroundColor={palette.surface}
        flexDirection="column"
        paddingLeft={2}
        paddingRight={2}
        onMouseScroll={(event) => {
          if (!onStep || !event.scroll) return;
          onStep(event.scroll.direction === "up" ? -1 : 1);
        }}
      >
        <text fg={accent} attributes={palette.bold}>
          {stripEmoji(spec.title)}
        </text>
        {body.map((line, i) => (
          <text key={`${i}:${line}`} fg={palette.muted}>
            {stripEmoji(line)}
          </text>
        ))}
        {visible.map((option, i) => {
          const optionIndex = start + i;
          if (option.header) {
            return (
              <box
                key={`${optionIndex}:${option.label}`}
                height={1}
                flexDirection="row"
                backgroundColor={palette.surface}
              >
                <text fg={palette.secondary} attributes={palette.bold}>
                  {`  ${stripEmoji(option.label)}`}
                </text>
              </box>
            );
          }
          const selected = optionIndex === index;
          const emphasis = selected && palette.monochrome ? palette.inverse : 0;
          return (
            <box
              key={`${optionIndex}:${option.label}`}
              height={1}
              flexDirection="row"
              justifyContent="space-between"
              backgroundColor={selected && !palette.monochrome ? palette.primary : palette.surface}
              onMouseDown={() => onPick?.(optionIndex)}
            >
              <text fg={selected ? palette.onPrimary : palette.onSurface} attributes={emphasis}>
                {`${selected ? `${glyphs.prompt} ` : "  "}${stripEmoji(option.label)}`}
              </text>
              {option.detail ? (
                <text fg={selected ? palette.onPrimary : palette.muted} attributes={emphasis}>
                  {option.detail}
                </text>
              ) : null}
            </box>
          );
        })}
      </box>
      {preview ? (
        <box height={1}>
          <text fg={palette.muted}>{preview}</text>
        </box>
      ) : null}
    </box>
  );
}
