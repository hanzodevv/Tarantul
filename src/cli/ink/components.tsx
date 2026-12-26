import { Box, Text, useWindowSize } from "ink";
import { memo, useEffect, useMemo, useState } from "react";
import type React from "react";
import { inputWindow, truncateToWidth } from "../../utils/text.js";
import { markdownToAnsi } from "../render.js";
import type { SlashCommand } from "./commands.js";
import { LOGO_COLORS, LOGO_LINES } from "./logo.js";
import { layout, tiffany, tokens } from "./theme.js";
import type { RunningTool, SelectorSpec, TranscriptItem } from "./types.js";

/**
 * OpenCode-style spatial layout powered by Tiffany theme tokens.
 * High negative space, crisp hierarchy, gradient logo, native-app feel.
 *
 * All components are wrapped in `React.memo` so an input keystroke or a single
 * streaming delta does not re-evaluate the whole transcript.
 */

// ---------------------------------------------------------------------------
// Banner — gradient ASCII art logo shown once on startup
// ---------------------------------------------------------------------------

export const Banner = memo(function Banner({
  version,
  model,
}: {
  version: string;
  model: string;
}): React.ReactElement {
  return (
    <Box
      flexDirection="column"
      alignItems="center"
      paddingY={3}
      width="100%"
      overflow="hidden"
      flexShrink={0}
    >
      {LOGO_LINES.map((line, i) => (
        <Text key={`logo-${i}`} color={LOGO_COLORS[i] ?? tiffany.primary} wrap="truncate-end">
          {line}
        </Text>
      ))}
      <Box marginTop={2} gap={1} maxWidth="100%">
        <Text bold color={tiffany.secondary}>
          {`v${version}`}
        </Text>
        <Text color={tiffany.comment}>{"·"}</Text>
        <Text color={tiffany.comment} wrap="truncate-end">
          {model}
        </Text>
      </Box>
    </Box>
  );
});

// ---------------------------------------------------------------------------
// Transcript items
// ---------------------------------------------------------------------------

/** A completed tool line with simple ASCII status markers. */
const ToolLineInner = ({
  label,
  ok,
  detail,
}: {
  label: string;
  ok: boolean;
  detail: string;
}): React.ReactElement => {
  const summary = (detail.split("\n")[0] ?? "").trim();
  const capped = truncateToWidth(summary, 100);
  return (
    <Box flexDirection="column" width="100%" paddingX={2} marginBottom={1}>
      <Text wrap="truncate-end">
        <Text color={ok ? tiffany.green : tiffany.red}>{ok ? "[✓] " : "[×] "}</Text>
        <Text bold color={tiffany.fg}>
          {label}
        </Text>
      </Text>
      {capped ? <Text color={tiffany.comment} wrap="truncate-end">{`  └─ ${capped}`}</Text> : null}
    </Box>
  );
};

export const ToolLine = memo(
  ToolLineInner,
  (prev, next) => prev.label === next.label && prev.ok === next.ok && prev.detail === next.detail,
);

/** Render one finalized transcript item. */
const ItemInner = ({
  item,
  renderedText,
}: {
  item: TranscriptItem;
  /**
   * When the caller (MemoizedItem) already cached the markdown-to-ANSI render,
   * it passes the rendered string here to skip a redundant pass. When
   * undefined, Item falls back to rendering `item.text` inline.
   */
  renderedText?: string;
}): React.ReactElement | null => {
  const { columns } = useWindowSize();
  switch (item.kind) {
    case "user":
      return (
        <Box flexDirection="column" width="100%" paddingX={2} marginTop={1} marginBottom={1}>
          <Box width="100%" marginBottom={1}>
            <Text color={tiffany.selection}>{"─".repeat(Math.max(1, columns - 5))}</Text>
          </Box>
          <Box gap={1}>
            <Text color={tiffany.primary} bold>
              {"⬩➤ "}
            </Text>
            <Box flexGrow={1} flexShrink={1} minWidth={0}>
              <Text color={tiffany.fg}>{item.text}</Text>
            </Box>
          </Box>
        </Box>
      );
    case "assistant": {
      // Prefer the cached render; only fall back to a fresh markdown pass when
      // the caller didn't supply one (e.g. the memo wrapper is bypassed).
      const rendered = renderedText ?? markdownToAnsi(item.text);
      return (
        <Box flexDirection="column" width="100%" paddingX={2} marginBottom={1}>
          <Box gap={1} marginBottom={1} overflow="hidden">
            <Text color={tiffany.secondary} bold>
              {"✦ Assistant"}
            </Text>
            {item.model ? (
              <Text color={tiffany.comment} wrap="truncate-end">
                {`(${item.model} · ${item.time})`}
              </Text>
            ) : null}
          </Box>
          <Text color={tiffany.fg}>{rendered}</Text>
        </Box>
      );
    }
    case "tool":
      return <ToolLine label={item.label} ok={item.ok} detail={item.detail} />;
    case "notice":
      return (
        <Box width="100%" paddingX={2} marginBottom={1}>
          <Text color={item.tone === "error" ? tiffany.red : tiffany.comment} wrap="truncate-end">
            {`! ${item.text}`}
          </Text>
        </Box>
      );
    case "output":
      // Command output blocks are an OpenTUI-only item kind; the Ink UI never
      // receives them (its commands answer through bridge notices instead).
      return null;
  }
};

export const Item = memo(
  ItemInner,
  (prev, next) => prev.item === next.item && prev.renderedText === next.renderedText,
);

// ---------------------------------------------------------------------------
// Live region — streaming assistant text + running tools + spinner
// ---------------------------------------------------------------------------

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/**
 * Tail-clamp streamed assistant text to the last N lines with a `…` prefix
 * when truncation occurred. The full text still lands in the transcript via
 * `assistant-end`; this clamp only protects the live preview from pushing the
 * bottom-pinned zones off-screen during long replies.
 *
 * Callers render each resulting line with `wrap="truncate-end"`, so a long
 * single line also stays on one row and the live region's height is bounded.
 */
export function tailClampAssistant(
  text: string,
  maxLines: number,
): {
  text: string;
  truncated: boolean;
} {
  if (!text) return { text, truncated: false };
  const lines = text.split("\n");
  if (lines.length <= maxLines) return { text, truncated: false };
  const kept = lines.slice(-maxLines).join("\n");
  return { text: `…\n${kept}`, truncated: true };
}

const SpinnerInner = ({ label }: { label: string }): React.ReactElement => {
  const [frame, setFrame] = useState(0);
  const [start] = useState(() => Date.now());
  const [secs, setSecs] = useState(0);

  useEffect(() => {
    const t = setInterval(() => {
      setFrame((f) => (f + 1) % SPINNER_FRAMES.length);
      const nextSecs = Math.floor((Date.now() - start) / 1000);
      setSecs((current) => (current === nextSecs ? current : nextSecs));
    }, 100);
    return () => clearInterval(t);
  }, [start]);

  return (
    <Box paddingX={2} justifyContent="space-between" width="100%" overflow="hidden">
      <Box gap={1} flexShrink={1} minWidth={0}>
        <Text color={tiffany.secondary} bold>
          {SPINNER_FRAMES[frame]}
        </Text>
        <Text color={tiffany.comment} wrap="truncate-end">
          {`${label} (${secs}s)`}
        </Text>
      </Box>
      <Box flexShrink={0}>
        <Text color={tiffany.comment}>ctrl+c to cancel</Text>
      </Box>
    </Box>
  );
};

// Spinner has its own tick — memoizing the export means only the Spinner
// subtree re-renders on tick; parent LiveRegion does not re-render.
export const Spinner = memo(SpinnerInner);

/** Max lines of streamed text shown in the live preview before clamping. */
const LIVE_ASSISTANT_MAX_LINES = 3;
/** Max in-flight tool rows shown at once (older ones are summarized by count). */
const LIVE_TOOL_MAX_ROWS = 2;

const LiveRegionInner = ({
  assistant,
  tools,
  busy,
  busyLabel,
}: {
  assistant: string;
  tools: RunningTool[];
  busy: boolean;
  busyLabel: string | null;
}): React.ReactElement | null => {
  const { text: visibleAssistant } = tailClampAssistant(assistant, LIVE_ASSISTANT_MAX_LINES);
  const rendered = useMemo(
    () => (visibleAssistant ? markdownToAnsi(visibleAssistant) : ""),
    [visibleAssistant],
  );
  if (!busy && !assistant && tools.length === 0) return null;
  const lines = rendered ? rendered.split("\n") : [];
  const hiddenTools = Math.max(0, tools.length - LIVE_TOOL_MAX_ROWS);
  const visibleTools = tools.slice(-LIVE_TOOL_MAX_ROWS);

  return (
    <Box flexDirection="column" width="100%" flexShrink={0} overflow="hidden">
      {hiddenTools > 0 ? (
        <Box paddingX={2}>
          <Text color={tiffany.comment} wrap="truncate-end">
            {`… ${hiddenTools} more running`}
          </Text>
        </Box>
      ) : null}
      {visibleTools.map((t) => (
        <Box key={t.id} paddingX={2} gap={1} overflow="hidden">
          <Text color={tiffany.secondary}>{"⚙"}</Text>
          <Text bold color={tiffany.fg} wrap="truncate-end">
            {t.label}
          </Text>
        </Box>
      ))}
      {lines.length > 0 ? (
        <Box flexDirection="column" width="100%" paddingX={2} overflow="hidden">
          <Box gap={1}>
            <Text color={tiffany.secondary} bold>
              {"✦ Assistant"}
            </Text>
          </Box>
          {lines.map((line, i) => (
            <Text key={`live-line-${i}`} color={tiffany.fg} wrap="truncate-end">
              {line}
            </Text>
          ))}
        </Box>
      ) : null}
      {busy ? (
        <Spinner
          label={
            busyLabel ?? (assistant ? "Writing…" : tools.length > 0 ? "Working…" : "Thinking…")
          }
        />
      ) : null}
    </Box>
  );
};

export const LiveRegion = memo(
  LiveRegionInner,
  (prev, next) =>
    prev.assistant === next.assistant &&
    prev.busy === next.busy &&
    prev.busyLabel === next.busyLabel &&
    prev.tools === next.tools,
);

// ---------------------------------------------------------------------------
// InputBar — OpenCode-style bordered input box with model badge
// ---------------------------------------------------------------------------

const InputBarInner = ({
  value,
  cursor,
  model,
  mode: _mode,
  disabled,
}: {
  value: string;
  cursor: number;
  model: string;
  mode: string;
  disabled: boolean;
}): React.ReactElement => {
  const { columns } = useWindowSize();
  // Outer paddingX(2) + border(2) + inner paddingX(2) + "✦ " prompt.
  const maxInputWidth = Math.max(1, columns - 12);
  const win = inputWindow(value, cursor, maxInputWidth);

  const showPlaceholder = value.length === 0;
  const borderTokens = disabled ? tokens.borders.inputIdle : tokens.borders.inputActive;
  const modelBudget = Math.max(6, Math.floor(columns * 0.4));

  return (
    <Box flexDirection="column" width="100%" paddingX={2} marginTop={1} flexShrink={0}>
      {/* Single-line input card; content is pre-windowed so the box never grows */}
      <Box
        {...borderTokens}
        backgroundColor={layout.inputBox.bg}
        paddingX={2}
        paddingY={0}
        width="100%"
        overflow="hidden"
        height={3}
      >
        <Text color={disabled ? tiffany.comment : tiffany.primary} bold>
          {"✦ "}
        </Text>
        {showPlaceholder && !disabled ? (
          <Text color={layout.inputBox.placeholder} wrap="truncate-end">
            Message Tarantul or type / for commands...
          </Text>
        ) : (
          <>
            <Text color={tiffany.fg}>{win.before}</Text>
            <Text inverse>{win.at}</Text>
            <Text color={tiffany.fg}>{win.after}</Text>
          </>
        )}
      </Box>

      {/* Row below card: Hints (Left) + Model (Right) — single truncated line */}
      <Box justifyContent="space-between" width="100%" marginTop={1} paddingX={1} overflow="hidden">
        <Box flexShrink={1} minWidth={0} marginRight={1}>
          <Text color={tiffany.comment} wrap="truncate-end">
            <Text bold color={tiffany.secondary}>
              ↑↓
            </Text>{" "}
            history{"  "}
            <Text bold color={tiffany.secondary}>
              tab
            </Text>{" "}
            autocomplete{"  "}
            <Text bold color={tiffany.secondary}>
              /
            </Text>{" "}
            commands
          </Text>
        </Box>

        {/* Model info on the right */}
        <Box flexShrink={0} maxWidth={modelBudget} overflow="hidden">
          <Text
            color={tiffany.comment}
            wrap="truncate-end"
          >{`🤖 ${truncateToWidth(model, modelBudget - 3)}`}</Text>
        </Box>
      </Box>
    </Box>
  );
};

export const InputBar = memo(
  InputBarInner,
  (prev, next) =>
    prev.value === next.value &&
    prev.cursor === next.cursor &&
    prev.model === next.model &&
    prev.mode === next.mode &&
    prev.disabled === next.disabled,
);

// ---------------------------------------------------------------------------
// SelectPrompt — Arrow-key selector overlay (permissions, session picker)
// ---------------------------------------------------------------------------

const SelectPromptInner = ({
  spec,
  selectedIndex,
}: {
  spec: SelectorSpec;
  selectedIndex: number;
}): React.ReactElement => {
  const { rows: screenRows } = useWindowSize();
  const accent = spec.accent === "warn" ? tiffany.orange : tiffany.primary;
  const body = spec.body ?? [];

  // Border(2) + paddingY(2) + title(1) + body + options margin(2) + hint(1)
  // + live/input breathing room (2).
  const overhead = 2 + 2 + 1 + body.length + 2 + 1 + 2;
  const maxVisible = Math.max(1, Math.min(spec.options.length, Math.min(8, screenRows - overhead)));
  const windowed = spec.options.length > maxVisible;
  const start = windowed
    ? Math.max(
        0,
        Math.min(selectedIndex - Math.floor(maxVisible / 2), spec.options.length - maxVisible),
      )
    : 0;
  const visibleOptions = spec.options.slice(start, start + maxVisible);
  const baseHint = spec.hint ?? "↑↓ select · enter confirm · esc cancel";
  const hint = windowed ? `${baseHint} · ${selectedIndex + 1}/${spec.options.length}` : baseHint;

  return (
    <Box
      flexDirection="column"
      width="100%"
      paddingX={2}
      marginBottom={1}
      flexShrink={0}
      overflow="hidden"
    >
      <Box
        flexDirection="column"
        width="100%"
        borderStyle="round"
        borderColor={accent}
        paddingX={2}
        paddingY={1}
        overflow="hidden"
      >
        <Text color={accent} bold wrap="truncate-end">
          {spec.title}
        </Text>
        {body.map((line, i) => (
          <Text key={`body-${i}`} color={tiffany.comment} wrap="truncate-end">
            {line}
          </Text>
        ))}
        <Box flexDirection="column" marginTop={1} marginBottom={1} overflow="hidden">
          {visibleOptions.map((opt, offset) => {
            const i = start + offset;
            const selected = i === selectedIndex;
            return (
              <Box key={`${opt.label}-${i}`} gap={1} width="100%" overflow="hidden">
                <Text color={tiffany.green}>{selected ? "[x]" : "[ ]"}</Text>
                <Box flexShrink={1} minWidth={0}>
                  <Text
                    color={selected ? tiffany.fg : tiffany.comment}
                    bold={selected}
                    wrap="truncate-end"
                  >
                    {opt.label}
                  </Text>
                </Box>
                {opt.detail ? (
                  <Box flexShrink={1} minWidth={0}>
                    <Text color={tiffany.comment} wrap="truncate-end">
                      {opt.detail}
                    </Text>
                  </Box>
                ) : null}
              </Box>
            );
          })}
        </Box>
        <Text color={tiffany.comment} wrap="truncate-end">
          {hint}
        </Text>
      </Box>
    </Box>
  );
};

export const SelectPrompt = memo(
  SelectPromptInner,
  (prev, next) => prev.spec === next.spec && prev.selectedIndex === next.selectedIndex,
);

// ---------------------------------------------------------------------------
// SuggestionList — Slash-command autocomplete dropdown
// ---------------------------------------------------------------------------

const SUGGESTION_NAME_COL = 14;
const SUGGESTION_MAX_VISIBLE = 6;

const SuggestionListInner = ({
  items,
  selectedIndex,
}: {
  items: readonly SlashCommand[];
  selectedIndex: number;
}): React.ReactElement => {
  const { rows: screenRows } = useWindowSize();
  const maxVisible = Math.max(1, Math.min(SUGGESTION_MAX_VISIBLE, screenRows - 12));
  const start =
    items.length <= maxVisible
      ? 0
      : Math.max(
          0,
          Math.min(selectedIndex - Math.floor(maxVisible / 2), items.length - maxVisible),
        );
  const visible = items.slice(start, start + maxVisible);
  const windowed = items.length > visible.length;
  const hint = windowed
    ? `↑↓ select · tab complete · enter run · esc dismiss · ${selectedIndex + 1}/${items.length}`
    : "↑↓ select · tab complete · enter run · esc dismiss";

  return (
    <Box
      flexDirection="column"
      width="100%"
      paddingX={2}
      marginBottom={1}
      flexShrink={0}
      overflow="hidden"
    >
      {visible.map((c, offset) => {
        const i = start + offset;
        const selected = i === selectedIndex;
        return (
          <Box key={c.name} width="100%" gap={2} overflow="hidden">
            <Box width={SUGGESTION_NAME_COL} flexShrink={0} overflow="hidden">
              <Text color={selected ? tiffany.green : tiffany.comment} wrap="truncate-end">
                {selected ? `> ${c.name}` : `  ${c.name}`}
              </Text>
            </Box>
            <Box flexGrow={1} flexShrink={1} minWidth={0} justifyContent="flex-end">
              <Text color={tiffany.comment} wrap="truncate-end">
                {c.description}
              </Text>
            </Box>
          </Box>
        );
      })}
      <Box width="100%" marginTop={1} overflow="hidden">
        <Text color={tiffany.comment} wrap="truncate-end">
          {hint}
        </Text>
      </Box>
    </Box>
  );
};

export const SuggestionList = memo(
  SuggestionListInner,
  (prev, next) => prev.items === next.items && prev.selectedIndex === next.selectedIndex,
);
