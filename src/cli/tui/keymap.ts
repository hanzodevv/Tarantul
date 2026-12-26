/**
 * Key legend and key timings. Every screen state has one hint row, taken from
 * here; overlays supply their own through `SelectorSpec.hint`.
 */

import stringWidth from "string-width";

export interface Hint {
  key: string;
  label: string;
}

/** Chat, idle. */
export const CHAT_HINTS: readonly Hint[] = [
  { key: "↑↓", label: "history" },
  { key: "tab", label: "autocomplete" },
  { key: "/", label: "commands" },
];

/** Chat while the agent is working. */
export const BUSY_HINTS: readonly Hint[] = [
  { key: "ctrl+c", label: "cancel" },
  { key: "/stop", label: "stop task" },
];

/** Second Ctrl+C within the window quits. */
export const QUIT_ARMED_HINTS: readonly Hint[] = [{ key: "ctrl+c", label: "quit" }];

/** Slash-command popup open. */
export const AUTOCOMPLETE_HINTS: readonly Hint[] = [
  { key: "↑↓", label: "select" },
  { key: "tab", label: "autocomplete" },
  { key: "esc", label: "close" },
];

/** Selector overlay without an explicit hint. */
export const MODAL_HINTS: readonly Hint[] = [
  { key: "↑↓", label: "select" },
  { key: "enter", label: "choose" },
  { key: "esc", label: "cancel" },
];

/** Parse a legacy `SelectorSpec.hint` such as "↑↓ select · enter choose · esc cancel". */
export function parseHint(spec: string | undefined): readonly Hint[] {
  if (!spec) return MODAL_HINTS;
  const hints: Hint[] = [];
  for (const part of spec.split("·")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const i = trimmed.indexOf(" ");
    if (i < 0) hints.push({ key: trimmed, label: "" });
    else hints.push({ key: trimmed.slice(0, i), label: trimmed.slice(i + 1) });
  }
  return hints.length > 0 ? hints : MODAL_HINTS;
}

/**
 * Keep only the hints that fit in `maxWidth` cells (2 cells between pairs);
 * the rest drop off the right edge.
 */
export function fitHints(hints: readonly Hint[], maxWidth: number): readonly Hint[] {
  const kept: Hint[] = [];
  let used = 0;
  for (const hint of hints) {
    const width = stringWidth(hint.key) + (hint.label ? 1 + stringWidth(hint.label) : 0);
    const next = kept.length === 0 ? width : used + 2 + width;
    if (next > maxWidth) break;
    used = next;
    kept.push(hint);
  }
  return kept;
}

/** A second Ctrl+C inside this window exits (DESIGN.md `double-ctrl-c-window`). */
export const DOUBLE_CTRL_C_MS = 1500;

/** Spinner frame duration (DESIGN.md `spinner-frame`). */
export const SPINNER_MS = 80;

/** Streaming text is flushed at most this often (DESIGN.md `stream-flush`). */
export const STREAM_FLUSH_MS = 33;

/** True when the user asked for a static spinner. */
export function isReducedMotion(env: NodeJS.ProcessEnv = process.env): boolean {
  return env["TARANTUL_REDUCED_MOTION"] === "1";
}
