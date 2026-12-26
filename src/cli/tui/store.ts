import { useSyncExternalStore } from "react";
import { STREAM_FLUSH_MS } from "./keymap.js";
import {
  type LiveSlice,
  type TranscriptSlice,
  applyUiEvent,
  initialLiveSlice,
  initialTranscriptSlice,
} from "./state.js";
import type { ReplayEntry, SelectorSpec, TranscriptItem, UiEvent } from "./types.js";

/** A selector overlay awaiting the user's answer, with its imperative resolver. */
export interface PendingModal {
  spec: SelectorSpec;
  resolve: (index: number | null) => void;
}

export interface TuiState {
  transcript: TranscriptSlice;
  live: LiveSlice;
  /** Epoch ms when the current busy period began; null while idle. */
  busySince: number | null;
  /** Composer text, mirrored from the textarea for the autocomplete and submit. */
  draft: string;
  /** Highlighted row in the slash-command popup. */
  acIndex: number;
  /** Suppress suggestions until the draft differs from this text (Esc on the popup). */
  acDismissedFor: string | null;
  /** Shared CLI history, oldest first. */
  history: readonly string[];
  /** Index into `history`; `history.length` means "not recalling". */
  histIndex: number;
  modal: PendingModal | null;
  modalIndex: number;
  /** Autoscroll follows new content until the user scrolls away. */
  follow: boolean;
  /** A second Ctrl+C before this timestamp quits. */
  quitArmedUntil: number;
}

export type TuiAction =
  | { type: "event"; e: UiEvent }
  | { type: "append-user"; text: string }
  | { type: "append-output"; lines: readonly string[] }
  | { type: "set-draft"; text: string }
  | { type: "set-ac-index"; index: number }
  | { type: "dismiss-ac"; forText: string | null }
  | { type: "push-history"; line: string }
  | { type: "set-hist-index"; index: number }
  | { type: "open-modal"; spec: SelectorSpec; resolve: (index: number | null) => void }
  | { type: "close-modal" }
  | { type: "set-modal-index"; index: number }
  | { type: "set-follow"; follow: boolean }
  | { type: "arm-quit"; until: number };

export interface TuiInit {
  entries: readonly ReplayEntry[];
  history: readonly string[];
}

export function createInitialState(init: TuiInit): TuiState {
  const items: TranscriptItem[] = [];
  let nextId = 1;
  for (const entry of init.entries) {
    items.push(
      entry.role === "user"
        ? { id: nextId++, kind: "user", text: entry.text }
        : { id: nextId++, kind: "assistant", text: entry.text, model: "", time: "" },
    );
  }
  return {
    transcript: initialTranscriptSlice(nextId, items),
    live: initialLiveSlice,
    busySince: null,
    draft: "",
    acIndex: 0,
    acDismissedFor: null,
    history: init.history,
    histIndex: init.history.length,
    modal: null,
    modalIndex: 0,
    follow: true,
    quitArmedUntil: 0,
  };
}

function append(transcript: TranscriptSlice, item: TranscriptItem): TranscriptSlice {
  return { ...transcript, nextId: transcript.nextId + 1, items: [...transcript.items, item] };
}

function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.min(length - 1, Math.max(0, index));
}

/** Pure reducer for the whole TUI state. */
export function tuiReduce(state: TuiState, action: TuiAction): TuiState {
  switch (action.type) {
    case "event": {
      const { transcript, live } = applyUiEvent(state.transcript, state.live, action.e);
      let busySince = state.busySince;
      if (action.e.t === "busy") {
        busySince = action.e.value ? (state.busySince ?? Date.now()) : null;
      }
      if (transcript === state.transcript && live === state.live && busySince === state.busySince) {
        return state;
      }
      return {
        ...state,
        transcript,
        live,
        busySince,
        follow: action.e.t === "clear" ? true : state.follow,
      };
    }

    case "append-user":
      return {
        ...state,
        transcript: append(state.transcript, {
          id: state.transcript.nextId,
          kind: "user",
          text: action.text,
        }),
      };

    case "append-output":
      return {
        ...state,
        transcript: append(state.transcript, {
          id: state.transcript.nextId,
          kind: "output",
          lines: action.lines,
        }),
      };

    case "set-draft":
      if (action.text === state.draft) return state;
      // Any edit moves the popup highlight back to the first row.
      return { ...state, draft: action.text, acIndex: 0, histIndex: state.history.length };

    case "set-ac-index":
      return { ...state, acIndex: action.index };

    case "dismiss-ac":
      return { ...state, acDismissedFor: action.forText };

    case "push-history": {
      const history = [...state.history, action.line];
      return { ...state, history, histIndex: history.length };
    }

    case "set-hist-index":
      return { ...state, histIndex: action.index };

    case "open-modal":
      return {
        ...state,
        modal: { spec: action.spec, resolve: action.resolve },
        modalIndex: clampIndex(action.spec.selectedIndex ?? 0, action.spec.options.length),
      };

    case "close-modal":
      return state.modal === null ? state : { ...state, modal: null };

    case "set-modal-index": {
      const next = state.modal
        ? clampIndex(action.index, state.modal.spec.options.length)
        : action.index;
      return next === state.modalIndex ? state : { ...state, modalIndex: next };
    }

    case "set-follow":
      return action.follow === state.follow ? state : { ...state, follow: action.follow };

    case "arm-quit":
      return { ...state, quitArmedUntil: action.until };
  }
}

export interface TuiStore {
  getState: () => TuiState;
  dispatch: (action: TuiAction) => void;
  subscribe: (listener: () => void) => () => void;
  /** Feed one UiEvent. Assistant deltas are coalesced into ~33 ms frames. */
  pushEvent: (event: UiEvent) => void;
  /** Emit the pending assistant delta right away (before a submit or a quit). */
  flush: () => void;
  dispose: () => void;
}

export function createTuiStore(init: TuiInit): TuiStore {
  let state = createInitialState(init);
  const listeners = new Set<() => void>();
  let pending = "";
  let timer: ReturnType<typeof setTimeout> | null = null;

  const set = (next: TuiState): void => {
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };

  const flush = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!pending) return;
    const text = pending;
    pending = "";
    set(tuiReduce(state, { type: "event", e: { t: "assistant-delta", text } }));
  };

  const pushEvent = (event: UiEvent): void => {
    if (event.t === "assistant-delta") {
      if (!event.text) return;
      pending += event.text;
      if (timer === null) timer = setTimeout(flush, STREAM_FLUSH_MS);
      return;
    }
    // Every other event must see all text streamed before it, so flush first.
    flush();
    if (event.t === "select") {
      set(tuiReduce(state, { type: "open-modal", spec: event.spec, resolve: event.resolve }));
      return;
    }
    set(tuiReduce(state, { type: "event", e: event }));
  };

  return {
    getState: () => state,
    dispatch: (action) => set(tuiReduce(state, action)),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    pushEvent,
    flush,
    dispose: () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      pending = "";
      listeners.clear();
    },
  };
}

/** Subscribe a component to the whole store state. */
export function useTuiState(store: TuiStore): TuiState {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}

/**
 * Subscribe to a derived value. The selector must return a value that keeps
 * its identity while the state is unchanged (primitives, or objects stored in
 * the state), otherwise React re-renders forever.
 */
export function useTuiSelector<T>(store: TuiStore, selector: (state: TuiState) => T): T {
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}
