/** @jsxImportSource @opentui/react */
/**
 * Scripted TUI for visual checks — no provider, no network, no session store.
 *
 *   bun run src/cli/tui/fixture.tsx                     # start screen
 *   FIXTURE_MODE=chat bun run src/cli/tui/fixture.tsx   # pre-seeded transcript
 *
 * Keys work as in the real app; commands that main.ts still owns
 * (`/new`, `/sessions`, `/delete`, `/model`, plus a fake `/permission`) answer
 * with their own overlays, and any plain message plays a scripted turn: one ok
 * tool, streamed markdown, then a failing tool. Ctrl+C stops the turn.
 */
import type { TuiActions } from "./actions.js";
import { mountTui } from "./run.js";
import { type SelectorSpec, UiBridge } from "./types.js";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const REPLY = [
  "Нашёл три заметки по проекту и записал решение в **notes/Tarantul Engine.md**.",
  "",
  "- гибридный поиск по памяти",
  "- ссылки `[[Qwythos]]` между заметками",
  "",
  "```ts",
  "const engine = createEngine({ memory: true });",
  "```",
].join("\n");

let stopRequested = false;

function finishStop(bridge: UiBridge, pendingTool: { id: string; name: string } | null): void {
  // Mirror the runner's cancel path: partial text is finalized first, then the
  // "Stopped." notice (response-stop.png).
  if (pendingTool) {
    bridge.emitEvent({
      t: "tool-end",
      id: pendingTool.id,
      name: pendingTool.name,
      ok: false,
      detail: "cancelled",
    });
  }
  bridge.emitEvent({ t: "assistant-end", model: "claude-sonnet" });
  bridge.emitEvent({ t: "notice", text: "Stopped.", tone: "info" });
  bridge.emitEvent({ t: "busy", value: false });
}

async function playTurn(bridge: UiBridge): Promise<void> {
  let pendingTool: { id: string; name: string } | null = null;
  bridge.emitEvent({ t: "busy", value: true });
  await sleep(200);
  if (stopRequested) return finishStop(bridge, pendingTool);

  pendingTool = { id: "t0", name: "memory_search" };
  bridge.emitEvent({
    t: "tool-start",
    id: pendingTool.id,
    label: "memory_search(notes)",
    name: pendingTool.name,
  });
  bridge.emitEvent({ t: "busy", value: true, label: "Working…" });
  await sleep(600);
  if (stopRequested) return finishStop(bridge, pendingTool);
  bridge.emitEvent({
    t: "tool-end",
    id: pendingTool.id,
    name: pendingTool.name,
    ok: true,
    detail: "notes/Tarantul Engine.md",
  });
  pendingTool = null;

  for (const chunk of REPLY.match(/.{1,5}/gs) ?? []) {
    if (stopRequested) return finishStop(bridge, pendingTool);
    bridge.emitEvent({ t: "assistant-delta", text: chunk });
    await sleep(25);
  }
  if (stopRequested) return finishStop(bridge, pendingTool);
  bridge.emitEvent({ t: "assistant-end", model: "claude-sonnet" });

  pendingTool = { id: "t1", name: "web_fetch" };
  bridge.emitEvent({
    t: "tool-start",
    id: pendingTool.id,
    label: "web_fetch(url)",
    name: pendingTool.name,
  });
  await sleep(300);
  if (stopRequested) return finishStop(bridge, pendingTool);
  bridge.emitEvent({
    t: "tool-end",
    id: pendingTool.id,
    name: pendingTool.name,
    ok: false,
    detail: "request timed out",
  });
  bridge.emitEvent({ t: "busy", value: false });
}

function pick(bridge: UiBridge, spec: SelectorSpec): Promise<number | null> {
  return new Promise((resolve) => bridge.emitEvent({ t: "select", spec, resolve }));
}

const SESSIONS = [
  { label: "tarantul-engine design", detail: "2h ago" },
  { label: "verter TUI", detail: "yesterday" },
  { label: "новый чат", detail: "3d ago" },
];

const PROVIDERS = [
  { label: "Anthropic (current)", detail: "2 models" },
  { label: "OpenAI", detail: "3 models" },
  { label: "Ollama", detail: "1 model" },
];

async function main(): Promise<void> {
  const bridge = new UiBridge();
  const mode = process.env["FIXTURE_MODE"] ?? "start";
  let busy = false;

  const actions: TuiActions = {
    submit: async (line) => {
      const cmd = line.trim();
      if (cmd === "/new") {
        bridge.emitEvent({ t: "clear" });
        bridge.emitEvent({ t: "notice", text: "Already a fresh session.", tone: "info" });
        return;
      }
      if (cmd === "/sessions") {
        const idx = await pick(bridge, {
          title: "Switch session",
          options: SESSIONS,
          escResolvesTo: null,
          accent: "info",
          hint: "↑↓ select · enter choose · esc cancel",
        });
        const picked = SESSIONS[idx ?? -1];
        if (picked)
          bridge.emitEvent({ t: "notice", text: `Resumed: ${picked.label}`, tone: "info" });
        return;
      }
      if (cmd === "/delete") {
        const idx = await pick(bridge, {
          title: "Delete session",
          options: SESSIONS,
          escResolvesTo: null,
          accent: "warn",
          hint: "↑↓ select · enter choose · esc cancel",
        });
        const picked = SESSIONS[idx ?? -1];
        if (!picked) return;
        const confirm = await pick(bridge, {
          title: `Delete "${picked.label}"?`,
          body: ["This cannot be undone."],
          options: [{ label: "Yes, delete" }, { label: "No" }],
          escResolvesTo: 1,
          selectedIndex: 1,
          accent: "warn",
          hint: "↑↓ select · enter choose · esc cancel",
        });
        if (confirm === 0) {
          bridge.emitEvent({ t: "notice", text: `Deleted "${picked.label}".`, tone: "info" });
        }
        return;
      }
      if (cmd === "/model") {
        const provider = await pick(bridge, {
          title: "Select provider",
          options: PROVIDERS,
          escResolvesTo: null,
          accent: "info",
          hint: "↑↓ select · enter open · esc cancel",
        });
        if (provider === null) return;
        const name = PROVIDERS[provider]?.label.replace(" (current)", "") ?? "";
        const model = await pick(bridge, {
          title: `Select model — ${name}`,
          options: [
            { label: "claude-sonnet (current)" },
            { label: "claude-haiku" },
            ...(provider === 1 ? [{ label: "gpt-5" }] : []),
          ],
          escResolvesTo: null,
          accent: "info",
          hint: "↑↓ select · enter switch · esc cancel",
        });
        if (model !== null) {
          bridge.emitEvent({ t: "notice", text: "Model: anthropic/claude-haiku", tone: "info" });
        }
        return;
      }
      if (cmd === "/permission") {
        const idx = await pick(bridge, {
          title: "🔐 Shell command needs approval",
          body: ["exec: bun test"],
          options: [
            { label: "Yes" },
            { label: "Yes, and don't ask again this session" },
            { label: "No" },
          ],
          escResolvesTo: 2,
          accent: "warn",
          hint: "↑↓ select · enter confirm · esc deny",
        });
        bridge.emitEvent({
          t: "notice",
          text: idx === 0 || idx === 1 ? "Approved." : "Denied.",
          tone: "info",
        });
        return;
      }
      if (cmd.startsWith("/")) {
        bridge.emitEvent({ t: "notice", text: `Unknown command: ${cmd}`, tone: "info" });
        return;
      }
      stopRequested = false;
      busy = true;
      await playTurn(bridge);
      busy = false;
    },
    stop: () => {
      if (!busy) return false;
      // The scripted turn emits the finalize + notice itself.
      stopRequested = true;
      return true;
    },
    pushHistory: () => {},
    status: () => ({
      version: "0.0.1",
      model: "anthropic/claude-sonnet",
      uptimeMs: 252_000,
      contextWindow: "default",
      sessionMessages: 8,
    }),
    usage: () => ({
      calls: 3,
      lastModel: "anthropic/claude-sonnet",
      promptTokens: 12_480,
      completionTokens: 1_206,
      totalTokens: 13_686,
    }),
    openSettings: () => {
      bridge.emitEvent({
        t: "notice",
        text: "[fixture] /settings is answered by main.ts in the real app",
        tone: "info",
      });
    },
  };

  const chatSeed = [
    { role: "user" as const, text: "что мы решили про tarantul-engine? и прогони тесты" },
    { role: "assistant" as const, text: "Записал решение в notes/Tarantul Engine.md." },
  ];

  const app = await mountTui({
    bridge,
    actions,
    version: "0.0.1",
    model: "anthropic/claude-sonnet",
    workspace: "~/.tarantul/workspace",
    initialTranscript: mode === "chat" ? chatSeed : [],
    history: ["привет", "/status", "сделай сводку по заметкам"],
    onBeforeExit: async () => {},
  });

  await app.waitUntilExit();
}

await main();
