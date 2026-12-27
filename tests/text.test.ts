import { describe, expect, it } from "bun:test";
import {
  deleteBeforeCursor,
  initialUiSlice,
  insertChar,
  moveCursorLeft,
  moveCursorRight,
} from "../src/cli/tui/state.js";
import {
  displayWidth,
  inputWindow,
  nextGraphemeBoundary,
  prevGraphemeBoundary,
  truncateToWidth,
} from "../src/utils/text.js";

describe("displayWidth", () => {
  it("counts ASCII and ignores ANSI escapes", () => {
    expect(displayWidth("hello")).toBe(5);
    expect(displayWidth("\x1b[1mhello\x1b[0m")).toBe(5);
  });

  it("counts wide clusters (emoji, ZWJ, flags, CJK) as terminal columns", () => {
    expect(displayWidth("古")).toBe(2);
    expect(displayWidth("🕷️")).toBe(2);
    expect(displayWidth("👨‍👩‍👧‍👦")).toBe(2);
    expect(displayWidth("🇺🇸")).toBe(2);
  });
});

describe("truncateToWidth", () => {
  it("leaves text that fits untouched", () => {
    expect(truncateToWidth("hello", 5)).toBe("hello");
    expect(truncateToWidth("hello", 10)).toBe("hello");
  });

  it("cuts on grapheme boundaries and appends an ellipsis", () => {
    const out = truncateToWidth("abcdef", 4);
    expect(out).toBe("abc…");
    expect(displayWidth(out)).toBeLessThanOrEqual(4);
  });

  it("never splits surrogate pairs", () => {
    const out = truncateToWidth("a👍👍👍", 4);
    expect(displayWidth(out)).toBeLessThanOrEqual(4);
    expect(out).toBe("a👍…");
  });
});

describe("grapheme boundaries", () => {
  it("steps over surrogate pairs and ZWJ sequences", () => {
    const text = "a👨‍👩‍👧‍👦b";
    expect(prevGraphemeBoundary(text, text.length)).toBe(text.length - 1);
    expect(prevGraphemeBoundary(text, 1 + "👨‍👩‍👧‍👦".length)).toBe(1);
    expect(nextGraphemeBoundary(text, 0)).toBe(1);
    expect(nextGraphemeBoundary(text, 1)).toBe(1 + "👨‍👩‍👧‍👦".length);
  });
});

describe("input state uses graphemes", () => {
  it("deletes a full emoji cluster instead of one code unit", () => {
    const base = { ...initialUiSlice, input: "a👍", cursor: 3 };
    const after = deleteBeforeCursor(base);
    expect(after.input).toBe("a");
    expect(after.cursor).toBe(1);
  });

  it("moves the cursor over a full grapheme", () => {
    const base = { ...initialUiSlice, input: "a👍b", cursor: 1 };
    const right = moveCursorRight(base);
    expect(right.cursor).toBe(3);
    const left = moveCursorLeft(right);
    expect(left.cursor).toBe(1);
  });

  it("inserts multi-code-unit text at the cursor", () => {
    const base = { ...initialUiSlice, input: "ab", cursor: 1 };
    const after = insertChar(base, "👍");
    expect(after.input).toBe("a👍b");
    expect(after.cursor).toBe(3);
  });
});

describe("inputWindow", () => {
  it("returns the whole line when it fits", () => {
    const win = inputWindow("hello", 2, 10);
    expect(win.before).toBe("he");
    expect(win.at).toBe("l");
    expect(win.after).toBe("lo");
    expect(win.hiddenLeft).toBe(false);
    expect(win.hiddenRight).toBe(false);
  });

  it("keeps the cursor visible and fits within the width budget", () => {
    const value = "abcdefghijklmnopqrstuvwxyz";
    const win = inputWindow(value, value.length, 10);
    expect(win.at).toBe(" ");
    const shown = displayWidth(win.before) + 1 + displayWidth(win.after);
    expect(shown).toBeLessThanOrEqual(10);
    expect(win.before).toContain("z");
    expect(win.hiddenLeft).toBe(true);
  });

  it("handles a cursor in the middle and both-side scrolling", () => {
    const value = "abcdefghijklmnopqrstuvwxyz";
    const win = inputWindow(value, 12, 10);
    const shown = displayWidth(win.before) + displayWidth(win.at) + displayWidth(win.after);
    expect(shown).toBeLessThanOrEqual(10);
    expect(win.before).toContain("l");
    expect(win.at).toBe("m");
    expect(win.hiddenLeft).toBe(true);
    expect(win.hiddenRight).toBe(true);
  });

  it("keeps wide emoji intact", () => {
    const win = inputWindow("a👍b", 1, 20);
    expect(win.at).toBe("👍");
    expect(win.after).toBe("b");
  });
});
