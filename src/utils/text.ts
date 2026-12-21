import stringWidth from "string-width";

/**
 * Display-width and grapheme helpers.
 *
 * Terminal layout must agree with the library Ink uses to measure text
 * (`string-width`), otherwise a single wide glyph/emoji can desynchronise
 * Ink's line accounting and leave stale rows behind. Everything in the TUI
 * that needs a column count or a cursor step goes through this module.
 */

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Terminal display width in columns, ANSI escapes excluded. */
export function displayWidth(text: string): number {
  return stringWidth(text);
}

/** Truncate a plain string to at most `maxWidth` display columns. */
export function truncateToWidth(text: string, maxWidth: number, ellipsis = "…"): string {
  if (maxWidth <= 0) return "";
  if (displayWidth(text) <= maxWidth) return text;
  const ellipsisWidth = displayWidth(ellipsis);
  if (maxWidth <= ellipsisWidth) {
    // Fall back to the longest prefix of the ellipsis that fits.
    let out = "";
    let w = 0;
    for (const { segment } of segmenter.segment(ellipsis)) {
      const sw = displayWidth(segment);
      if (w + sw > maxWidth) break;
      out += segment;
      w += sw;
    }
    return out;
  }
  const limit = maxWidth - ellipsisWidth;
  let out = "";
  let w = 0;
  for (const { segment } of segmenter.segment(text)) {
    const sw = displayWidth(segment);
    if (w + sw > limit) break;
    out += segment;
    w += sw;
  }
  return out + ellipsis;
}

/**
 * UTF-16 index of the grapheme boundary immediately before `cursor`.
 * Never splits surrogate pairs or multi-codepoint clusters.
 */
export function prevGraphemeBoundary(text: string, cursor: number): number {
  const clamped = Math.max(0, Math.min(text.length, cursor));
  if (clamped === 0) return 0;
  let previous = 0;
  for (const { index, segment } of segmenter.segment(text)) {
    const end = index + segment.length;
    if (end >= clamped) return index;
    previous = end;
  }
  return previous;
}

/**
 * UTF-16 index of the grapheme boundary immediately after `cursor`.
 * Never splits surrogate pairs or multi-codepoint clusters.
 */
export function nextGraphemeBoundary(text: string, cursor: number): number {
  const clamped = Math.max(0, Math.min(text.length, cursor));
  if (clamped >= text.length) return text.length;
  for (const { index, segment } of segmenter.segment(text)) {
    const end = index + segment.length;
    if (end > clamped) return Math.max(clamped, end);
  }
  return text.length;
}

export interface InputWindow {
  /** Text before the cursor (may be prefixed with `…` when scrolled). */
  before: string;
  /** The single grapheme under the cursor, or a space at end-of-input. */
  at: string;
  /** Text after the cursor (may be suffixed with `…` when scrolled). */
  after: string;
  hiddenLeft: boolean;
  hiddenRight: boolean;
}

/**
 * Horizontal window into a single-line input so the cursor always stays
 * visible and the rendered line never exceeds `maxWidth` columns.
 */
export function inputWindow(value: string, cursor: number, maxWidth: number): InputWindow {
  const safeWidth = Math.max(1, maxWidth);
  const segments = Array.from(segmenter.segment(value), (s) => s.segment);
  const widths = segments.map((s) => displayWidth(s));

  // Locate the grapheme under the cursor (or the insertion point at the end).
  const clampedCursor = Math.max(0, Math.min(value.length, cursor));
  let cursorIdx = 0;
  let offset = 0;
  while (cursorIdx < segments.length) {
    const seg = segments[cursorIdx] ?? "";
    if (clampedCursor < offset + seg.length) break;
    offset += seg.length;
    cursorIdx++;
  }

  const totalWidth = widths.reduce((a, b) => a + b, 0);
  const cursorGlyph = segments[cursorIdx];
  const cursorWidth = cursorGlyph ? Math.max(1, widths[cursorIdx] ?? 1) : 1;
  if (totalWidth + (cursorGlyph ? 0 : 1) <= safeWidth) {
    return {
      before: segments.slice(0, cursorIdx).join(""),
      at: cursorGlyph ?? " ",
      after: segments.slice(cursorIdx + 1).join(""),
      hiddenLeft: false,
      hiddenRight: false,
    };
  }

  // Reserve one column on each side for the scroll indicators.
  const indicatorBudget = safeWidth > 4 ? 2 : 0;
  let budget = safeWidth - indicatorBudget - cursorWidth;
  let start = cursorIdx;
  let end = cursorIdx + (cursorGlyph ? 1 : 0);

  // Prefer keeping text before the cursor (terminal-style right scrolling).
  let i = cursorIdx - 1;
  while (i >= 0) {
    const w = widths[i] ?? 1;
    if (w > budget) break;
    budget -= w;
    start = i;
    i--;
  }
  let j = end;
  if (!cursorGlyph) {
    // Cursor sits after the last visible grapheme; keep end aligned to start.
    j = end;
  } else {
    j = cursorIdx + 1;
  }
  while (j < segments.length) {
    const w = widths[j] ?? 1;
    if (w > budget) break;
    budget -= w;
    end = j + 1;
    j++;
  }
  if (!cursorGlyph) end = cursorIdx;

  const hiddenLeft = start > 0;
  const hiddenRight = end < segments.length;
  const showIndicators = indicatorBudget > 0;
  return {
    before: (hiddenLeft && showIndicators ? "…" : "") + segments.slice(start, cursorIdx).join(""),
    at: cursorGlyph ?? " ",
    after: segments.slice(cursorIdx + 1, end).join("") + (hiddenRight && showIndicators ? "…" : ""),
    hiddenLeft,
    hiddenRight,
  };
}
