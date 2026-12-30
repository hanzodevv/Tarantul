import { reasoningDetailsText } from "../../providers/base.js";
import { imagePlaceholder } from "../../utils/images.js";
import { videoPlaceholder } from "../../utils/video.js";
import type { ReplayEntry, ReplayTool } from "./types.js";

/**
 * Session transcript → TUI replay entries. Pure so the session-resume mapping
 * (reasoning, assistant text, tool calls + results) is unit-testable.
 */

const TOOL_DETAIL_MAX = 120;

function reasoningFromMessage(m: Record<string, unknown>): string | null {
  const rc = m["reasoning_content"];
  if (typeof rc === "string" && rc.trim().length > 0) return rc;
  const details = m["reasoning_details"];
  if (Array.isArray(details)) {
    const text = reasoningDetailsText(
      details.filter(
        (item): item is Record<string, unknown> =>
          typeof item === "object" && item !== null && !Array.isArray(item),
      ),
    );
    if (text) return text;
  }
  const blocks = m["thinking_blocks"];
  if (!Array.isArray(blocks)) return null;
  const parts: string[] = [];
  for (const block of blocks) {
    if (typeof block !== "object" || block === null) continue;
    const thinking = (block as Record<string, unknown>)["thinking"];
    if (typeof thinking === "string" && thinking.length > 0) parts.push(thinking);
  }
  return parts.length > 0 ? parts.join("\n\n") : null;
}

/** Convert a persisted tool-message `content` into display text. */
export function toolContentText(value: unknown): string {
  if (value === null || value === undefined) return "(empty)";
  if (typeof value === "string") return value.length > 0 ? value : "(empty)";
  if (Array.isArray(value)) {
    const parts: string[] = [];
    let readable = value.length > 0;
    for (const item of value) {
      if (typeof item === "string") {
        parts.push(item);
        continue;
      }
      if (typeof item === "object" && item !== null) {
        const block = item as Record<string, unknown>;
        if (block["type"] === "text" && typeof block["text"] === "string") {
          parts.push(block["text"]);
          continue;
        }
        if (
          block["type"] === "lazy_image" ||
          block["type"] === "image_url" ||
          block["type"] === "image" ||
          block["type"] === "lazy_video" ||
          block["type"] === "video_url" ||
          block["type"] === "video"
        ) {
          const meta = block["_meta"] as Record<string, unknown> | undefined;
          const path =
            typeof block["path"] === "string"
              ? block["path"]
              : typeof meta?.["path"] === "string"
                ? meta["path"]
                : undefined;
          const isVideo =
            block["type"] === "lazy_video" ||
            block["type"] === "video_url" ||
            block["type"] === "video";
          parts.push(isVideo ? videoPlaceholder(path) : imagePlaceholder(path));
          continue;
        }
      }
      readable = false;
      break;
    }
    if (readable) return parts.join("\n") || "(empty)";
  }
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function oneLineSummary(text: string): string {
  const compact = text.replace(/\s+/g, " ").trim() || "(empty)";
  return compact.length > TOOL_DETAIL_MAX ? `${compact.slice(0, TOOL_DETAIL_MAX)}...` : compact;
}

/**
 * Build replay entries from persisted session messages. An assistant message
 * with `tool_calls` gets its matching `role: "tool"` results attached as
 * `tools`, so resumed sessions render the same collapsible tool rows as live
 * turns. `limit` counts user/assistant entries (tool results travel with them).
 */
export function buildReplayEntries(
  messages: readonly Record<string, unknown>[],
  limit = 10,
): ReplayEntry[] {
  const toolResults = new Map<string, string>();
  for (const m of messages) {
    if (m["role"] !== "tool") continue;
    const id = m["tool_call_id"];
    if (typeof id !== "string") continue;
    toolResults.set(id, toolContentText(m["content"]));
  }

  const entries: ReplayEntry[] = [];
  for (const m of messages) {
    const role = m["role"];
    if (role === "user") {
      const text = typeof m["content"] === "string" ? m["content"] : "";
      if (text.trim() !== "") entries.push({ role: "user", text });
      continue;
    }
    if (role !== "assistant") continue;

    const content = typeof m["content"] === "string" ? m["content"] : "";
    const reasoning = reasoningFromMessage(m);
    const rawToolCalls = Array.isArray(m["tool_calls"]) ? m["tool_calls"] : [];
    const tools: ReplayTool[] = [];
    for (const raw of rawToolCalls) {
      if (typeof raw !== "object" || raw === null) continue;
      const tc = raw as Record<string, unknown>;
      const fn =
        typeof tc["function"] === "object" && tc["function"] !== null
          ? (tc["function"] as Record<string, unknown>)
          : {};
      const name =
        typeof fn["name"] === "string" && fn["name"].length > 0
          ? fn["name"]
          : typeof tc["name"] === "string"
            ? tc["name"]
            : "tool";
      const id = typeof tc["id"] === "string" ? tc["id"] : "";
      const output = toolResults.get(id) ?? "(no result)";
      tools.push({
        name,
        ok: !/^Error\b/.test(output.trimStart()),
        detail: oneLineSummary(output),
        output,
      });
    }

    if (content.trim() === "" && !reasoning && tools.length === 0) continue;
    const entry: ReplayEntry = { role: "assistant", text: content };
    if (reasoning) entry.reasoning = reasoning;
    if (tools.length > 0) entry.tools = tools;
    entries.push(entry);
  }
  return entries.slice(-limit);
}
