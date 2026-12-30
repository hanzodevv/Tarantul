import { logger } from "./logger.js";

const MAX_REPEAT_EXTERNAL_LOOKUPS = 2;

export const EMPTY_FINAL_RESPONSE_MESSAGE =
  "I completed the tool steps but couldn't produce a final answer. " +
  "Please try again or narrow the task.";

export const FINALIZATION_RETRY_PROMPT =
  "You have already finished the tool work. Do not call any more tools. " +
  "Using only the conversation and tool results above, provide the final answer for the user now.";

export function emptyToolResultMessage(toolName: string): string {
  return `(${toolName} completed with no output)`;
}

export function ensureNonemptyToolResult(toolName: string, content: unknown): unknown {
  if (content === null || content === undefined) {
    return emptyToolResultMessage(toolName);
  }
  if (typeof content === "string" && !content.trim()) {
    return emptyToolResultMessage(toolName);
  }
  if (Array.isArray(content)) {
    if (content.length === 0) return emptyToolResultMessage(toolName);
    // Check if all text blocks are empty
    const texts = content
      .filter(
        (b): b is Record<string, unknown> =>
          typeof b === "object" && b !== null && (b as Record<string, unknown>)["type"] === "text",
      )
      .map((b) => String(b["text"] ?? ""));
    if (texts.length > 0 && texts.every((t) => !t.trim())) {
      return emptyToolResultMessage(toolName);
    }
  }
  return content;
}

/**
 * Clip text payloads inside a content-block array to a char budget, leaving
 * image blocks untouched. Returns the same array when nothing changed.
 */
export function clipContentText(blocks: unknown[], maxChars: number): unknown[] {
  if (maxChars <= 0) return blocks;
  let remaining = maxChars;
  let changed = false;
  const out: unknown[] = [];
  for (const item of blocks) {
    if (typeof item === "string") {
      if (item.length <= remaining) {
        out.push(item);
        remaining -= item.length;
      } else {
        out.push(item.slice(0, remaining) + "\n... (truncated)");
        remaining = 0;
        changed = true;
      }
      continue;
    }
    if (
      typeof item === "object" &&
      item !== null &&
      (item as Record<string, unknown>)["type"] === "text" &&
      typeof (item as Record<string, unknown>)["text"] === "string"
    ) {
      const block = item as Record<string, unknown>;
      const text = block["text"] as string;
      if (text.length <= remaining) {
        out.push(item);
        remaining -= text.length;
      } else {
        out.push({ ...block, text: text.slice(0, remaining) + "\n... (truncated)" });
        remaining = 0;
        changed = true;
      }
      continue;
    }
    out.push(item);
  }
  return changed ? out : blocks;
}

export function isBlankText(content: string | null | undefined): boolean {
  return content == null || !content.trim();
}

export function buildFinalizationRetryMessage(): Record<string, string> {
  return { role: "user", content: FINALIZATION_RETRY_PROMPT };
}

// ---------------------------------------------------------------------------
// Repeated external lookup throttle
// ---------------------------------------------------------------------------

function externalLookupSignature(toolName: string, args: Record<string, unknown>): string | null {
  if (toolName === "web_fetch") {
    const url = String(args["url"] ?? "").trim();
    if (url) return `web_fetch:${url.toLowerCase()}`;
  }
  if (toolName === "web_search") {
    const query = String(args["query"] ?? args["search_term"] ?? "").trim();
    if (query) return `web_search:${query.toLowerCase()}`;
  }
  return null;
}

export function repeatedExternalLookupError(
  toolName: string,
  args: Record<string, unknown>,
  seenCounts: Map<string, number>,
): string | null {
  const sig = externalLookupSignature(toolName, args);
  if (sig === null) return null;

  const count = (seenCounts.get(sig) ?? 0) + 1;
  seenCounts.set(sig, count);

  if (count <= MAX_REPEAT_EXTERNAL_LOOKUPS) return null;

  logger.warn({ sig, count }, "Blocking repeated external lookup");
  return (
    "Error: repeated external lookup blocked. " +
    "Use the results you already have to answer, or try a meaningfully different source."
  );
}

// ---------------------------------------------------------------------------
// Build assistant message helper
// ---------------------------------------------------------------------------

export function buildAssistantMessage(
  content: string | null,
  opts?: {
    toolCalls?: Record<string, unknown>[];
    reasoningContent?: string | null;
    reasoningDetails?: Record<string, unknown>[] | null;
    thinkingBlocks?: Record<string, unknown>[] | null;
    providerFields?: Record<string, unknown> | null;
  },
): Record<string, unknown> {
  const msg: Record<string, unknown> = {
    role: "assistant",
    content: content ?? null,
  };
  if (opts?.toolCalls?.length) msg["tool_calls"] = opts.toolCalls;
  if (opts?.reasoningContent) msg["reasoning_content"] = opts.reasoningContent;
  if (opts?.reasoningDetails?.length) msg["reasoning_details"] = opts.reasoningDetails;
  if (opts?.thinkingBlocks?.length) msg["thinking_blocks"] = opts.thinkingBlocks;
  if (opts?.providerFields) {
    for (const [key, value] of Object.entries(opts.providerFields)) {
      if (value !== undefined && value !== null) msg[key] = value;
    }
  }
  return msg;
}
