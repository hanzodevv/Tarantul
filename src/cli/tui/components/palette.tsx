/** @jsxImportSource @opentui/react */
import { useTerminalDimensions } from "@opentui/react";
import { glyphs } from "../glyphs.js";
import type { PaletteItem } from "../palette.js";
import { palette } from "../theme.js";

export interface PaletteModalProps {
  items: readonly PaletteItem[];
  index: number;
  query: string;
  onQuery: (query: string) => void;
  onPick: (index: number) => void;
}

/**
 * Command palette (Ctrl+P): a search field over the actions, title on the
 * left, hotkey or slash on the right, the highlighted row filled with primary.
 */
export function PaletteModal({ items, index, query, onQuery, onPick }: PaletteModalProps) {
  const { height } = useTerminalDimensions();
  const total = items.length;
  const visibleCount = Math.min(total, Math.max(3, height - 14));
  let start = 0;
  if (total > visibleCount) {
    start = Math.max(0, Math.min(index - Math.floor(visibleCount / 2), total - visibleCount));
  }
  const visible = items.slice(start, start + visibleCount);

  return (
    <box flexShrink={0} paddingLeft={2} paddingRight={2} marginBottom={1}>
      <box
        border
        borderStyle="rounded"
        borderColor={palette.primary}
        backgroundColor={palette.surface}
        flexDirection="column"
        paddingLeft={2}
        paddingRight={2}
      >
        <box height={1} flexDirection="row">
          <text fg={palette.primary}>{`${glyphs.prompt} `}</text>
          <input
            focused
            value={query}
            placeholder="Type a command"
            placeholderColor={palette.muted}
            textColor={palette.onSurface}
            backgroundColor={palette.surface}
            focusedBackgroundColor={palette.surface}
            focusedTextColor={palette.onSurface}
            cursorColor={palette.primary}
            onInput={onQuery}
            style={{ flexGrow: 1 }}
          />
        </box>
        {visible.map((item, i) => {
          const itemIndex = start + i;
          const selected = itemIndex === index;
          const emphasis = selected ? (palette.monochrome ? palette.inverse : palette.bold) : 0;
          return (
            <box
              key={item.id}
              height={1}
              flexDirection="row"
              justifyContent="space-between"
              backgroundColor={selected && !palette.monochrome ? palette.primary : palette.surface}
              onMouseDown={() => onPick(itemIndex)}
            >
              <text fg={selected ? palette.onPrimary : palette.onSurface} attributes={emphasis}>
                {`${selected ? `${glyphs.prompt} ` : "  "}${item.title}`}
              </text>
              <text fg={selected ? palette.onPrimary : palette.muted} attributes={emphasis}>
                {item.shortcut}
              </text>
            </box>
          );
        })}
        {total === 0 ? <text fg={palette.muted}>{"  no matching commands"}</text> : null}
      </box>
    </box>
  );
}
