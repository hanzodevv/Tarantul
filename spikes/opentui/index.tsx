/** @jsxImportSource @opentui/react */
/**
 * M0 spike — OpenTUI feasibility probe for the Tarantul TUI redesign.
 *
 * One screen that exercises everything the design needs:
 *   - alternate-screen fullscreen frame (header / body / composer / status)
 *   - rounded borders + panel background fills
 *   - scrollbox with 80 rows, PgUp/PgDn and mouse wheel
 *   - mouse: click a row, click a modal option, click outside the modal
 *   - modal overlay with a warning border, primary-filled selected row
 *   - 1..8 line textarea: Enter submits, Ctrl+J newline, paste arrives in one piece
 *   - Cyrillic / box drawing / emoji width handling
 *   - resize (dims shown in the status bar)
 *   - clean exit: Ctrl+C twice, Ctrl+Q, and SIGTERM / SIGTSTP from outside
 *
 * Keys:  enter submit · ctrl+j newline · ctrl+t modal · esc close · pgup/pgdn scroll
 *        ctrl+q quit · ctrl+c twice quit
 * Run:   bun run spikes/opentui/index.tsx
 */
import {
  type KeyEvent,
  type MouseEvent,
  type ScrollBoxRenderable,
  type TextareaRenderable,
  createCliRenderer,
  decodePasteBytes,
} from "@opentui/core";
import {
  createRoot,
  useKeyboard,
  usePaste,
  useRenderer,
  useTerminalDimensions,
} from "@opentui/react";
import { useEffect, useMemo, useRef, useState } from "react";

const T = {
  bg: "#080B0D",
  surface: "#0F1719",
  border: "#174649",
  primary: "#2EDDE3",
  onPrimary: "#080B0D",
  secondary: "#4DD6CF",
  onSurface: "#E2F4F4",
  muted: "#6F9799",
  warning: "#F4A261",
  error: "#FF6B6B",
  success: "#8FCB6B",
} as const;

type Row =
  | { id: number; kind: "user"; text: string }
  | { id: number; kind: "assistant"; model: string; time: string; text: string }
  | { id: number; kind: "tool"; name: string; status: "ok" | "err" | "run"; detail: string }
  | { id: number; kind: "probe"; text: string };

const SEED: readonly Row[] = [
  { id: 1, kind: "user", text: "привет мир — кириллица и ширина" },
  { id: 2, kind: "assistant", model: "claude-sonnet", time: "14:02", text: "Записал решение в notes/Tarantul Engine.md." },
  { id: 3, kind: "tool", name: "memory_search", status: "ok", detail: "notes/Tarantul Engine.md" },
  { id: 4, kind: "tool", name: "memory_links", status: "ok", detail: "[[Qwythos]]" },
  { id: 5, kind: "tool", name: "web_fetch", status: "err", detail: "request timed out" },
  { id: 6, kind: "tool", name: "exec", status: "run", detail: "bun test" },
  { id: 7, kind: "user", text: "box drawing: ╭─╮ │ ╰─╯ ═║╔╗ ══ 1234567890" },
  { id: 8, kind: "user", text: "emoji width probe: 😀 🚀 ✓ × ◆ ❯ ▌ ⠹ └" },
  { id: 9, kind: "user", text: "вставка: [pasted 42 lines] и ещё немного текста" },
  { id: 10, kind: "user", text: "очень длинная строка ".repeat(8) + "конец" },
  { id: 11, kind: "probe", text: "width probe: 😀 🚀 ✓ × ╭─╮ ─── привет|" },
  { id: 12, kind: "probe", text: "P1:привет|" },
  { id: 13, kind: "probe", text: "P2:╭─╮|" },
  { id: 14, kind: "probe", text: "P3:😀|" },
  { id: 15, kind: "probe", text: "P4:✓|" },
  { id: 16, kind: "probe", text: "P5:🚀|" },
];

const FILLER: readonly Row[] = Array.from({ length: 70 }, (_, i) => ({
  id: 100 + i,
  kind: "user" as const,
  text: `строка ${String(i + 1).padStart(3, "0")} — длинная строка для проверки скролла и ширины колонок`,
}));

type ModalChoice = "yes" | "always" | "no";
const MODAL_CHOICES: readonly { id: ModalChoice; label: string }[] = [
  { id: "yes", label: "Yes" },
  { id: "always", label: "Yes, and don't ask again this session" },
  { id: "no", label: "No" },
];

function App({ onQuit }: { onQuit: () => void }) {
  const renderer = useRenderer();
  const { width, height } = useTerminalDimensions();
  const scrollRef = useRef<ScrollBoxRenderable>(null);
  const taRef = useRef<TextareaRenderable>(null);

  const [selectedRow, setSelectedRow] = useState<number | null>(null);
  const [modal, setModal] = useState(false);
  const [modalChoice, setModalChoice] = useState(0);
  const [sent, setSent] = useState<readonly Row[]>([]);
  const [draftLines, setDraftLines] = useState(1);
  const [pasteInfo, setPasteInfo] = useState("none");
  const [lastAction, setLastAction] = useState("ready");
  const [ctrlCArmed, setCtrlCArmed] = useState(false);

  const rows = useMemo(() => [...SEED, ...FILLER, ...sent], [sent]);
  const nextId = useRef(1000);

  const scrollByViewport = (dir: 1 | -1) => {
    scrollRef.current?.scrollBy({ x: 0, y: dir * Math.max(1, height - 9) });
  };

  const submitDraft = () => {
    const text = (taRef.current?.plainText ?? "").trim();
    if (!text) return;
    setSent((prev) => [...prev, { id: nextId.current++, kind: "user", text }]);
    taRef.current?.setText("");
    setDraftLines(1);
    setLastAction("submitted");
    scrollRef.current?.scrollTo(Infinity);
  };

  const finishModal = (choice: ModalChoice) => {
    setModal(false);
    setLastAction(`permission: ${choice}`);
  };

  const quit = () => {
    renderer.destroy();
    void renderer.closed.then(() => process.exit(0));
  };

  // --- paste: the textarea inserts the bytes itself; we only observe them ---
  usePaste((event) => {
    const text = decodePasteBytes(event.bytes);
    const lines = text.split("\n").length;
    setPasteInfo(`pasted ${text.length}c/${lines}l`);
    setLastAction("paste event");
  });

  // --- keyboard ---
  useKeyboard((key: KeyEvent) => {
    const ctrlName = key.ctrl ? `ctrl+${key.name}` : key.name;

    if (key.ctrl && key.name === "q") {
      quit();
      return;
    }

    if (key.ctrl && key.name === "c") {
      if (ctrlCArmed) {
        quit();
        return;
      }
      setCtrlCArmed(true);
      setLastAction("ctrl+c again to quit");
      setTimeout(() => setCtrlCArmed(false), 1500);
      return;
    }

    if (key.ctrl && key.name === "t") {
      setModal((m) => !m);
      setLastAction("ctrl+t");
      return;
    }

    if (modal) {
      if (key.name === "escape") {
        finishModal("no");
        return;
      }
      if (key.name === "up") {
        setModalChoice((c) => Math.max(0, c - 1));
        return;
      }
      if (key.name === "down") {
        setModalChoice((c) => Math.min(MODAL_CHOICES.length - 1, c + 1));
        return;
      }
      if (key.name === "return") {
        finishModal(MODAL_CHOICES[modalChoice]?.id ?? "no");
        return;
      }
      return;
    }

    if (key.name === "pageup") {
      scrollByViewport(-1);
      setLastAction("pageup");
      return;
    }
    if (key.name === "pagedown") {
      scrollByViewport(1);
      setLastAction("pagedown");
      return;
    }
    if (key.name === "f2") {
      setLastAction(`${ctrlName} ${width}x${height}`);
    }
  });

  // --- mouse ---
  const clickRow = (row: Row) => (e: MouseEvent) => {
    setSelectedRow(row.id);
    setLastAction(`click row ${row.id} button=${e.button} at ${e.x},${e.y}`);
    scrollRef.current?.scrollChildIntoView(`row-${row.id}`, { align: "nearest" });
  };

  const modalWidth = Math.max(20, Math.min(64, width - 8));
  const modalLeft = Math.max(0, Math.floor((width - modalWidth) / 2));
  const modalTop = Math.max(1, Math.floor(height / 3));

  const composerLines = Math.min(8, Math.max(1, draftLines));

  useEffect(() => {
    taRef.current?.focus();
  }, [modal]);

  return (
    <box
      width="100%"
      height="100%"
      flexDirection="column"
      backgroundColor={T.bg}
    >
      {/* header */}
      <box
        height={1}
        flexShrink={0}
        flexDirection="row"
        justifyContent="space-between"
        backgroundColor={T.surface}
        paddingLeft={2}
        paddingRight={2}
      >
        <text>
          <span fg={T.primary}>
            <b>◆ tarantul</b>
          </span>
          <span fg={T.onSurface}> spike</span>
        </text>
        <text
          fg={T.muted}
          onMouseDown={() => setLastAction("click workspace")}
        >
          ~/.tarantul/workspace
        </text>
      </box>
      <box height={1} flexShrink={0} border={["bottom"]} borderColor={T.border} />

      {/* transcript */}
      <box
        flexGrow={1}
        minHeight={0}
        paddingLeft={2}
        onMouseScroll={(e: MouseEvent) => {
          setLastAction(`wheel body ${e.scroll?.direction ?? "?"} ${e.scroll?.delta ?? 0}`);
        }}
      >
        <scrollbox
          ref={scrollRef}
          style={{ flexGrow: 1, width: "100%", height: "100%", verticalScrollbarOptions: { visible: false } }}
        >
          {rows.map((row) => (
            <RowView
              key={row.id}
              row={row}
              selected={selectedRow === row.id}
              onMouseDown={clickRow(row)}
            />
          ))}
          <box height={1} />
        </scrollbox>
      </box>

      {/* composer */}
      <box
        flexShrink={0}
        paddingLeft={2}
        paddingRight={2}
        onMouseDown={() => {
          taRef.current?.focus();
          setLastAction("click composer");
        }}
      >
        <box
          border
          borderStyle="rounded"
          borderColor={T.border}
          backgroundColor={T.surface}
          flexDirection="row"
          height={composerLines + 2}
          paddingLeft={1}
          paddingRight={1}
        >
          <text fg={T.primary} flexShrink={0}>
            ❯{" "}
          </text>
          <textarea
            ref={taRef}
            focused={!modal}
            placeholder="Ask anything"
            placeholderColor={T.muted}
            textColor={T.onSurface}
            backgroundColor={T.surface}
            focusedBackgroundColor={T.surface}
            focusedTextColor={T.onSurface}
            cursorColor={T.primary}
            keyBindings={[{ name: "return", action: "submit" }]}
            style={{ flexGrow: 1, height: composerLines }}
            onSubmit={() => submitDraft()}
            onContentChange={() => {
              setDraftLines(taRef.current?.lineCount ?? 1);
              setLastAction((prev) => (prev === "submitted" ? prev : "typing"));
            }}
          />
          <text fg={T.muted} flexShrink={0}>
            claude-sonnet
          </text>
        </box>
      </box>

      {/* status bar */}
      <box
        height={1}
        flexShrink={0}
        flexDirection="row"
        justifyContent="space-between"
        backgroundColor={T.surface}
        paddingLeft={2}
        paddingRight={2}
      >
        <text>
          <span fg={T.primary}>
            <b>↑↓</b>
          </span>
          <span fg={T.muted}> select </span>
          <span fg={T.primary}>
            <b>enter</b>
          </span>
          <span fg={T.muted}> submit </span>
          <span fg={T.primary}>
            <b>ctrl+j</b>
          </span>
          <span fg={T.muted}> newline </span>
          <span fg={T.primary}>
            <b>ctrl+t</b>
          </span>
          <span fg={T.muted}> modal </span>
          <span fg={T.primary}>
            <b>ctrl+q</b>
          </span>
          <span fg={T.muted}> quit</span>
        </text>
        <text fg={T.muted}>
          {width}×{height} · {composerLines}L · {lastAction} · {pasteInfo}
        </text>
      </box>

      {/* modal overlay (absolute, after the body so it paints on top) */}
      {modal && (
        <>
          <box
            position="absolute"
            left={0}
            top={0}
            width="100%"
            height="100%"
            onMouseDown={(e: MouseEvent) => {
              e.stopPropagation();
              setModal(false);
              setLastAction("click outside modal");
            }}
          />
          <box
            position="absolute"
            left={modalLeft}
            top={modalTop}
            width={modalWidth}
            backgroundColor={T.surface}
            border
            borderStyle="rounded"
            borderColor={T.warning}
            flexDirection="column"
            paddingLeft={2}
            paddingRight={2}
            paddingTop={1}
            paddingBottom={1}
          >
            <text fg={T.warning}>
              <b>Allow exec?</b>
            </text>
            <text fg={T.muted}>bun test</text>
            <box height={1} />
            {MODAL_CHOICES.map((choice, i) => (
              <box
                key={choice.id}
                height={1}
                flexDirection="row"
                backgroundColor={i === modalChoice ? T.primary : T.surface}
                onMouseDown={(e: MouseEvent) => {
                  e.stopPropagation();
                  setModalChoice(i);
                  finishModal(choice.id);
                }}
              >
                <text
                  fg={i === modalChoice ? T.onPrimary : T.onSurface}
                  onMouseDown={(e: MouseEvent) => {
                    e.stopPropagation();
                    setModalChoice(i);
                    finishModal(choice.id);
                  }}
                >
                  {i === modalChoice ? "❯ " : "  "}
                  {choice.label}
                </text>
              </box>
            ))}
          </box>
        </>
      )}
    </box>
  );
}

function RowView({
  row,
  selected,
  onMouseDown,
}: {
  row: Row;
  selected: boolean;
  onMouseDown: (e: MouseEvent) => void;
}) {
  const bg = selected ? T.primary : undefined;
  const fg = selected ? T.onPrimary : T.onSurface;
  const muted = selected ? T.onPrimary : T.muted;

  return (
    <box
      id={`row-${row.id}`}
      flexDirection="column"
      flexShrink={0}
      backgroundColor={bg}
      onMouseDown={onMouseDown}
    >
      {row.kind === "user" && (
        <text fg={fg}>
          <span fg={selected ? T.onPrimary : T.primary}>
            <b>❯</b>
          </span>{" "}
          {row.text}
        </text>
      )}
      {row.kind === "assistant" && (
        <>
          <text>
            <span fg={selected ? T.onPrimary : T.primary}>
              <b>◆ tarantul</b>
            </span>
            <span fg={muted}>
              {" "}
              {row.model} · {row.time}
            </span>
          </text>
          <text fg={fg}>{row.text}</text>
        </>
      )}
      {row.kind === "probe" && (
        <box flexDirection="row" justifyContent="space-between">
          <text fg={fg}>{row.text}</text>
          <text fg={muted}>R</text>
        </box>
      )}
      {row.kind === "tool" && (
        <>
          <text fg={selected ? T.onPrimary : T.onSurface}>
            <span
              fg={
                selected
                  ? T.onPrimary
                  : row.status === "ok"
                    ? T.success
                    : row.status === "err"
                      ? T.error
                      : T.secondary
              }
            >
              {row.status === "ok" ? "[✓]" : row.status === "err" ? "[×]" : "⚙"}
            </span>
            <span>
              {" "}
              <b>{row.name}</b>
            </span>
          </text>
          <text fg={row.status === "err" ? (selected ? T.onPrimary : T.error) : muted}>
            {"  └ "}
            {row.detail}
          </text>
        </>
      )}
    </box>
  );
}

const renderer = await createCliRenderer({
  screenMode: "alternate-screen",
  useMouse: true,
  exitOnCtrlC: false,
  consoleMode: "disabled",
  targetFps: 30,
  backgroundColor: T.bg,
});

const root = createRoot(renderer);
root.render(
  <App
    onQuit={() => {
      renderer.destroy();
      void renderer.closed.then(() => process.exit(0));
    }}
  />,
);
