/** @jsxImportSource @opentui/react */
import {
  type KeyEvent,
  RGBA,
  type ScrollBoxRenderable,
  type TextareaRenderable,
} from "@opentui/core";
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { displayWidth } from "../render.js";
import type { TuiActions } from "./actions.js";
import { type CommandDef, filterCommands, findCommand } from "./commands.js";
import { Autocomplete, Composer } from "./components/composer.js";
import { Header, StartView, StatusBar, TooSmall } from "./components/frame.js";
import { Modal } from "./components/modal.js";
import { Transcript } from "./components/transcript.js";
import { helpLines, statusLines, usageLines } from "./format.js";
import {
  AUTOCOMPLETE_HINTS,
  BUSY_HINTS,
  CHAT_HINTS,
  DOUBLE_CTRL_C_MS,
  QUIT_ARMED_HINTS,
  parseHint,
} from "./keymap.js";
import { type TuiState, createTuiStore, useTuiState } from "./store.js";
import { palette } from "./theme.js";
import type { ReplayEntry, UiBridge } from "./types.js";

export interface TuiProps {
  bridge: UiBridge;
  actions: TuiActions;
  version: string;
  model: string;
  /** Workspace path as shown in the header (`~` for home). */
  workspace: string;
  initialTranscript: ReplayEntry[];
  history: readonly string[];
  /** Awaited before the app exits (summarize-on-leave). Must settle. */
  onBeforeExit: () => Promise<void>;
  /** Tears the renderer down; the mount handle resolves. */
  onExit: () => void;
}

const MIN_COLUMNS = 80;
const MIN_ROWS = 24;
const VIEW_NAME = "chat";

function toRgba(color: string | RGBA): RGBA {
  return typeof color === "string" ? RGBA.fromHex(color) : color;
}

function suggestionsFor(state: TuiState): CommandDef[] {
  if (state.acDismissedFor !== null && state.acDismissedFor === state.draft) return [];
  return filterCommands(state.draft);
}

/**
 * Fullscreen frame: header, transcript (or the start screen), the composer or
 * an overlay, and the status bar. All agent traffic arrives through the bridge;
 * everything the user does goes out through {@link TuiActions}.
 */
export function App(props: TuiProps): ReactNode {
  const renderer = useRenderer();
  const { width, height } = useTerminalDimensions();
  // Created once: later prop changes arrive as events, not as new props.
  const [store] = useState(() =>
    createTuiStore({ entries: props.initialTranscript, history: props.history }),
  );
  const state = useTuiState(store);
  const textareaRef = useRef<TextareaRenderable | null>(null);
  const scrollRef = useRef<ScrollBoxRenderable | null>(null);
  const quittingRef = useRef(false);

  const { actions, bridge } = props;

  // Agent events → store (deltas are coalesced inside the store).
  useEffect(() => {
    const off = bridge.onEvent((event) => store.pushEvent(event));
    return () => {
      off();
      store.dispose();
    };
  }, [bridge, store]);

  // The design's block cursor, in primary.
  useEffect(() => {
    renderer.setCursorStyle({ style: "block", blinking: true });
    renderer.setCursorColor(toRgba(palette.primary));
  }, [renderer]);

  // Drop the "armed" state once the double-Ctrl+C window has passed.
  useEffect(() => {
    const until = state.quitArmedUntil;
    if (until <= Date.now()) return;
    const id = setTimeout(
      () => store.dispatch({ type: "arm-quit", until: 0 }),
      until - Date.now() + 10,
    );
    return () => clearTimeout(id);
  }, [state.quitArmedUntil, store]);

  const suggestions = suggestionsFor(state);
  const acOpen = suggestions.length > 0;
  const modal = state.modal;
  const busy = state.live.busy;
  const tooSmall = width < MIN_COLUMNS || height < MIN_ROWS;
  const empty =
    state.transcript.items.length === 0 && !state.live.assistant && state.live.tools.length === 0;

  const submitLine = useCallback(
    (line: string): void => {
      const text = line.trim();
      if (!text) return;
      const command = findCommand(text);
      const isStop = command?.id === "stop";
      // Until the message queue lands (M2) input is dropped while the agent
      // works, except /stop — same as the legacy UI.
      if (store.getState().live.busy && !isStop) return;

      textareaRef.current?.setText("");
      store.dispatch({ type: "set-draft", text: "" });
      actions.pushHistory(text);
      store.dispatch({ type: "push-history", line: text });
      store.dispatch({ type: "append-user", text });

      if (!command || !command.local) {
        void actions.submit(text);
        return;
      }
      switch (command.id) {
        case "help":
          store.dispatch({ type: "append-output", lines: helpLines() });
          break;
        case "status":
          store.dispatch({ type: "append-output", lines: statusLines(actions.status()) });
          break;
        case "usage":
          store.dispatch({ type: "append-output", lines: usageLines(actions.usage()) });
          break;
        case "stop":
          if (!actions.stop()) {
            store.dispatch({
              type: "event",
              e: { t: "notice", text: "No active task to stop.", tone: "info" },
            });
          }
          break;
        case "settings":
          actions.openSettings();
          props.onExit();
          break;
      }
    },
    [actions, props, store],
  );

  const submitDraft = useCallback((): void => {
    store.flush();
    submitLine(textareaRef.current?.plainText ?? "");
  }, [store, submitLine]);

  const handleDraft = useCallback(
    (text: string): void => {
      store.dispatch({ type: "set-draft", text });
    },
    [store],
  );

  const closeModal = useCallback(
    (index: number | null): void => {
      const pending = store.getState().modal;
      if (!pending) return;
      store.dispatch({ type: "close-modal" });
      pending.resolve(index);
    },
    [store],
  );

  const quit = useCallback(async (): Promise<void> => {
    if (quittingRef.current) return;
    quittingRef.current = true;
    store.flush();
    try {
      await props.onBeforeExit();
    } finally {
      props.onExit();
    }
  }, [props, store]);

  const syncFollow = useCallback((): void => {
    setTimeout(() => {
      const box = scrollRef.current;
      if (!box) return;
      const atBottom = box.scrollTop + box.viewport.height >= box.scrollHeight - 1;
      store.dispatch({ type: "set-follow", follow: atBottom });
    }, 40);
  }, [store]);

  const scrollBy = useCallback(
    (delta: number): void => {
      scrollRef.current?.scrollBy({ x: 0, y: delta });
      syncFollow();
    },
    [syncFollow],
  );

  const scrollToBottom = useCallback((): void => {
    scrollRef.current?.scrollTo(Number.POSITIVE_INFINITY);
    store.dispatch({ type: "set-follow", follow: true });
  }, [store]);

  /** Replace the whole draft and leave the cursor at its end (`setText` parks it at 0). */
  const replaceDraft = useCallback(
    (value: string): void => {
      const textarea = textareaRef.current;
      if (textarea) {
        textarea.setText(value);
        const lines = value.split("\n");
        const last = lines[lines.length - 1] ?? "";
        textarea.setCursor(lines.length - 1, displayWidth(last));
      }
      store.dispatch({ type: "set-draft", text: value });
    },
    [store],
  );

  const navigateHistory = useCallback(
    (direction: -1 | 1): boolean => {
      const current = store.getState();
      const total = current.history.length;
      const next = current.histIndex + direction;
      if (total === 0 || next < 0 || next > total) return false;
      const value = next === total ? "" : (current.history[next] ?? "");
      replaceDraft(value);
      store.dispatch({ type: "set-hist-index", index: next });
      return true;
    },
    [replaceDraft, store],
  );

  useKeyboard((key: KeyEvent) => {
    const current = store.getState();

    // A selector outranks everything: the turn cannot continue without an answer.
    if (current.modal) {
      const spec = current.modal.spec;
      if (key.name === "up") {
        store.dispatch({ type: "set-modal-index", index: current.modalIndex - 1 });
      } else if (key.name === "down") {
        store.dispatch({ type: "set-modal-index", index: current.modalIndex + 1 });
      } else if (key.name === "return" || key.name === "kpenter") {
        closeModal(current.modalIndex);
      } else if (key.name === "escape") {
        closeModal(spec.escResolvesTo);
      } else if (key.ctrl && key.name === "c") {
        closeModal(spec.escResolvesTo);
        void quit();
      } else {
        return;
      }
      key.preventDefault();
      return;
    }

    if (quittingRef.current) return;

    if (key.ctrl && key.name === "c") {
      const now = Date.now();
      if (current.quitArmedUntil > now) {
        void quit();
        return;
      }
      if (current.live.busy) actions.stop();
      store.dispatch({ type: "arm-quit", until: now + DOUBLE_CTRL_C_MS });
      return;
    }

    const open = suggestionsFor(current);

    if (key.name === "escape") {
      if (open.length > 0) {
        store.dispatch({ type: "dismiss-ac", forText: current.draft });
        key.preventDefault();
        return;
      }
      if (current.live.busy) {
        actions.stop();
        key.preventDefault();
      }
      return;
    }

    if (open.length > 0) {
      if (key.name === "up") {
        store.dispatch({
          type: "set-ac-index",
          index: (current.acIndex - 1 + open.length) % open.length,
        });
        key.preventDefault();
        return;
      }
      if (key.name === "down") {
        store.dispatch({ type: "set-ac-index", index: (current.acIndex + 1) % open.length });
        key.preventDefault();
        return;
      }
      if (key.name === "tab" || key.name === "return") {
        const picked = open[Math.min(current.acIndex, open.length - 1)];
        if (picked) {
          if (key.name === "tab") {
            replaceDraft(`${picked.slash} `);
          } else {
            submitLine(picked.slash);
          }
        }
        key.preventDefault();
        return;
      }
    }

    const page = Math.max(1, renderer.terminalHeight - 10);
    if (key.name === "pageup") {
      scrollBy(-page);
      key.preventDefault();
      return;
    }
    if (key.name === "pagedown") {
      scrollBy(page);
      key.preventDefault();
      return;
    }
    if (key.name === "end") {
      scrollToBottom();
      key.preventDefault();
      return;
    }

    // ↑/↓ step into history only from the first/last line of the draft; inside
    // a multi-line draft the textarea keeps moving the cursor.
    const textarea = textareaRef.current;
    if (key.name === "up" && (textarea?.logicalCursor.row ?? 0) === 0 && navigateHistory(-1)) {
      key.preventDefault();
      return;
    }
    if (
      key.name === "down" &&
      (textarea?.logicalCursor.row ?? 0) >= (textarea?.lineCount ?? 1) - 1 &&
      navigateHistory(1)
    ) {
      key.preventDefault();
    }
  });

  const hints = modal
    ? parseHint(modal.spec.hint)
    : acOpen
      ? AUTOCOMPLETE_HINTS
      : state.quitArmedUntil > Date.now()
        ? QUIT_ARMED_HINTS
        : busy
          ? BUSY_HINTS
          : CHAT_HINTS;

  if (tooSmall) {
    return (
      <box width="100%" height="100%" flexDirection="column" backgroundColor={palette.background}>
        <TooSmall width={width} height={height} />
        <Composer
          textareaRef={textareaRef}
          model={props.model}
          focused
          onSubmit={submitDraft}
          onDraft={handleDraft}
          draft={state.draft}
        />
      </box>
    );
  }

  return (
    <box width="100%" height="100%" flexDirection="column" backgroundColor={palette.background}>
      <Header view={VIEW_NAME} workspace={props.workspace} busySince={state.busySince} />
      {empty ? (
        <StartView version={props.version} model={props.model} rows={height} />
      ) : (
        <Transcript store={store} scrollRef={scrollRef} dimmed={modal !== null} />
      )}
      {modal ? <Modal spec={modal.spec} index={state.modalIndex} /> : null}
      {!modal && acOpen ? <Autocomplete items={suggestions} index={state.acIndex} /> : null}
      {modal ? null : (
        <Composer
          textareaRef={textareaRef}
          model={props.model}
          focused
          onSubmit={submitDraft}
          onDraft={handleDraft}
          draft={state.draft}
        />
      )}
      <StatusBar hints={hints} />
    </box>
  );
}
