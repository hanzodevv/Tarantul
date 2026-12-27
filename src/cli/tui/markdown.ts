/**
 * Markdown → renderer-neutral blocks. The TUI turns blocks into OpenTUI
 * elements; the parser itself only produces spans with semantic colours, so it
 * stays testable without a renderer.
 *
 * Supports headings, blockquotes, ordered/unordered lists, rules, fenced code
 * blocks (with a language label) and GFM pipe tables. A fence that is still
 * streaming stays open, so code lines accumulate correctly.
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

export type MdAlign = "left" | "center" | "right" | null;
export type MdTableCell = readonly MdSpan[];

export type MdBlock =
  | { kind: "text"; spans: MdSpan[] }
  | { kind: "code"; lang: string; lines: readonly string[] }
  | {
      kind: "table";
      header: readonly MdTableCell[];
      rows: readonly (readonly MdTableCell[])[];
      align: readonly MdAlign[];
    };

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
  const lines = text.split("\n");
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const fence = FENCE_RE.exec(line);
    if (fence) {
      if (fenceLang === null) {
        fenceLang = fence[1] ?? "";
      } else {
        blocks.push({ kind: "code", lang: fenceLang, lines: codeLines });
        fenceLang = null;
        codeLines = [];
      }
      i++;
      continue;
    }
    if (fenceLang !== null) {
      codeLines.push(line);
      i++;
      continue;
    }
    if (line.includes("|")) {
      const table = parseTableBlock(lines, i);
      if (table) {
        blocks.push(table.block);
        i = table.next;
        continue;
      }
    }
    blocks.push({ kind: "text", spans: blockLine(line) });
    i++;
  }

  // An unterminated fence (still streaming) still renders what it has.
  if (fenceLang !== null) blocks.push({ kind: "code", lang: fenceLang, lines: codeLines });
  return blocks;
}

/** Split one GFM table row into trimmed cells, respecting `\|` and code spans. */
export function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  let inCode = false;
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i] ?? "";
    if (ch === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i += 2;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      current += ch;
      i++;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableSeparator(line: string): MdAlign[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return null;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return null;
  const align: MdAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    align.push(left && right ? "center" : right ? "right" : left ? "left" : null);
  }
  return align;
}

function parseTableBlock(
  lines: readonly string[],
  start: number,
): { block: Extract<MdBlock, { kind: "table" }>; next: number } | null {
  const headerLine = lines[start] ?? "";
  if (!headerLine.includes("|")) return null;
  const separatorLine = lines[start + 1];
  if (separatorLine === undefined) return null;
  const alignRaw = parseTableSeparator(separatorLine);
  if (!alignRaw) return null;

  const headerCells = splitTableRow(headerLine);
  if (headerCells.length === 0) return null;
  const columns = headerCells.length;
  const align: MdAlign[] = Array.from({ length: columns }, (_, col) => alignRaw[col] ?? null);
  const toCell = (raw: string): MdTableCell => inlineSpans(raw.trim());
  const header = headerCells.map(toCell);
  const rows: MdTableCell[][] = [];

  let next = start + 2;
  while (next < lines.length) {
    const rowLine = lines[next] ?? "";
    if (rowLine.trim() === "" || !rowLine.includes("|")) break;
    if (FENCE_RE.test(rowLine)) break;
    const rawCells = splitTableRow(rowLine);
    rows.push(Array.from({ length: columns }, (_, col) => toCell(rawCells[col] ?? "")));
    next++;
  }

  return { block: { kind: "table", header, rows, align }, next };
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
