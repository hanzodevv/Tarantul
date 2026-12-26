/**
 * Markdown → renderer-neutral blocks. The TUI turns blocks into OpenTUI
 * elements; the parser itself only produces spans with semantic colours, so it
 * stays testable without a renderer.
 *
 * Supports headings, blockquotes, ordered/unordered lists, rules, fenced code
 * blocks (with a language label) and inline code / emphasis / links. A fence
 * that is still streaming stays open, so code lines accumulate correctly.
 */

export type MdColor =
  | "primary"
  | "secondary"
  | "onSurface"
  | "muted"
  | "success"
  | "warning"
  | "error";

export interface MdSpan {
  text: string;
  color?: MdColor;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
}

export type MdBlock =
  | { kind: "text"; spans: MdSpan[] }
  | { kind: "code"; lang: string; lines: readonly string[] };

const FENCE_RE = /^\s*(?:```|~~~)\s*(\S*)/;

/** Characters that would double the width of a cell (emoji, ZWJ, selectors). */
const EMOJI_RE = /\p{Extended_Pictographic}|\uFE0F|\u200D/gu;

/** Drop emoji and invisible joiners from text that ends up in a fixed layout. */
export function stripEmoji(text: string): string {
  return text.replace(EMOJI_RE, "").trim();
}

export function parseMarkdown(text: string): MdBlock[] {
  const blocks: MdBlock[] = [];
  let fenceLang: string | null = null;
  let codeLines: string[] = [];

  for (const line of text.split("\n")) {
    const fence = FENCE_RE.exec(line);
    if (fence) {
      if (fenceLang === null) {
        fenceLang = fence[1] ?? "";
      } else {
        blocks.push({ kind: "code", lang: fenceLang, lines: codeLines });
        fenceLang = null;
        codeLines = [];
      }
      continue;
    }
    if (fenceLang !== null) {
      codeLines.push(line);
      continue;
    }
    blocks.push({ kind: "text", spans: blockLine(line) });
  }

  // An unterminated fence (still streaming) still renders what it has.
  if (fenceLang !== null) blocks.push({ kind: "code", lang: fenceLang, lines: codeLines });
  return blocks;
}

/** One non-fenced line: heading, rule, quote, list item, or plain inline. */
function blockLine(line: string): MdSpan[] {
  const heading = /^(#{1,6})\s+(.*)$/.exec(line);
  if (heading) {
    const text = heading[2] ?? "";
    return inlineSpans(text).map((s) => ({ ...s, bold: true, color: "primary" }));
  }

  if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
    return [{ text: "─".repeat(24), color: "muted" }];
  }

  const quote = /^(\s*)>\s?(.*)$/.exec(line);
  if (quote) {
    const indent = quote[1] ?? "";
    const body = quote[2] ?? "";
    return [
      { text: `${indent}│ `, color: "muted" },
      ...inlineSpans(body).map((s) => ({ ...s, color: "muted" as const })),
    ];
  }

  const ordered = /^(\s*)(\d+)\.\s+(.*)$/.exec(line);
  if (ordered) {
    const indent = ordered[1] ?? "";
    const marker = ordered[2] ?? "";
    const body = ordered[3] ?? "";
    return [{ text: `${indent}${marker}. `, color: "secondary" }, ...inlineSpans(body)];
  }

  const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(line);
  if (bullet) {
    const indent = bullet[1] ?? "";
    const body = bullet[2] ?? "";
    return [{ text: `${indent}• `, color: "secondary" }, ...inlineSpans(body)];
  }

  return inlineSpans(line);
}

/** Inline emphasis scan. Unmatched markers stay literal. */
export function inlineSpans(src: string): MdSpan[] {
  const out: MdSpan[] = [];
  let buf = "";
  const flush = (): void => {
    if (buf) {
      out.push({ text: buf });
      buf = "";
    }
  };
  const emit = (text: string, style: Partial<MdSpan>): void => {
    if (text) out.push({ text, ...style });
  };
  const wrapped = (marker: string): { text: string; end: number } | null => {
    const start = i + marker.length;
    const end = src.indexOf(marker, start);
    if (end < 0) return null;
    return { text: src.slice(start, end), end };
  };

  let i = 0;
  while (i < src.length) {
    const ch = src[i] ?? "";

    if (ch === "`") {
      const m = wrapped("`");
      if (m) {
        flush();
        emit(m.text, { color: "success" });
        i = m.end + 1;
        continue;
      }
    }

    if ((ch === "*" || ch === "_") && src[i + 1] === ch) {
      const m = wrapped(ch + ch);
      if (m) {
        flush();
        emit(m.text, { bold: true });
        i = m.end + 2;
        continue;
      }
    }

    if (ch === "~" && src[i + 1] === "~") {
      const m = wrapped("~~");
      if (m) {
        flush();
        emit(m.text, { strike: true });
        i = m.end + 2;
        continue;
      }
    }

    if (ch === "*" || ch === "_") {
      const end = src.indexOf(ch, i + 1);
      const before = src[i - 1] ?? "";
      const after = end >= 0 ? (src[end + 1] ?? "") : "";
      // `_` only emphasises between non-word characters, so snake_case is safe.
      const wordSafe = ch === "*" || (!/\w/.test(before) && !/\w/.test(after));
      if (end > i + 1 && wordSafe) {
        flush();
        emit(src.slice(i + 1, end), { italic: true });
        i = end + 1;
        continue;
      }
    }

    if (ch === "[") {
      const link = /^\[([^\]]+)\]\(([^)]+)\)/.exec(src.slice(i));
      if (link) {
        flush();
        emit(link[1] ?? "", { color: "primary", underline: true });
        emit(` (${link[2] ?? ""})`, { color: "muted" });
        i += link[0].length;
        continue;
      }
    }

    buf += ch;
    i++;
  }
  flush();
  return out;
}
