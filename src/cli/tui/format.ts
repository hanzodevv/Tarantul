import type { StatusInfo, UsageInfo } from "./actions.js";
import { COMMANDS } from "./commands.js";

/** Column where `/help` descriptions start (measured from help.png). */
const HELP_NAME_WIDTH = 11;

/** Column where `/usage` values start (measured from status-usage.png). */
const USAGE_VALUE_COLUMN = 21;

/** `/help` output, one string per line. */
export function helpLines(): string[] {
  return [
    "tarantul commands:",
    ...COMMANDS.map((c) => `${c.slash.padEnd(HELP_NAME_WIDTH)}${c.description}`),
  ];
}

/** Model id without its provider prefix, the way the UI shows it. */
export function shortModel(model: string): string {
  const i = model.indexOf("/");
  return i >= 0 ? model.slice(i + 1) : model;
}

/** Model label: display name (or id) plus reasoning effort when set: `claude-sonnet [medium]`. */
export function modelLabel(
  model: string,
  reasoningEffort: string | null = null,
  displayName: string | null = null,
): string {
  const preferred = displayName?.trim();
  const name = preferred && preferred.length > 0 ? preferred : shortModel(model);
  return reasoningEffort ? `${name} [${reasoningEffort}]` : name;
}

/** `12s`, `4m 12s`, `1h 03m`. */
export function formatUptime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

function groupDigits(n: number): string {
  return n.toLocaleString("en-US");
}

/** `/status` output, one string per line. */
export function statusLines(info: StatusInfo): string[] {
  return [
    `tarantul v${info.version}`,
    `Model: ${modelLabel(info.model, info.reasoningEffort ?? null, info.displayName ?? null)}`,
    `Uptime: ${formatUptime(info.uptimeMs)}`,
    `Context window: ${info.contextWindow}`,
    `Session messages: ${info.sessionMessages}`,
  ];
}

/** `/usage` output, one string per line. */
export function usageLines(info: UsageInfo): string[] {
  const calls = `${info.calls} call${info.calls === 1 ? "" : "s"}`;
  return [
    `Session usage (${calls}, last model: ${shortModel(info.lastModel)}):`,
    `${"  Prompt tokens:".padEnd(USAGE_VALUE_COLUMN)}${groupDigits(info.promptTokens)}`,
    `${"  Completion tokens:".padEnd(USAGE_VALUE_COLUMN)}${groupDigits(info.completionTokens)}`,
    `${"  Total tokens:".padEnd(USAGE_VALUE_COLUMN)}${groupDigits(info.totalTokens)}`,
  ];
}
