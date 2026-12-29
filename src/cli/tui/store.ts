import { useSyncExternalStore } from "react";
import { STREAM_FLUSH_MS } from "./keymap.js";
import {
  type LiveSlice,
  type TranscriptSlice,
  appendReplayEntry,
  applyUiEvent,
  initialLiveSlice,
  initialTranscriptSlice,
} from "./state.js";
import type {
  PermDecision,
  PermissionPrompt,
  ReplayEntry,
  SelectOption,
  SelectorSpec,
  TranscriptItem,
  UiEvent,
} from "./types.js";

export type { PermissionPrompt };

/** A selector overlay awaiting the user's answer, with its imperative resolver. */
export interface PendingModal {
  spec: SelectorSpec;
  resolve: (index: number | null) => void;
}

export interface Toast {
  id: number;
  text: string;
  tone: "info" | "error";
}

export interface PaletteState {
  open: boolean;
  query: string;
  index: number;
}

/** Which screen fills the body: chat, the settings view or the onboarding wizard. */
export type TuiView = { kind: "chat" } | { kind: "settings" } | { kind: "onboard" };

export interface TuiState {
  view: TuiView;
  transcript: TranscriptSlice;
  live: LiveSlice;
  /** Epoch ms when the current busy period began; null while idle. */
  busySince: number | null;
  /** Current model id shown in the composer and start screen (`provider/model`). */
  model: string;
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
  /** Bottom-anchored selector currently shown; one at a time. */
  modal: PendingModal | null;
  /** Selectors waiting for the current one to close (permission never queues here). */
  modalQueue: readonly PendingModal[];
  modalIndex: number;
  /** Inline permission request at the end of the transcript. */
  permission: PermissionPrompt | null;
  /** Epoch ms when the permission prompt appeared (Enter guard). */
  permissionAt: number;
  /** Messages typed while the agent worked; drained in order. */
  queue: readonly string[];
  palette: PaletteState;
  toasts: readonly Toast[];
  nextToastId: number;
  /** Autoscroll follows new content until the user scrolls away. */
  follow: boolean;
  /** A second Ctrl+C before this timestamp quits. */
  quitArmedUntil: number;
}

export type TuiAction =
  | { type: "event"; e: UiEvent }
  | { type: "append-user"; text: string }
  | { type: "set-model"; model: string }
  | { type: "set-view"; view: TuiView }
  | { type: "set-draft"; text: string }
  | { type: "set-ac-index"; index: number }
  | { type: "dismiss-ac"; forText: string | null }
  | { type: "push-history"; line: string }
  | { type: "set-hist-index"; index: number }
  | { type: "open-modal"; spec: SelectorSpec; resolve: (index: number | null) => void }
  | { type: "close-modal" }
  | { type: "set-modal-index"; index: number }
  | { type: "open-permission"; prompt: PermissionPrompt; at: number }
  | { type: "close-permission" }
  | { type: "enqueue"; text: string }
  | { type: "shift-queue" }
  | { type: "drop-queued" }
  | { type: "palette-open" }
  | { type: "palette-close" }
  | { type: "palette-query"; query: string }
  | { type: "palette-index"; index: number }
  | { type: "push-toast"; text: string; tone: "info" | "error" }
  | { type: "dismiss-toast"; id: number }
  | { type: "set-follow"; follow: boolean }
  | { type: "arm-quit"; until: number };

export interface TuiInit {
  entries: readonly ReplayEntry[];
  history: readonly string[];
  /** Current model id; defaults to empty (tests). */
  model?: string;
  /** Screen shown on mount; defaults to chat. */
  view?: TuiView;
}

const EMPTY_PALETTE: PaletteState = { open: false, query: "", index: 0 };

export function createInitialState(init: TuiInit): TuiState {
  const transcript = init.entries.reduce(
    (acc, entry) => appendReplayEntry(acc, entry),
    initialTranscriptSlice(1, []),
  );
  return {
    view: init.view ?? { kind: "chat" },
    transcript,
    live: initialLiveSlice,
    busySince: null,
    model: init.model ?? "",
    draft: "",
    acIndex: 0,
    acDismissedFor: null,
    history: init.history,
    histIndex: init.history.length,
    modal: null,
    modalQueue: [],
    modalIndex: 0,
    permission: null,
    permissionAt: 0,
    queue: [],
    palette: EMPTY_PALETTE,
    toasts: [],
    nextToastId: 1,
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

/** Nearest selectable (non-header) option at or after `preferred`, else before it. */
export function firstSelectableOption(options: readonly SelectOption[], preferred = 0): number {
  if (options.length === 0) return 0;
  const start = clampIndex(preferred, options.length);
  if (!options[start]?.header) return start;
  for (let i = start + 1; i < options.length; i++) {
    if (!options[i]?.header) return i;
  }
  for (let i = start - 1; i >= 0; i--) {
    if (!options[i]?.header) return i;
  }
  return 0;
}

/** Move one selectable (non-header) option in `delta` direction; clamps at bounds. */
export function stepSelectableOption(
  options: readonly SelectOption[],
  current: number,
  delta: number,
): number {
  if (options.length === 0) return 0;
  const base = clampIndex(current, options.length);
  if (delta === 0) return base;
  const direction = delta < 0 ? -1 : 1;
  let next = base;
  for (let i = 0; i < options.length; i++) {
    next += direction;
    if (next < 0 || next >= options.length) return base;
    if (!options[next]?.header) return next;
  }
  return base;
}

function modalIndexFor(pending: PendingModal): number {
  return firstSelectableOption(pending.spec.options, pending.spec.selectedIndex ?? 0);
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

    case "set-view":
      return action.view.kind === state.view.kind ? state : { ...state, view: action.view };

    case "set-model":
      return action.model === state.model ? state : { ...state, model: action.model };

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

    case "open-modal": {
      const pending: PendingModal = { spec: action.spec, resolve: action.resolve };
      // One dialog at a time; a second one waits behind the current one.
      if (state.modal) return { ...state, modalQueue: [...state.modalQueue, pending] };
      return { ...state, modal: pending, modalIndex: modalIndexFor(pending) };
    }

    case "close-modal": {
      if (!state.modal) return state;
      const [next, ...rest] = state.modalQueue;
      return {
        ...state,
        modal: next ?? null,
        modalQueue: rest,
        modalIndex: next ? modalIndexFor(next) : 0,
      };
    }

    case "set-modal-index": {
      const next = state.modal
        ? firstSelectableOption(state.modal.spec.options, action.index)
        : action.index;
      return next === state.modalIndex ? state : { ...state, modalIndex: next };
    }

    case "open-permission":
      return { ...state, permission: action.prompt, permissionAt: action.at };

    case "close-permission":
      return state.permission ? { ...state, permission: null, permissionAt: 0 } : state;

    case "enqueue":
      return { ...state, queue: [...state.queue, action.text] };

    case "shift-queue":
      return state.queue.length === 0 ? state : { ...state, queue: state.queue.slice(1) };

    case "drop-queued":
      return state.queue.length === 0 ? state : { ...state, queue: state.queue.slice(0, -1) };

    case "palette-open":
      return { ...state, palette: { open: true, query: "", index: 0 } };

    case "palette-close":
      return state.palette.open ? { ...state, palette: EMPTY_PALETTE } : state;

    case "palette-query":
      return { ...state, palette: { open: true, query: action.query, index: 0 } };

    case "palette-index":
      return { ...state, palette: { ...state.palette, index: Math.max(0, action.index) } };

    case "push-toast": {
      const toast: Toast = { id: state.nextToastId, text: action.text, tone: action.tone };
      // At most three on screen; the oldest drops off.
      return {
        ...state,
        toasts: [...state.toasts, toast].slice(-3),
        nextToastId: state.nextToastId + 1,
      };
    }

    case "dismiss-toast": {
      const toasts = state.toasts.filter((t) => t.id !== action.id);
      return toasts.length === state.toasts.length ? state : { ...state, toasts };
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
  /** Feed one UiEvent. Streamed assistant/reasoning deltas are coalesced into ~33 ms frames. */
  pushEvent: (event: UiEvent) => void;
  /** Emit the pending streamed deltas right away (before a submit or a quit). */
  flush: () => void;
  dispose: () => void;
}

interface PendingDelta {
  kind: "assistant" | "reasoning";
  text: string;
}

export function createTuiStore(init: TuiInit): TuiStore {
  let state = createInitialState(init);
  const listeners = new Set<() => void>();
  let pending: PendingDelta[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const set = (next: TuiState): void => {
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };

  const dispatch = (action: TuiAction): void => set(tuiReduce(state, action));

  const flush = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending.length === 0) return;
    const chunks = pending;
    pending = [];
    for (const chunk of chunks) {
      dispatch({
        type: "event",
        e:
          chunk.kind === "assistant"
            ? { t: "assistant-delta", text: chunk.text }
            : { t: "reasoning-delta", text: chunk.text },
      });
    }
  };

  const pushDelta = (kind: PendingDelta["kind"], text: string): void => {
    if (!text) return;
    const last = pending[pending.length - 1];
    if (last && last.kind === kind) last.text += text;
    else pending.push({ kind, text });
    if (timer === null) timer = setTimeout(flush, STREAM_FLUSH_MS);
  };

  const pushEvent = (event: UiEvent): void => {
    if (event.t === "assistant-delta") {
      pushDelta("assistant", event.text);
      return;
    }
    if (event.t === "reasoning-delta") {
      pushDelta("reasoning", event.text);
      return;
    }
    // Every other event must see all text streamed before it, so flush first.
    flush();
    if (event.t === "select") {
      dispatch({ type: "open-modal", spec: event.spec, resolve: event.resolve });
      return;
    }
    if (event.t === "permission") {
      dispatch({ type: "open-permission", prompt: event.prompt, at: Date.now() });
      return;
    }
    if (event.t === "alert") {
      dispatch({ type: "push-toast", text: event.text, tone: event.tone });
      return;
    }
    dispatch({ type: "event", e: event });
    if (event.t === "notice" && event.tone === "error") {
      dispatch({ type: "push-toast", text: event.text, tone: "error" });
    }
  };

  return {
    getState: () => state,
    dispatch,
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
      pending = [];
      // Never leave an awaiting tool call or selector hanging on teardown.
      if (state.permission) {
        const prompt = state.permission;
        state = { ...state, permission: null };
        prompt.resolve("no");
      }
      if (state.modal) {
        const modal = state.modal;
        state = { ...state, modal: null, modalQueue: [] };
        modal.resolve(null);
      }
      for (const queued of state.modalQueue) queued.resolve(null);
      listeners.clear();
    },
  };
}

/** Resolve the open selector (or cancel with null) and advance the queue. */
export function answerModal(store: TuiStore, index: number | null): void {
  const pending = store.getState().modal;
  if (!pending) return;
  if (index !== null && pending.spec.options[index]?.header) return;
  store.dispatch({ type: "close-modal" });
  pending.resolve(index);
}

/** Resolve the pending permission request and close the inline prompt. */
export function answerPermission(store: TuiStore, decision: PermDecision): void {
  const prompt = store.getState().permission;
  if (!prompt) return;
  store.dispatch({ type: "close-permission" });
  prompt.resolve(decision);
}

/** Open a selector and await the user's choice (null = cancelled). */
export function askModal(store: TuiStore, spec: SelectorSpec): Promise<number | null> {
  return new Promise((resolve) => store.dispatch({ type: "open-modal", spec, resolve }));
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
