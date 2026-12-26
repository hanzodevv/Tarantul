import { describe, expect, it } from "bun:test";
import { RGBA } from "@opentui/core";
import { COMMANDS, filterCommands, findCommand } from "../src/cli/tui/commands.js";
import {
  formatUptime,
  helpLines,
  shortModel,
  statusLines,
  usageLines,
} from "../src/cli/tui/format.js";
import {
  AUTOCOMPLETE_HINTS,
  BUSY_HINTS,
  CHAT_HINTS,
  MODAL_HINTS,
  fitHints,
  parseHint,
} from "../src/cli/tui/keymap.js";
import { inlineSpans, parseMarkdown, stripEmoji } from "../src/cli/tui/markdown.js";
import { createInitialState, createTuiStore, tuiReduce } from "../src/cli/tui/store.js";
import { createPalette, detectColorDepth, tokens } from "../src/cli/tui/theme.js";
import type { SelectorSpec } from "../src/cli/tui/types.js";

const SELECTOR: SelectorSpec = {
  title: "Pick",
  options: [{ label: "A" }, { label: "B" }, { label: "C" }],
  escResolvesTo: null,
  accent: "info",
};

describe("theme", () => {
  it("detects colour depth from the environment", () => {
    expect(detectColorDepth({ NO_COLOR: "1", COLORTERM: "truecolor" })).toBe("none");
    expect(detectColorDepth({ NO_COLOR: "" })).toBe("16");
    expect(detectColorDepth({ FORCE_COLOR: "0" })).toBe("none");
    expect(detectColorDepth({ FORCE_COLOR: "2" })).toBe("256");
    expect(detectColorDepth({ FORCE_COLOR: "3" })).toBe("truecolor");
    expect(detectColorDepth({ COLORTERM: "truecolor" })).toBe("truecolor");
    expect(detectColorDepth({ TERM_PROGRAM: "iTerm.app", TERM: "xterm-256color" })).toBe(
      "truecolor",
    );
    expect(detectColorDepth({ TERM: "xterm-256color" })).toBe("256");
    expect(detectColorDepth({ TERM: "xterm" })).toBe("16");
    expect(detectColorDepth({ TERM: "dumb" })).toBe("none");
  });

  it("truecolor palette carries the values sampled from the design mockups", () => {
    const p = createPalette("truecolor");
    expect(p.monochrome).toBe(false);
    expect(p.background).toBe("#090B0D");
    expect(p.surface).toBe("#111719");
    expect(p.border).toBe("#244548");
    expect(p.primary).toBe("#6BDAE1");
    expect(p.secondary).toBe("#75D3CE");
    expect(p.onSurface).toBe("#E5F3F4");
    expect(p.muted).toBe("#779698");
    expect(p.warning).toBe("#E9A56C");
    expect(p.error).toBe("#EE7465");
    expect(p.success).toBe("#9CC876");
  });

  it("256-colour palette resolves tokens to indexed colours", () => {
    const p = createPalette("256");
    const primary = p.primary as RGBA;
    expect(primary).toBeInstanceOf(RGBA);
    expect(primary.intent).toBe("indexed");
    expect(primary.toInts()).toEqual([0, 215, 215, 255]); // xterm-256 index 44
    expect(tokens.primary.ansi256).toBe(44);
  });

  it("NO_COLOR yields default colours, attributes and glyphs carry the state", () => {
    const p = createPalette("none");
    expect(p.monochrome).toBe(true);
    expect((p.primary as RGBA).equals(RGBA.defaultForeground())).toBe(true);
    expect((p.background as RGBA).equals(RGBA.defaultBackground())).toBe(true);
    expect(p.bold).toBeGreaterThan(0);
    expect(p.inverse).toBeGreaterThan(0);
  });
});

describe("keymap", () => {
  it("parses legacy selector hints", () => {
    expect(parseHint("↑↓ select · enter confirm · esc deny")).toEqual([
      { key: "↑↓", label: "select" },
      { key: "enter", label: "confirm" },
      { key: "esc", label: "deny" },
    ]);
    expect(parseHint(undefined)).toEqual(MODAL_HINTS);
    expect(parseHint("")).toEqual(MODAL_HINTS);
  });

  it("drops hints that do not fit, from the right", () => {
    // "↑↓ history  tab autocomplete  / commands" — 10 + 2 + 16 + 2 + 12 = 42 cells
    const all = fitHints(CHAT_HINTS, 45);
    expect(all).toHaveLength(3);
    expect(fitHints(CHAT_HINTS, 30)).toHaveLength(2);
    expect(fitHints(CHAT_HINTS, 12)).toHaveLength(1);
    expect(fitHints(CHAT_HINTS, 3)).toHaveLength(0);
    expect(fitHints(BUSY_HINTS, 80)).toHaveLength(2);
    expect(fitHints(AUTOCOMPLETE_HINTS, 80)).toHaveLength(3);
  });
});

describe("commands", () => {
  it("is the single registry for help, autocomplete and submit", () => {
    for (const cmd of COMMANDS) {
      expect(cmd.slash.startsWith("/")).toBe(true);
      expect(cmd.description.length).toBeGreaterThan(0);
    }
    const slashes = COMMANDS.map((c) => c.slash);
    expect(new Set(slashes).size).toBe(slashes.length);
    // Order is the `/help` order from the design.
    expect(slashes[0]).toBe("/new");
    expect(slashes[slashes.length - 1]).toBe("/help");
    expect(slashes).toEqual([
      "/new",
      "/sessions",
      "/delete",
      "/model",
      "/status",
      "/usage",
      "/settings",
      "/stop",
      "/help",
    ]);
  });

  it("marks only TUI-answered commands as local", () => {
    const local = COMMANDS.filter((c) => c.local).map((c) => c.id);
    expect(local).toEqual(["status", "usage", "settings", "stop", "help"]);
  });

  it("finds commands by slash or alias", () => {
    expect(findCommand("/settings")?.id).toBe("settings");
    expect(findCommand("/config")?.id).toBe("settings");
    expect(findCommand("  /HELP ")?.id).toBe("help");
    expect(findCommand("hello")).toBeNull();
    expect(findCommand("/nope")).toBeNull();
  });

  it("autocompletes bare slash tokens only", () => {
    expect(filterCommands("").length).toBe(0);
    expect(filterCommands("hello").length).toBe(0);
    expect(filterCommands("/new arg").length).toBe(0);
    expect(filterCommands("/").length).toBe(COMMANDS.length);
    expect(filterCommands("/se").map((c) => c.slash)).toEqual(["/sessions", "/settings"]);
    expect(filterCommands("/HE").map((c) => c.slash)).toEqual(["/help"]);
    expect(filterCommands("/zzz").length).toBe(0);
  });
});

describe("format", () => {
  it("shortens a model id to the part after the provider", () => {
    expect(shortModel("anthropic/claude-sonnet")).toBe("claude-sonnet");
    expect(shortModel("claude-sonnet")).toBe("claude-sonnet");
    expect(shortModel("openrouter/acme/model")).toBe("acme/model");
  });

  it("formats uptime", () => {
    expect(formatUptime(0)).toBe("0s");
    expect(formatUptime(12_000)).toBe("12s");
    expect(formatUptime(252_000)).toBe("4m 12s");
    expect(formatUptime(3_780_000)).toBe("1h 03m");
  });

  it("builds the /help block with the design's column", () => {
    const lines = helpLines();
    expect(lines[0]).toBe("tarantul commands:");
    expect(lines[1]).toBe("/new       start a new chat");
    expect(lines[2]).toBe("/sessions  list & switch chats");
    // Every description starts at column 11.
    for (const line of lines.slice(1)) {
      expect(line.slice(11, 12)).not.toBe(" ");
      expect(line.slice(0, 11).startsWith("/")).toBe(true);
    }
  });

  it("builds the /status block", () => {
    expect(
      statusLines({
        version: "0.0.1",
        model: "anthropic/claude-sonnet",
        uptimeMs: 252_000,
        contextWindow: "default",
        sessionMessages: 8,
      }),
    ).toEqual([
      "tarantul v0.0.1",
      "Model: claude-sonnet",
      "Uptime: 4m 12s",
      "Context window: default",
      "Session messages: 8",
    ]);
  });

  it("builds the /usage block aligned like status-usage.png", () => {
    expect(
      usageLines({
        calls: 3,
        lastModel: "anthropic/claude-sonnet",
        promptTokens: 12_480,
        completionTokens: 1_206,
        totalTokens: 13_686,
      }),
    ).toEqual([
      "Session usage (3 calls, last model: claude-sonnet):",
      "  Prompt tokens:     12,480",
      "  Completion tokens: 1,206",
      "  Total tokens:      13,686",
    ]);
    expect(
      usageLines({
        calls: 1,
        lastModel: "m",
        promptTokens: 1,
        completionTokens: 2,
        totalTokens: 3,
      })[0],
    ).toBe("Session usage (1 call, last model: m):");
  });
});

describe("markdown", () => {
  it("parses headings, lists, quotes and rules", () => {
    expect(parseMarkdown("# Title")[0]).toEqual({
      kind: "text",
      spans: [{ text: "Title", bold: true, color: "primary" }],
    });
    const bullet = parseMarkdown("- item")[0];
    expect(bullet).toEqual({
      kind: "text",
      spans: [{ text: "• ", color: "secondary" }, { text: "item" }],
    });
    const ordered = parseMarkdown("1. first")[0];
    expect(ordered).toEqual({
      kind: "text",
      spans: [{ text: "1. ", color: "secondary" }, { text: "first" }],
    });
    const quote = parseMarkdown("> hi")[0];
    expect(quote).toEqual({
      kind: "text",
      spans: [
        { text: "│ ", color: "muted" },
        { text: "hi", color: "muted" },
      ],
    });
    const rule = parseMarkdown("---")[0];
    expect(rule?.kind).toBe("text");
  });

  it("collects fenced code with its language, including an open fence while streaming", () => {
    const blocks = parseMarkdown("before\n```ts\nconst a = 1;\n```\nafter");
    expect(blocks.map((b) => b.kind)).toEqual(["text", "code", "text"]);
    const code = blocks[1];
    if (code?.kind !== "code") throw new Error("expected code");
    expect(code.lang).toBe("ts");
    expect(code.lines).toEqual(["const a = 1;"]);

    const streaming = parseMarkdown("```sh\necho hi");
    expect(streaming).toEqual([{ kind: "code", lang: "sh", lines: ["echo hi"] }]);
  });

  it("scans inline emphasis, code and links", () => {
    expect(inlineSpans("a **b** *c* `d`")).toEqual([
      { text: "a " },
      { text: "b", bold: true },
      { text: " " },
      { text: "c", italic: true },
      { text: " " },
      { text: "d", color: "success" },
    ]);
    expect(inlineSpans("see [docs](https://x.y)")).toEqual([
      { text: "see " },
      { text: "docs", color: "primary", underline: true },
      { text: " (https://x.y)", color: "muted" },
    ]);
    expect(inlineSpans("~~old~~ new")).toEqual([{ text: "old", strike: true }, { text: " new" }]);
    // snake_case is not emphasis
    expect(inlineSpans("some_var_name")).toEqual([{ text: "some_var_name" }]);
  });

  it("strips emoji from fixed-layout text", () => {
    expect(stripEmoji("🔐 Shell command needs approval")).toBe("Shell command needs approval");
    expect(stripEmoji("plain title")).toBe("plain title");
  });
});

describe("store", () => {
  it("seeds replay entries as user/assistant items", () => {
    const state = createInitialState({
      entries: [
        { role: "user", text: "hi" },
        { role: "assistant", text: "hello" },
      ],
      history: ["a", "b"],
    });
    expect(state.transcript.items.map((i) => i.kind)).toEqual(["user", "assistant"]);
    expect(state.transcript.nextId).toBe(3);
    expect(state.history).toEqual(["a", "b"]);
    expect(state.histIndex).toBe(2);
    expect(state.modal).toBeNull();
    expect(state.follow).toBe(true);
  });

  it("appends user echoes and command output blocks", () => {
    let s = createInitialState({ entries: [], history: [] });
    s = tuiReduce(s, { type: "append-user", text: "/help" });
    s = tuiReduce(s, { type: "append-output", lines: ["a", "b"] });
    expect(s.transcript.items).toHaveLength(2);
    expect(s.transcript.items[0]).toMatchObject({ kind: "user", text: "/help" });
    expect(s.transcript.items[1]).toMatchObject({ kind: "output", lines: ["a", "b"] });
  });

  it("set-draft resets the autocomplete highlight and history position", () => {
    let s = createInitialState({ entries: [], history: ["one"] });
    s = tuiReduce(s, { type: "push-history", line: "two" });
    expect(s.histIndex).toBe(2);
    s = tuiReduce(s, { type: "set-hist-index", index: 0 });
    s = tuiReduce(s, { type: "set-ac-index", index: 2 });
    s = tuiReduce(s, { type: "set-draft", text: "/se" });
    expect(s.draft).toBe("/se");
    expect(s.acIndex).toBe(0);
    expect(s.histIndex).toBe(2);
    // Same text again is a no-op
    expect(tuiReduce(s, { type: "set-draft", text: "/se" })).toBe(s);
  });

  it("opens modals at selectedIndex and clamps navigation", () => {
    let s = createInitialState({ entries: [], history: [] });
    const resolve = (): void => {};
    s = tuiReduce(s, {
      type: "open-modal",
      spec: { ...SELECTOR, selectedIndex: 1 },
      resolve,
    });
    expect(s.modalIndex).toBe(1);
    s = tuiReduce(s, { type: "set-modal-index", index: 5 });
    expect(s.modalIndex).toBe(2);
    s = tuiReduce(s, { type: "set-modal-index", index: -4 });
    expect(s.modalIndex).toBe(0);
    s = tuiReduce(s, { type: "close-modal" });
    expect(s.modal).toBeNull();
  });

  it("an explicit selectedIndex of 1 (delete confirm) wins; default is 0", () => {
    const a = tuiReduce(createInitialState({ entries: [], history: [] }), {
      type: "open-modal",
      spec: SELECTOR,
      resolve: () => {},
    });
    expect(a.modalIndex).toBe(0);
    const b = tuiReduce(createInitialState({ entries: [], history: [] }), {
      type: "open-modal",
      spec: { ...SELECTOR, selectedIndex: 1 },
      resolve: () => {},
    });
    expect(b.modalIndex).toBe(1);
  });

  it("tracks busySince across busy events", () => {
    let s = createInitialState({ entries: [], history: [] });
    s = tuiReduce(s, { type: "event", e: { t: "busy", value: true } });
    expect(typeof s.busySince).toBe("number");
    const since = s.busySince;
    s = tuiReduce(s, { type: "event", e: { t: "busy", value: true, label: "Working…" } });
    expect(s.busySince).toBe(since);
    s = tuiReduce(s, { type: "event", e: { t: "busy", value: false } });
    expect(s.busySince).toBeNull();
  });

  it("flushes buffered deltas before any other event", () => {
    const store = createTuiStore({ entries: [], history: [] });
    store.pushEvent({ t: "assistant-delta", text: "hel" });
    store.pushEvent({ t: "assistant-delta", text: "lo" });
    // Deltas are coalesced, not applied immediately.
    expect(store.getState().live.assistant).toBe("");
    store.pushEvent({ t: "tool-start", id: "t1", label: "exec(bun test)", name: "exec" });
    const s = store.getState();
    expect(s.transcript.items[0]).toMatchObject({ kind: "assistant", text: "hello" });
    expect(s.live.tools[0]).toMatchObject({ id: "t1", name: "exec" });
    store.pushEvent({ t: "tool-end", id: "t1", ok: true, detail: "ok", name: "exec" });
    expect(store.getState().transcript.items[1]).toMatchObject({
      kind: "tool",
      name: "exec",
      ok: true,
    });
    store.dispose();
  });

  it("routes select events to a modal with a working resolver", () => {
    const store = createTuiStore({ entries: [], history: [] });
    let answer: number | null | undefined;
    store.pushEvent({
      t: "select",
      spec: SELECTOR,
      resolve: (i) => {
        answer = i;
      },
    });
    const pending = store.getState().modal;
    expect(pending?.spec.title).toBe("Pick");
    pending?.resolve(2);
    expect(answer).toBe(2);
    store.dispatch({ type: "close-modal" });
    expect(store.getState().modal).toBeNull();
    store.dispose();
  });

  it("clear empties the transcript and re-arms follow", () => {
    const store = createTuiStore({
      entries: [{ role: "user", text: "hi" }],
      history: [],
    });
    store.dispatch({ type: "set-follow", follow: false });
    store.pushEvent({ t: "clear" });
    expect(store.getState().transcript.items).toHaveLength(0);
    expect(store.getState().follow).toBe(true);
    store.dispose();
  });
});
