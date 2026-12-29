import type { SelectOption } from "./types.js";

/**
 * Options for the summarize-on-leave prompt shown only on `/exit` and when
 * switching sessions. Pure so the option labels and decision mapping are
 * unit-testable without a renderer.
 */

export const LEAVE_SUMMARY_OPTIONS: readonly SelectOption[] = [
  { label: "Yes" },
  { label: "No" },
  { label: "Never summarize this session" },
];

/** Esc / "No" index. */
export const LEAVE_SUMMARY_ESC_INDEX = 1;

export type LeaveSummaryDecision = "summarize" | "skip" | "never";

export function leaveSummaryDecision(index: number | null): LeaveSummaryDecision {
  if (index === 0) return "summarize";
  if (index === 2) return "never";
  return "skip";
}
