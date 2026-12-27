import { displayWidth } from "../../utils/text.js";
import type { MdAlign, MdBlock, MdSpan, MdTableCell } from "./markdown.js";

/**
 * Render a parsed GFM table into fixed-width styled lines. Pure (returns
 * MdSpan rows) so the layout — column widths, alignment, wrapping and border
 * drawing — is unit-testable without a renderer.
 */

type TableBlock = Extract<MdBlock, { kind: "table" }>;

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

interface StyledGrapheme {
  text: string;
  span: MdSpan;
}

function spansWidth(spans: readonly MdSpan[]): number {
  let width = 0;
  for (const span of spans) width += displayWidth(span.text);
  return width;
}

function sameStyle(a: MdSpan, b: MdSpan): boolean {
  return (
    a.color === b.color &&
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    Boolean(a.underline) === Boolean(b.underline) &&
    Boolean(a.strike) === Boolean(b.strike)
  );
}

function toGraphemes(cell: readonly MdSpan[]): StyledGrapheme[] {
  const out: StyledGrapheme[] = [];
  for (const span of cell) {
    for (const part of segmenter.segment(span.text)) {
      out.push({ text: part.segment, span });
    }
  }
  return out;
}

function mergeGraphemes(line: readonly StyledGrapheme[]): MdSpan[] {
  const out: MdSpan[] = [];
  for (const grapheme of line) {
    const last = out[out.length - 1];
    if (last && sameStyle(last, grapheme.span)) {
      last.text += grapheme.text;
      continue;
    }
    const span: MdSpan = { text: grapheme.text };
    if (grapheme.span.color !== undefined) span.color = grapheme.span.color;
    if (grapheme.span.bold) span.bold = true;
    if (grapheme.span.italic) span.italic = true;
    if (grapheme.span.underline) span.underline = true;
    if (grapheme.span.strike) span.strike = true;
    out.push(span);
  }
  return out;
}

function trimSpaces(line: readonly StyledGrapheme[], fromStart: boolean): StyledGrapheme[] {
  let start = 0;
  let end = line.length;
  if (fromStart) {
    while (start < end && line[start]?.text === " ") start++;
  } else {
    while (end > start && line[end - 1]?.text === " ") end--;
  }
  return line.slice(start, end);
}

function graphemeWidth(line: readonly StyledGrapheme[]): number {
  let width = 0;
  for (const grapheme of line) width += displayWidth(grapheme.text);
  return width;
}

/** Word-aware wrap preserving inline styles. Empty cells yield one empty line. */
function wrapCell(cell: readonly MdSpan[], width: number): MdSpan[][] {
  const maxWidth = Math.max(1, width);
  const graphemes = toGraphemes(cell);
  if (graphemes.length === 0) return [[]];
  const lines: StyledGrapheme[][] = [];
  let line: StyledGrapheme[] = [];
  let lineWidth = 0;

  for (const grapheme of graphemes) {
    if (grapheme.text === "\n") {
      lines.push(trimSpaces(line, false));
      line = [];
      lineWidth = 0;
      continue;
    }
    const w = displayWidth(grapheme.text);
    if (lineWidth + w > maxWidth && line.length > 0) {
      let breakAt = -1;
      for (let i = line.length - 1; i >= 0; i--) {
        if (line[i]?.text === " ") {
          breakAt = i;
          break;
        }
      }
      if (breakAt > 0) {
        const carry = trimSpaces(line.slice(breakAt + 1), true);
        lines.push(trimSpaces(line.slice(0, breakAt), false));
        line = carry;
        lineWidth = graphemeWidth(carry);
      } else {
        lines.push(trimSpaces(line, false));
        line = [];
        lineWidth = 0;
      }
    }
    if (grapheme.text === " " && line.length === 0) continue;
    line.push(grapheme);
    lineWidth += w;
  }
  if (line.length > 0 || lines.length === 0) lines.push(trimSpaces(line, false));
  return lines.map(mergeGraphemes);
}

function padLine(spans: readonly MdSpan[], width: number, align: MdAlign): MdSpan[] {
  const gap = Math.max(0, width - spansWidth(spans));
  const left = align === "right" ? gap : align === "center" ? Math.floor(gap / 2) : 0;
  const right = gap - left;
  const out: MdSpan[] = [];
  if (left > 0) out.push({ text: " ".repeat(left) });
  out.push(...spans);
  if (right > 0) out.push({ text: " ".repeat(right) });
  return out;
}

function headerStyle(spans: readonly MdSpan[]): MdSpan[] {
  return spans.map((span) => ({
    ...span,
    bold: true,
    ...(span.color === undefined ? { color: "primary" as const } : {}),
  }));
}

function buildRowLines(
  cells: readonly MdTableCell[],
  widths: readonly number[],
  align: readonly MdAlign[],
  header: boolean,
): MdSpan[][] {
  const wrapped = cells.map((cell, col) => {
    const lines = wrapCell(cell, widths[col] ?? 1);
    return header ? lines.map(headerStyle) : lines;
  });
  const height = Math.max(1, ...wrapped.map((lines) => lines.length));
  const out: MdSpan[][] = [];
  for (let rowLine = 0; rowLine < height; rowLine++) {
    const spans: MdSpan[] = [{ text: "│", color: "muted" }];
    for (let col = 0; col < widths.length; col++) {
      const width = widths[col] ?? 1;
      const cellLine = wrapped[col]?.[rowLine] ?? [];
      spans.push(
        { text: " " },
        ...padLine(cellLine, width, align[col] ?? null),
        { text: " " },
        { text: "│", color: "muted" },
      );
    }
    out.push(spans);
  }
  return out;
}

function borderLine(widths: readonly number[], left: string, mid: string, right: string): MdSpan[] {
  return [
    {
      text: `${left}${widths.map((width) => "─".repeat(width + 2)).join(mid)}${right}`,
      color: "muted",
    },
  ];
}

/** Lay out a table to fit `maxWidth` columns (shrinking and wrapping cells). */
export function layoutTable(block: TableBlock, maxWidth: number): MdSpan[][] {
  const columns = block.header.length;
  if (columns === 0) return [];
  const align: MdAlign[] = Array.from({ length: columns }, (_, col) => block.align[col] ?? null);
  const widths = Array.from({ length: columns }, (_, col) => {
    let width = spansWidth(block.header[col] ?? []);
    for (const row of block.rows) width = Math.max(width, spansWidth(row[col] ?? []));
    return Math.max(1, width);
  });

  // Each column costs width + 2 padding + 1 border; plus the closing border.
  const overhead = columns * 3 + 1;
  const maxContent = Math.max(columns, Math.floor(maxWidth) - overhead);
  let total = widths.reduce((sum, width) => sum + width, 0);
  while (total > maxContent) {
    let widest = -1;
    for (let col = 0; col < columns; col++) {
      const width = widths[col] ?? 1;
      if (width <= 1) continue;
      if (widest < 0 || width > (widths[widest] ?? 0)) widest = col;
    }
    if (widest < 0) break;
    widths[widest] = (widths[widest] ?? 1) - 1;
    total--;
  }

  const lines: MdSpan[][] = [borderLine(widths, "┌", "┬", "┐")];
  lines.push(...buildRowLines(block.header, widths, align, true));
  lines.push(borderLine(widths, "├", "┼", "┤"));
  for (const row of block.rows) lines.push(...buildRowLines(row, widths, align, false));
  lines.push(borderLine(widths, "└", "┴", "┘"));
  return lines;
}
