import { describe, expect, it } from "bun:test";
import { RGBA } from "@opentui/core";
import { TuiHook } from "../src/cli/tui/TuiHook.js";
import type { ModelChoice, ProviderChoice } from "../src/cli/tui/actions.js";
import { COMMANDS, filterCommands, findCommand } from "../src/cli/tui/commands.js";
import { buildPermissionDiff, diffLines } from "../src/cli/tui/diff.js";
import {
  formatUptime,
  helpLines,
  modelLabel,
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
import {
  LEAVE_SUMMARY_ESC_INDEX,
  LEAVE_SUMMARY_OPTIONS,
  leaveSummaryDecision,
} from "../src/cli/tui/leave-flow.js";
import { inlineSpans, parseMarkdown, splitTableRow, stripEmoji } from "../src/cli/tui/markdown.js";
import { buildModelPickerList } from "../src/cli/tui/model-picker.js";
import { PALETTE_ITEMS, filterPalette, fuzzyScore } from "../src/cli/tui/palette.js";
import { buildReplayEntries } from "../src/cli/tui/replay.js";
import {
  answerModal,
  answerPermission,
  askModal,
  createInitialState,
  createTuiStore,
  firstSelectableOption,
  stepSelectableOption,
  tuiReduce,
} from "../src/cli/tui/store.js";
import { layoutTable } from "../src/cli/tui/table.js";
import { createPalette, detectColorDepth, tokens } from "../src/cli/tui/theme.js";
import type { SelectorSpec, UiEvent } from "../src/cli/tui/types.js";
import { UiBridge } from "../src/cli/tui/types.js";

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
      "/effort",
      "/status",
      "/usage",
      "/settings",
      "/stop",
      "/exit",
      "/help",
    ]);
  });

  it("marks every command as TUI-answered", () => {
    // From M2 the TUI owns every prompt, including sessions/delete/model.
    expect(COMMANDS.every((c) => c.local)).toBe(true);
  });

  it("finds commands by slash or alias", () => {
    expect(findCommand("/settings")?.id).toBe("settings");
    expect(findCommand("/config")?.id).toBe("settings");
    expect(findCommand("/effort")?.id).toBe("effort");
    expect(findCommand("/exit")?.id).toBe("exit");
    expect(findCommand("/quit")?.id).toBe("exit");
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
    expect(filterCommands("/ef").map((c) => c.slash)).toEqual(["/effort"]);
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

  it("appends the reasoning effort in brackets when set", () => {
    expect(modelLabel("anthropic/claude-sonnet", "medium")).toBe("claude-sonnet [medium]");
    expect(modelLabel("anthropic/claude-sonnet", "high")).toBe("claude-sonnet [high]");
    expect(modelLabel("anthropic/claude-sonnet", null)).toBe("claude-sonnet");
    expect(modelLabel("anthropic/claude-sonnet")).toBe("claude-sonnet");
  });

  it("prefers a display name over the short model id", () => {
    expect(modelLabel("anthropic/claude-sonnet", "medium", "Claude Sonnet")).toBe(
      "Claude Sonnet [medium]",
    );
    expect(modelLabel("anthropic/claude-sonnet", null, "Claude Sonnet")).toBe("Claude Sonnet");
    expect(modelLabel("anthropic/claude-sonnet", "low", "   ")).toBe("claude-sonnet [low]");
    expect(modelLabel("anthropic/claude-sonnet", null, null)).toBe("claude-sonnet");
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
    expect(
      statusLines({
        version: "0.0.1",
        model: "anthropic/claude-sonnet",
        reasoningEffort: "high",
        uptimeMs: 252_000,
        contextWindow: "default",
        sessionMessages: 8,
      })[1],
    ).toBe("Model: claude-sonnet [high]");
    expect(
      statusLines({
        version: "0.0.1",
        model: "anthropic/claude-sonnet",
        reasoningEffort: "medium",
        displayName: "Claude Sonnet",
        uptimeMs: 252_000,
        contextWindow: "default",
        sessionMessages: 8,
      })[1],
    ).toBe("Model: Claude Sonnet [medium]");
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

  it("parses GFM tables with alignment, inline styles and padding", () => {
    const blocks = parseMarkdown("| Name | Score |\n| :--- | ---: |\n| **a** | 1 |\n| b |");
    expect(blocks).toEqual([
      {
        kind: "table",
        align: ["left", "right"],
        header: [[{ text: "Name" }], [{ text: "Score" }]],
        rows: [
          [[{ text: "a", bold: true }], [{ text: "1" }]],
          [[{ text: "b" }], []],
        ],
      },
    ]);

    const centered = parseMarkdown(
      "| A | B | C | D |\n| :-: | --- | ---: | --- |\n| 1 | 2 | 3 | 4 |",
    )[0];
    if (centered?.kind !== "table") throw new Error("expected table");
    expect(centered.align).toEqual(["center", null, "right", null]);

    // A pipe line without a separator row stays plain text.
    expect(parseMarkdown("| a | b |\nplain")).toEqual([
      { kind: "text", spans: [{ text: "| a | b |" }] },
      { kind: "text", spans: [{ text: "plain" }] },
    ]);
  });

  it("splits table rows respecting escaped pipes and code spans", () => {
    expect(splitTableRow("| a \\| b | `x | y` | c |")).toEqual(["a | b", "`x | y`", "c"]);
    expect(splitTableRow("a | b")).toEqual(["a", "b"]);
    expect(splitTableRow("| only |")).toEqual(["only"]);
  });

  it("lays out tables with borders, alignment and wrapping", () => {
    const block = parseMarkdown("| Name | Count |\n| :--- | ---: |\n| Apple | 5 |")[0];
    if (block?.kind !== "table") throw new Error("expected table");
    const text = layoutTable(block, 80).map((spans) => spans.map((s) => s.text).join(""));
    expect(text).toEqual([
      "┌───────┬───────┐",
      "│ Name  │ Count │",
      "├───────┼───────┤",
      "│ Apple │     5 │",
      "└───────┴───────┘",
    ]);

    const centered = parseMarkdown("| Name | Tag |\n| :-: | --- |\n| x | hi |")[0];
    if (centered?.kind !== "table") throw new Error("expected table");
    const centeredLines = layoutTable(centered, 80).map((spans) =>
      spans.map((s) => s.text).join(""),
    );
    expect(centeredLines[3]).toBe("│  x   │ hi  │");

    // Header spans are bold and primary; borders are muted.
    const styled = layoutTable(block, 80);
    const headerText = styled[1] ?? [];
    expect(headerText.find((s) => s.text.includes("Name"))).toEqual({
      text: "Name",
      bold: true,
      color: "primary",
    });
    expect((styled[0] ?? [])[0]?.color).toBe("muted");
  });

  it("wraps wide table cells to fit the terminal width", () => {
    const block = parseMarkdown(
      "| Tool | Description |\n| --- | --- |\n| read_file | Read a **file and images** from disk |",
    )[0];
    if (block?.kind !== "table") throw new Error("expected table");
    const lines = layoutTable(block, 30);
    const rendered = lines.map((spans) => spans.map((s) => s.text).join(""));
    for (const line of rendered) expect(line.length).toBeLessThanOrEqual(30);
    expect(rendered.join("\n")).toContain("Read a file");
    expect(rendered.join("\n")).toContain("images");
    const bold = lines.flat().find((span) => span.bold && span.text.includes("file"));
    expect(bold).toBeDefined();
  });
});

describe("model picker", () => {
  const providers: ProviderChoice[] = [
    { name: "anthropic", label: "Anthropic", modelCount: 2, current: false },
    { name: "deepseek", label: "DeepSeek", modelCount: 1, current: true },
  ];
  const models: Record<string, ModelChoice[]> = {
    anthropic: [
      { id: "claude-sonnet-4-5", displayName: "Claude Sonnet 4.5", current: false },
      { id: "claude-haiku-4-5", displayName: "Claude Haiku 4.5", current: false },
    ],
    deepseek: [{ id: "deepseek-v4-flash", displayName: "DeepSeek V4 Flash", current: true }],
  };

  it("groups every model directly under its provider header", () => {
    const list = buildModelPickerList(providers, (name) => models[name] ?? []);
    expect(list.options).toEqual([
      { label: "Anthropic", header: true },
      { label: "Claude Sonnet 4.5", detail: "claude-sonnet-4-5" },
      { label: "Claude Haiku 4.5", detail: "claude-haiku-4-5" },
      { label: "DeepSeek", header: true },
      { label: "DeepSeek V4 Flash  (current)", detail: "deepseek-v4-flash" },
    ]);
    expect(list.targets).toEqual([
      null,
      { provider: "anthropic", modelId: "claude-sonnet-4-5" },
      { provider: "anthropic", modelId: "claude-haiku-4-5" },
      null,
      { provider: "deepseek", modelId: "deepseek-v4-flash" },
    ]);
    expect(list.selectedIndex).toBe(4);
  });

  it("skips non-selectable provider headers during modal navigation", async () => {
    const list = buildModelPickerList(providers, (name) => models[name] ?? []);
    expect(firstSelectableOption(list.options, 0)).toBe(1);
    expect(firstSelectableOption(list.options, 3)).toBe(4);
    expect(stepSelectableOption(list.options, 1, 1)).toBe(2);
    expect(stepSelectableOption(list.options, 2, 1)).toBe(4);
    expect(stepSelectableOption(list.options, 4, 1)).toBe(4);
    expect(stepSelectableOption(list.options, 4, -1)).toBe(2);
    expect(stepSelectableOption(list.options, 1, -1)).toBe(1);

    const store = createTuiStore({ entries: [], history: [] });
    let picked: number | null | undefined;
    void askModal(store, {
      title: "Select model",
      options: list.options,
      selectedIndex: 3,
      escResolvesTo: null,
      accent: "info",
    }).then((index) => {
      picked = index;
    });
    expect(store.getState().modalIndex).toBe(4);
    store.dispatch({ type: "set-modal-index", index: 3 });
    expect(store.getState().modalIndex).toBe(4);
    answerModal(store, 3);
    expect(store.getState().modal).not.toBeNull();
    answerModal(store, 4);
    await Promise.resolve();
    expect(picked).toBe(4);
    store.dispose();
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

  it("appends user echoes and keeps command alerts as toasts", () => {
    let s = createInitialState({ entries: [], history: [] });
    s = tuiReduce(s, { type: "append-user", text: "hello" });
    s = tuiReduce(s, {
      type: "push-toast",
      text: "/help\n/status\n/usage",
      tone: "info",
    });
    expect(s.transcript.items).toHaveLength(1);
    expect(s.transcript.items[0]).toMatchObject({ kind: "user", text: "hello" });
    expect(s.toasts[0]).toMatchObject({ text: "/help\n/status\n/usage", tone: "info" });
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

  it("coalesces reasoning deltas and flushes thinking before assistant/tool", () => {
    const store = createTuiStore({ entries: [], history: [] });
    store.pushEvent({ t: "reasoning-delta", text: "thin" });
    store.pushEvent({ t: "reasoning-delta", text: "king" });
    expect(store.getState().live.reasoning).toBe("");
    store.pushEvent({ t: "assistant-delta", text: "answer" });
    store.pushEvent({ t: "tool-start", id: "t1", label: "exec(ls)", name: "exec" });
    const items = store.getState().transcript.items;
    expect(items.map((item) => item.kind)).toEqual(["thinking", "assistant"]);
    expect(items[0]).toMatchObject({ kind: "thinking", text: "thinking" });
    expect(items[1]).toMatchObject({ kind: "assistant", text: "answer" });
    expect(store.getState().live.reasoning).toBe("");
    expect(store.getState().live.assistant).toBe("");
    expect(store.getState().live.tools[0]).toMatchObject({ id: "t1", name: "exec" });
    store.dispose();
  });

  it("seeds replay entries with reasoning as collapsed thinking items", () => {
    const store = createTuiStore({
      entries: [{ role: "assistant", text: "answer", reasoning: "thought" }],
      history: [],
    });
    expect(store.getState().transcript.items.map((item) => item.kind)).toEqual([
      "thinking",
      "assistant",
    ]);
    store.dispose();
  });

  it("seeds replay entries with grouped tool rows", () => {
    const state = createInitialState({
      entries: [
        {
          role: "assistant",
          text: "",
          tools: [
            { name: "read_file", ok: true, detail: "a", output: "full a" },
            { name: "read_file", ok: false, detail: "b", output: "Error: b" },
          ],
        },
      ],
      history: [],
    });
    expect(state.transcript.items.map((item) => item.kind)).toEqual(["tool", "tool"]);
    const first = state.transcript.items[0]!;
    const second = state.transcript.items[1]!;
    const group = (first as { group?: string }).group;
    expect(group).toBeDefined();
    expect((second as { group?: string }).group).toBe(group);
    expect(first).toMatchObject({ name: "read_file", output: "full a", ok: true });
    expect(second).toMatchObject({ name: "read_file", output: "Error: b", ok: false });
  });

  it("alert events become toasts and never enter the transcript", () => {
    const store = createTuiStore({ entries: [], history: [] });
    store.pushEvent({ t: "alert", text: "No saved sessions yet.", tone: "info" });
    store.pushEvent({ t: "alert", text: "Model: anthropic/claude-sonnet", tone: "info" });
    const state = store.getState();
    expect(state.transcript.items).toHaveLength(0);
    expect(state.toasts.map((t) => t.text)).toEqual([
      "No saved sessions yet.",
      "Model: anthropic/claude-sonnet",
    ]);
    expect(state.toasts[0]).toMatchObject({ id: 1, tone: "info" });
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

describe("TuiHook reasoning", () => {
  it("streams reasoning deltas and does not duplicate the response fallback", async () => {
    const bridge = new UiBridge();
    const events: UiEvent[] = [];
    bridge.onEvent((event) => events.push(event));
    const hook = new TuiHook(bridge, "claude-sonnet");
    const ctx = { iteration: 0, messages: [] };
    await hook.beforeIteration(ctx);
    await hook.onReasoning(ctx, "think ");
    await hook.onReasoning(ctx, "more");
    await hook.onStream(ctx, "answer");
    await hook.onStreamEnd(
      {
        ...ctx,
        response: {
          content: "answer",
          toolCalls: [],
          finishReason: "stop",
          usage: {},
          reasoningContent: "think more",
        },
      },
      { resuming: false },
    );
    expect(events.filter((event) => event.t === "reasoning-delta")).toEqual([
      { t: "reasoning-delta", text: "think " },
      { t: "reasoning-delta", text: "more" },
    ]);
    expect(events[events.length - 1]).toEqual({ t: "assistant-end", model: "claude-sonnet" });
  });

  it("falls back to response reasoning (including Anthropic thinking blocks)", async () => {
    const bridge = new UiBridge();
    const events: UiEvent[] = [];
    bridge.onEvent((event) => events.push(event));
    const hook = new TuiHook(bridge, "claude-sonnet");
    const ctx = { iteration: 0, messages: [] };
    await hook.beforeIteration(ctx);
    await hook.onStreamEnd(
      {
        ...ctx,
        response: {
          content: "answer",
          toolCalls: [],
          finishReason: "stop",
          usage: {},
          thinkingBlocks: [
            { type: "thinking", thinking: "first" },
            { type: "thinking", thinking: "second" },
          ],
        },
      },
      { resuming: true },
    );
    expect(events.filter((event) => event.t === "reasoning-delta")).toEqual([
      { t: "reasoning-delta", text: "first\n\nsecond" },
    ]);
    // resuming=true does not close the assistant block yet.
    expect(events.some((event) => event.t === "assistant-end")).toBe(false);
  });
});

describe("TuiHook tools", () => {
  it("tags tool starts with the iteration group and forwards full output", async () => {
    const bridge = new UiBridge();
    const events: UiEvent[] = [];
    bridge.onEvent((event) => events.push(event));
    const hook = new TuiHook(bridge, "claude-sonnet");
    const ctx = { iteration: 2, messages: [] };
    const tc = { id: "c1", name: "read_file", arguments: { path: "notes.md" } };
    await hook.onToolStart(ctx, tc);
    await hook.onToolEnd(ctx, tc, {
      name: "read_file",
      status: "ok",
      detail: "short",
      output: "line 1\nline 2",
    });
    expect(events.find((event) => event.t === "tool-start")).toMatchObject({
      t: "tool-start",
      name: "read_file",
      group: "iter:2",
    });
    expect(events.find((event) => event.t === "tool-end")).toMatchObject({
      t: "tool-end",
      name: "read_file",
      ok: true,
      detail: "short",
      output: "line 1\nline 2",
    });
  });
});

describe("replay builder", () => {
  it("carries assistant text, reasoning and matched tool results", () => {
    const entries = buildReplayEntries([
      { role: "user", content: "look" },
      {
        role: "assistant",
        content: null,
        reasoning_content: "plan the reads",
        tool_calls: [
          { id: "c1", type: "function", function: { name: "read_file", arguments: "{}" } },
          { id: "c2", type: "function", function: { name: "read_file", arguments: "{}" } },
        ],
      },
      { role: "tool", tool_call_id: "c1", name: "read_file", content: "line 1\nline 2" },
      { role: "tool", tool_call_id: "c2", name: "read_file", content: "Error: denied" },
      { role: "assistant", content: "done" },
    ]);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toEqual({ role: "user", text: "look" });
    const turn = entries[1]!;
    expect(turn.role).toBe("assistant");
    expect(turn.text).toBe("");
    expect(turn.reasoning).toBe("plan the reads");
    expect(turn.tools).toEqual([
      { name: "read_file", ok: true, detail: "line 1 line 2", output: "line 1\nline 2" },
      { name: "read_file", ok: false, detail: "Error: denied", output: "Error: denied" },
    ]);
    expect(entries[2]).toEqual({ role: "assistant", text: "done" });
  });

  it("supports reasoning_details, thinking_blocks and array tool content, and limits entries", () => {
    const entries = buildReplayEntries(
      [
        {
          role: "assistant",
          content: "answer",
          reasoning_details: [{ type: "reasoning.text", text: "details thought" }],
          tool_calls: [{ id: "c1", type: "function", function: { name: "read_file" } }],
        },
        {
          role: "tool",
          tool_call_id: "c1",
          content: [{ type: "text", text: "array output" }],
        },
        {
          role: "assistant",
          content: "final",
          thinking_blocks: [{ type: "thinking", thinking: "block thought" }],
        },
      ],
      1,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({
      role: "assistant",
      text: "final",
      reasoning: "block thought",
    });
    const all = buildReplayEntries([
      {
        role: "assistant",
        content: "answer",
        reasoning_details: [{ type: "reasoning.text", text: "details thought" }],
        tool_calls: [{ id: "c1", type: "function", function: { name: "read_file" } }],
      },
      { role: "tool", tool_call_id: "c1", content: [{ type: "text", text: "array output" }] },
      {
        role: "assistant",
        content: "final",
        thinking_blocks: [{ type: "thinking", thinking: "block thought" }],
      },
    ]);
    expect(all[0]).toMatchObject({
      role: "assistant",
      text: "answer",
      reasoning: "details thought",
      tools: [{ name: "read_file", ok: true, detail: "array output", output: "array output" }],
    });
    expect(all[1]?.reasoning).toBe("block thought");
  });
});

describe("diff", () => {
  it("diffs lines with context around the change", () => {
    const lines = diffLines("a\nb\nc", "a\nB\nc");
    expect(lines.map((l) => `${l.kind}:${l.text}`)).toEqual(["ctx:a", "del:b", "add:B", "ctx:c"]);
  });

  it("treats an empty old text as all additions", () => {
    expect(diffLines("", "x\ny").map((l) => `${l.kind}:${l.text}`)).toEqual(["add:x", "add:y"]);
  });

  it("builds a write_file diff against the existing file", () => {
    const diff = buildPermissionDiff("write_file", { content: "a\nB\nc" }, () => "a\nb\nc", "/x");
    expect(diff?.lines.map((l) => `${l.kind}:${l.text}`)).toEqual([
      "ctx:a",
      "del:b",
      "add:B",
      "ctx:c",
    ]);
    expect(diff?.hidden).toBe(0);
    const fresh = buildPermissionDiff("write_file", { content: "new" }, () => null, "/x");
    expect(fresh?.lines).toEqual([{ kind: "add", text: "new" }]);
  });

  it("applies an edit_file change before diffing", () => {
    const diff = buildPermissionDiff(
      "edit_file",
      { old_text: "b", new_text: "B" },
      () => "a\nb\nc",
      "/x",
    );
    expect(diff?.lines.map((l) => `${l.kind}:${l.text}`)).toEqual([
      "ctx:a",
      "del:b",
      "add:B",
      "ctx:c",
    ]);
  });

  it("falls back to the snippet diff when the file cannot be read", () => {
    const diff = buildPermissionDiff(
      "edit_file",
      { old_text: "old", new_text: "new" },
      () => null,
      "/x",
    );
    expect(diff?.lines.map((l) => `${l.kind}:${l.text}`)).toEqual(["del:old", "add:new"]);
  });

  it("is null for tools without a file diff", () => {
    expect(buildPermissionDiff("exec", { command: "ls" }, () => null, "/x")).toBeNull();
    expect(buildPermissionDiff("write_file", undefined, () => null, "/x")).toBeNull();
  });
});

describe("palette", () => {
  it("fuzzy matches subsequences and rejects misses", () => {
    expect(fuzzyScore("ss", "Switch session")).not.toBeNull();
    expect(fuzzyScore("sw", "Switch session")).not.toBeNull();
    expect(fuzzyScore("zzz", "Switch session")).toBeNull();
    expect(fuzzyScore("", "x")).toBe(0);
  });

  it("keeps registry order for an empty query and ranks prefix matches first", () => {
    expect(filterPalette("").map((i) => i.id)).toEqual(PALETTE_ITEMS.map((i) => i.id));
    expect(filterPalette("sw")[0]?.id).toBe("sessions");
    expect(filterPalette("model")[0]?.id).toBe("model");
    expect(filterPalette("zzzz")).toEqual([]);
  });

  it("exposes the design's hotkeys", () => {
    expect(PALETTE_ITEMS.find((i) => i.id === "sessions")?.shortcut).toBe("ctrl+o");
    expect(PALETTE_ITEMS.find((i) => i.id === "new")?.shortcut).toBe("ctrl+n");
    expect(PALETTE_ITEMS.find((i) => i.id === "effort")?.shortcut).toBe("/effort");
    expect(PALETTE_ITEMS.find((i) => i.id === "exit")?.command).toBe("/exit");
  });
});

describe("leave summary prompt", () => {
  it("offers yes, no and never-summarize options", () => {
    expect(LEAVE_SUMMARY_OPTIONS.map((o) => o.label)).toEqual([
      "Yes",
      "No",
      "Never summarize this session",
    ]);
    expect(LEAVE_SUMMARY_OPTIONS.every((o) => !o.header)).toBe(true);
    expect(LEAVE_SUMMARY_ESC_INDEX).toBe(1);
    expect(leaveSummaryDecision(0)).toBe("summarize");
    expect(leaveSummaryDecision(1)).toBe("skip");
    expect(leaveSummaryDecision(2)).toBe("never");
    expect(leaveSummaryDecision(null)).toBe("skip");
  });
});

describe("store (M2)", () => {
  it("queues a second modal until the current one closes", () => {
    let s = createInitialState({ entries: [], history: [] });
    const resolved: number[] = [];
    s = tuiReduce(s, {
      type: "open-modal",
      spec: SELECTOR,
      resolve: (i) => {
        resolved.push(i ?? -1);
      },
    });
    s = tuiReduce(s, {
      type: "open-modal",
      spec: { ...SELECTOR, title: "Second" },
      resolve: (i) => {
        resolved.push(i ?? -1);
      },
    });
    expect(s.modal?.spec.title).toBe("Pick");
    expect(s.modalQueue).toHaveLength(1);
    s = tuiReduce(s, { type: "close-modal" });
    expect(s.modal?.spec.title).toBe("Second");
    expect(s.modalQueue).toHaveLength(0);
  });

  it("permission events open the inline prompt and resolve exactly once", () => {
    const store = createTuiStore({ entries: [], history: [] });
    let answer: string | undefined;
    store.pushEvent({
      t: "permission",
      prompt: {
        tool: "exec",
        action: "bun test",
        reason: "r",
        resolve: (decision) => {
          answer = decision;
        },
      },
    });
    const s = store.getState();
    expect(s.permission?.tool).toBe("exec");
    expect(s.permissionAt).toBeGreaterThan(0);
    answerPermission(store, "always");
    expect(answer).toBe("always");
    expect(store.getState().permission).toBeNull();
    store.dispose();
  });

  it("dispose answers a pending permission with no and a modal with null", async () => {
    const store = createTuiStore({ entries: [], history: [] });
    let decision: string | undefined;
    let picked: number | null | undefined;
    store.pushEvent({
      t: "permission",
      prompt: {
        tool: "exec",
        action: "x",
        reason: "r",
        resolve: (d) => {
          decision = d;
        },
      },
    });
    void askModal(store, SELECTOR).then((i) => {
      picked = i;
    });
    store.dispose();
    await Promise.resolve();
    expect(decision).toBe("no");
    expect(picked).toBeNull();
  });

  it("error notices also raise a toast; at most three are kept", () => {
    const store = createTuiStore({ entries: [], history: [] });
    store.pushEvent({ t: "notice", text: "boom", tone: "error" });
    const s1 = store.getState();
    expect(s1.toasts).toHaveLength(1);
    expect(s1.toasts[0]).toMatchObject({ text: "boom", tone: "error" });
    expect(s1.transcript.items[0]).toMatchObject({ kind: "notice", tone: "error" });
    for (let i = 0; i < 4; i++) store.dispatch({ type: "push-toast", text: `t${i}`, tone: "info" });
    expect(store.getState().toasts).toHaveLength(3);
    expect(store.getState().toasts[2]?.text).toBe("t3");
    store.dispatch({ type: "dismiss-toast", id: store.getState().toasts[0]?.id ?? -1 });
    expect(store.getState().toasts).toHaveLength(2);
    store.dispose();
  });

  it("queue: enqueue, shift and drop-last", () => {
    let s = createInitialState({ entries: [], history: [] });
    s = tuiReduce(s, { type: "enqueue", text: "one" });
    s = tuiReduce(s, { type: "enqueue", text: "two" });
    expect(s.queue).toEqual(["one", "two"]);
    s = tuiReduce(s, { type: "drop-queued" });
    expect(s.queue).toEqual(["one"]);
    s = tuiReduce(s, { type: "shift-queue" });
    expect(s.queue).toEqual([]);
    expect(tuiReduce(s, { type: "shift-queue" })).toBe(s);
  });

  it("palette state opens, filters and closes", () => {
    let s = createInitialState({ entries: [], history: [] });
    s = tuiReduce(s, { type: "palette-open" });
    expect(s.palette).toEqual({ open: true, query: "", index: 0 });
    s = tuiReduce(s, { type: "palette-index", index: 3 });
    s = tuiReduce(s, { type: "palette-query", query: "sw" });
    expect(s.palette).toEqual({ open: true, query: "sw", index: 0 });
    expect(tuiReduce(s, { type: "palette-close" }).palette.open).toBe(false);
  });
});
