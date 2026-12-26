/** @jsxImportSource @opentui/react */
import { glyphs } from "../glyphs.js";
import { stripEmoji } from "../markdown.js";
import { palette } from "../theme.js";
import type { SelectorSpec } from "../types.js";

/**
 * Selector overlay, bottom-anchored above the status bar (sessions.png,
 * delete.png, model-*.png). Border and title take the spec's accent; the
 * highlighted row is filled with primary and prefixed with `❯`.
 * No vertical padding rows inside the border — the mockups go title, body,
 * options back to back.
 */
export function Modal({ spec, index }: { spec: SelectorSpec; index: number }) {
  const accent = spec.accent === "warn" ? palette.warning : palette.primary;
  const body = spec.body ?? [];

  return (
    <box flexShrink={0} paddingLeft={2} paddingRight={2} marginBottom={1}>
      <box
        border
        borderStyle="rounded"
        borderColor={accent}
        backgroundColor={palette.surface}
        flexDirection="column"
        paddingLeft={2}
        paddingRight={2}
      >
        <text fg={accent} attributes={palette.bold}>
          {stripEmoji(spec.title)}
        </text>
        {body.map((line, i) => (
          <text key={`${i}:${line}`} fg={palette.muted}>
            {stripEmoji(line)}
          </text>
        ))}
        {spec.options.map((option, i) => {
          const selected = i === index;
          const emphasis = selected && palette.monochrome ? palette.inverse : 0;
          return (
            <box
              key={`${i}:${option.label}`}
              height={1}
              flexDirection="row"
              justifyContent="space-between"
              backgroundColor={selected && !palette.monochrome ? palette.primary : palette.surface}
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
    </box>
  );
}
