/** @jsxImportSource @opentui/react */
import {
  type KeyEvent,
  type MouseEvent as OtuiMouseEvent,
  RGBA,
  type ScrollBoxRenderable,
  type TextareaRenderable,
} from "@opentui/core";
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  REASONING_EFFORTS,
  REASONING_VARIANTS,
  type ReasoningEffort,
} from "../../config/schema.js";
import type { SettingsController } from "../../config/settings.js";
import type { Session } from "../../session/manager.js";
import type { SkillsLoader } from "../../skills/index.js";
import { displayWidth } from "../render.js";
import type { TuiActions } from "./actions.js";
import { type CommandDef, filterCommands, findCommand } from "./commands.js";
import { Autocomplete, Composer } from "./components/composer.js";
import { Header, StartView, StatusBar, TooSmall } from "./components/frame.js";
import { Modal } from "./components/modal.js";
import { PaletteModal } from "./components/palette.js";
import {
  PERMISSION_DECISIONS,
  PERMISSION_OPTION_COUNT,
  PermissionCard,
} from "./components/permission.js";
import { NewMessagesHint, Toasts } from "./components/toasts.js";
import { Transcript } from "./components/transcript.js";
import { helpLines, statusLines, usageLines } from "./format.js";
import {
  AUTOCOMPLETE_HINTS,
  BUSY_HINTS,
  CHAT_HINTS,
  DOUBLE_CTRL_C_MS,
  ONBOARD_HINTS,
  PALETTE_HINTS,
  PERMISSION_ENTER_GUARD_MS,
  PERMISSION_HINTS,
  QUEUE_HINT,
  QUIT_ARMED_HINTS,
  SETTINGS_HINTS,
  TOAST_MS,
  parseHint,
} from "./keymap.js";
import { filterPalette } from "./palette.js";
import type { SettingsEnv } from "./settings/registry.js";
import {
  type TuiState,
  type TuiView,
  answerModal,
  answerPermission,
  askModal,
  createTuiStore,
  useTuiState,
} from "./store.js";
import { palette } from "./theme.js";
import type { ReplayEntry, UiBridge } from "./types.js";
import { ModelWizard, type ModelWizardResult } from "./views/model-wizard.js";
import { type OnboardingResult, OnboardingView } from "./views/onboard.js";
import { SettingsView } from "./views/settings.js";

export interface TuiProps {
  bridge: UiBridge;
  actions: TuiActions;
  version: string;
  model: string;
  /** Workspace path as shown in the header (`~` for home). */
  workspace: string;
  initialTranscript: ReplayEntry[];
  history: readonly string[];
  /** Settings, skills and session access for the settings view and onboarding. */
  settings: {
    controller: SettingsController;
    skillsLoader: SkillsLoader;
    getSession: () => Session;
  };
  /** Screen shown on mount; first runs open onboarding. */
  initialView?: TuiView | undefined;
  /** Tears the renderer down; the mount handle resolves. */
  onExit: () => void;
}

const MIN_COLUMNS = 80;
const MIN_ROWS = 24;

function toRgba(color: string | RGBA): RGBA {
  return typeof color === "string" ? RGBA.fromHex(color) : color;
}

function suggestionsFor(state: TuiState): CommandDef[] {
  if (state.acDismissedFor !== null && state.acDismissedFor === state.draft) return [];
  return filterCommands(state.draft);
}

function sessionOptions(
  choices: { title: string; detail: string }[],
): { label: string; detail?: string }[] {
  return choices.map((c) => (c.detail ? { label: c.title, detail: c.detail } : { label: c.title }));
}

/**
 * Fullscreen frame: header, transcript (or the start screen), inline permission
 * card, overlays (modal, palette, autocomplete, composer) and the status bar.
 * Agent traffic arrives through the bridge; everything the user does goes out
 * through {@link TuiActions} — the TUI owns the prompts, main.ts the session
 * store and the turns.
 */
export function App(props: TuiProps): ReactNode {
  const renderer = useRenderer();
  const { width, height } = useTerminalDimensions();
  // Created once: later prop changes arrive as events, not as new props.
  const [store] = useState(() =>
    createTuiStore({
      entries: props.initialTranscript,
      history: props.history,
      model: props.model,
      ...(props.initialView ? { view: props.initialView } : {}),
    }),
  );
  const state = useTuiState(store);
  // Read from the controller on every render so switching models or editing
  // the reasoning effort in settings updates the label as soon as chat shows.
  const reasoningEffort = props.settings.controller.effectiveReasoningEffort();
  const modelDisplayName = props.settings.controller.activeModelDisplayName();
  const textareaRef = useRef<TextareaRenderable | null>(null);
  const scrollRef = useRef<ScrollBoxRenderable | null>(null);
  const quittingRef = useRef(false);
  const toastTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const [permissionIndex, setPermissionIndex] = useState(0);
  const [modelPicker, setModelPicker] = useState<{
    provider: string;
    label?: string;
    ids: string[];
  } | null>(null);
  const [modelWizard, setModelWizard] = useState<{
    provider: string;
    providerLabel: string;
    existingId: string | null;
    returnToList: boolean;
  } | null>(null);
  const [settingsTitle, setSettingsTitle] = useState("");
  const advancedPathRef = useRef("");

  const { actions, bridge } = props;

  /** Command/action feedback is shown as a toast, never appended to chat. */
  const alert = useCallback(
    (text: string, tone: "info" | "error" = "info"): void => {
      store.dispatch({ type: "push-toast", text, tone });
    },
    [store],
  );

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

  // A fresh permission prompt always starts on "Yes".
  useEffect(() => {
    if (state.permission) setPermissionIndex(0);
  }, [state.permission]);

  // Info toasts expire; error toasts stay until dismissed. Multi-line command
  // alerts (help/status/usage) stay longer so they can be read.
  useEffect(() => {
    for (const toast of state.toasts) {
      if (toast.tone !== "info" || toastTimers.current.has(toast.id)) continue;
      const id = toast.id;
      const ttl = toast.text.includes("\n") ? 12_000 : TOAST_MS;
      const timer = setTimeout(() => {
        toastTimers.current.delete(id);
        store.dispatch({ type: "dismiss-toast", id });
      }, ttl);
      toastTimers.current.set(id, timer);
    }
  }, [state.toasts, store]);

  useEffect(() => {
    const timers = toastTimers.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const suggestions = suggestionsFor(state);
  const acOpen = suggestions.length > 0;
  const modal = state.modal;
  const permission = state.permission;
  const busy = state.live.busy;
  const heavyOverlay = modal !== null || state.palette.open;
  const tooSmall = width < MIN_COLUMNS || height < MIN_ROWS;
  const empty =
    state.transcript.items.length === 0 && !state.live.assistant && state.live.tools.length === 0;

  /**
   * The leaving flow shared by `/new`, `/sessions` and quit: offer to
   * summarize the pending turns (Yes / No, Esc = No), then run the chosen
   * branch. A no-op when there is nothing to summarize.
   */
  const runLeaveFlow = useCallback(async (): Promise<void> => {
    if (!actions.hasPendingSummary()) return;
    const choice = await askModal(store, {
      title: "Summarize this session to memory?",
      options: [{ label: "Yes" }, { label: "No" }],
      escResolvesTo: 1,
      accent: "info",
      hint: "↑↓ select · enter choose · esc no",
    });
    if (choice === 0) await actions.summarizeSession();
    else await actions.skipSummary();
  }, [actions, store]);

  const startNewSession = useCallback(async (): Promise<void> => {
    await runLeaveFlow();
    await actions.newSession();
  }, [actions, runLeaveFlow]);

  const openSessions = useCallback(async (): Promise<void> => {
    const list = actions.listSessions();
    if (list.length === 0) {
      alert("No saved sessions yet.");
      return;
    }
    const picked = await askModal(store, {
      title: "Switch session",
      options: sessionOptions(list),
      escResolvesTo: null,
      accent: "info",
      hint: "↑↓ select · enter choose · esc cancel",
    });
    if (picked === null) return;
    const target = list[picked];
    if (!target) return;
    if (target.current) {
      alert("Already on this session.");
      return;
    }
    await runLeaveFlow();
    await actions.switchSession(target.key);
  }, [actions, alert, runLeaveFlow, store]);

  const openDelete = useCallback(async (): Promise<void> => {
    const list = actions.listSessions();
    if (list.length === 0) {
      alert("No saved sessions yet.");
      return;
    }
    const picked = await askModal(store, {
      title: "Delete session",
      options: sessionOptions(list),
      escResolvesTo: null,
      accent: "warn",
      hint: "↑↓ select · enter choose · esc cancel",
    });
    if (picked === null) return;
    const target = list[picked];
    if (!target) return;
    const confirm = await askModal(store, {
      title: `Delete "${target.title}"?`,
      body: ["This cannot be undone."],
      options: [{ label: "Yes, delete" }, { label: "No" }],
      escResolvesTo: 1,
      selectedIndex: 1, // destructive: default to No
      accent: "warn",
      hint: "↑↓ select · enter choose · esc cancel",
    });
    if (confirm !== 0) return;
    await actions.deleteSession(target.key);
  }, [actions, alert, store]);

  const openModelPicker = useCallback(async (): Promise<void> => {
    const providers = actions.listProviders();
    if (providers.length === 0) {
      alert("No models configured. Add them under providers.<name>.models in your config.json.");
      return;
    }
    const providerIndex = await askModal(store, {
      title: "Select provider",
      options: providers.map((p) => ({
        label: p.label + (p.current ? "  (current)" : ""),
        detail: `${p.modelCount} model${p.modelCount === 1 ? "" : "s"}`,
      })),
      escResolvesTo: null,
      accent: "info",
      hint: "↑↓ select · enter open · esc cancel",
    });
    if (providerIndex === null) return;
    const provider = providers[providerIndex];
    if (!provider) return;
    const models = actions.listModels(provider.name);
    if (models.length === 0) {
      alert(`No models under ${provider.label}.`);
      return;
    }
    setModelPicker({ provider: provider.name, ids: models.map((m) => m.id) });
    const modelIndex = await askModal(store, {
      title: `Select model — ${provider.label}`,
      options: models.map((m) => {
        const name = m.displayName?.trim() || m.id;
        return {
          label: name + (m.current ? "  (current)" : ""),
          ...(m.displayName ? { detail: m.id } : {}),
        };
      }),
      escResolvesTo: null,
      accent: "info",
      hint: "↑↓ select · enter switch · esc cancel",
    });
    setModelPicker(null);
    if (modelIndex === null) return;
    const model = models[modelIndex];
    if (!model) return;
    const result = actions.setModel(provider.name, model.id);
    if (result.ok) {
      store.dispatch({ type: "set-model", model: `${provider.name}/${model.id}` });
    }
  }, [actions, alert, store]);

  const openSettingsModelList = useCallback(
    async (providerName: string, providerLabel: string): Promise<void> => {
      const controller = props.settings.controller;
      const entries = controller.providerModelEntries(providerName);
      const overview = controller.overview();
      const activeProvider = overview.resolvedProvider;
      const rawModel = overview.model;
      const activeModelId = rawModel.includes("/")
        ? rawModel.split("/").slice(1).join("/")
        : rawModel;
      setModelPicker({
        provider: providerName,
        label: providerLabel,
        ids: entries.map((m) => m.id),
      });
      const options: { label: string; detail?: string }[] = entries.map((m) => {
        const name = m.displayName?.trim() || m.id;
        const current = providerName === activeProvider && m.id === activeModelId;
        return {
          label: name + (current ? "  (current)" : ""),
          ...(m.displayName ? { detail: m.id } : {}),
        };
      });
      options.push({ label: "Add model…", detail: "new" });
      const modelIndex = await askModal(store, {
        title: `Select model — ${providerLabel}`,
        options,
        escResolvesTo: null,
        accent: "info",
        hint: "↑↓ select · enter choose · esc cancel",
      });
      setModelPicker(null);
      if (modelIndex === null) return;
      if (modelIndex === entries.length) {
        setModelWizard({
          provider: providerName,
          providerLabel,
          existingId: null,
          returnToList: true,
        });
        return;
      }
      const model = entries[modelIndex];
      if (!model) return;
      const result = actions.setModel(providerName, model.id);
      if (result.ok) {
        store.dispatch({ type: "set-model", model: `${providerName}/${model.id}` });
      }
    },
    [actions, props.settings.controller, store],
  );

  const openSettingsModelManager = useCallback(async (): Promise<void> => {
    const controller = props.settings.controller;
    const activeProvider = controller.overview().resolvedProvider;
    const providers = controller
      .providerList()
      .map((p, index) => ({
        provider: p,
        modelCount: controller.providerModels(p.name).length,
        index,
      }))
      .sort((a, b) => Number(b.modelCount > 0) - Number(a.modelCount > 0) || a.index - b.index)
      .map((entry) => entry.provider);
    const providerIndex = await askModal(store, {
      title: "Select provider",
      options: providers.map((p) => {
        const count = controller.providerModels(p.name).length;
        return {
          label: p.label + (p.name === activeProvider ? "  (current)" : ""),
          detail: `${count} model${count === 1 ? "" : "s"}`,
        };
      }),
      escResolvesTo: null,
      accent: "info",
      hint: "↑↓ select · enter open · esc cancel",
    });
    if (providerIndex === null) return;
    const provider = providers[providerIndex];
    if (!provider) return;
    await openSettingsModelList(provider.name, provider.label);
  }, [openSettingsModelList, props.settings.controller, store]);

  const handleModelWizardDone = useCallback(
    (result: ModelWizardResult): void => {
      const current = modelWizard;
      setModelWizard(null);
      if (!result.saved) return;
      const label = result.input?.displayName?.trim() || result.input?.id || "model";
      store.dispatch({ type: "push-toast", text: `Model saved: ${label}`, tone: "info" });
      if (current?.returnToList) {
        void openSettingsModelList(current.provider, current.providerLabel);
      }
    },
    [modelWizard, openSettingsModelList, store],
  );

  const stopTurn = useCallback((): void => {
    if (!actions.stop()) {
      alert("No active task to stop.");
    }
  }, [actions, alert]);

  const applyEffort = useCallback(
    (effort: ReasoningEffort | null): void => {
      const result = props.settings.controller.setActiveModelReasoningEffort(effort);
      if (!result.ok) {
        alert(result.error, "error");
        return;
      }
      alert(`Reasoning effort: ${effort ?? "none"}`);
    },
    [alert, props.settings.controller],
  );

  const openEffortPicker = useCallback(async (): Promise<void> => {
    const controller = props.settings.controller;
    const current = controller.effectiveReasoningEffort();
    const options: { label: string; value: ReasoningEffort | null }[] = controller
      .activeModelReasoningChoices()
      .map((variant) => ({
        label: variant,
        value: variant === "none" ? null : variant,
      }));
    if (options.length === 0) {
      alert("This model has no reasoning effort variants configured.", "error");
      return;
    }
    const currentIndex = options.findIndex((option) => option.value === current);
    const picked = await askModal(store, {
      title: "Reasoning effort",
      options: options.map((option) => ({
        label: option.label + (option.value === current ? "  (current)" : ""),
      })),
      escResolvesTo: null,
      accent: "info",
      selectedIndex: currentIndex >= 0 ? currentIndex : 0,
      hint: "↑↓ select · enter choose · esc cancel",
    });
    if (picked === null) return;
    const option = options[picked];
    if (!option) return;
    applyEffort(option.value);
  }, [alert, applyEffort, props.settings.controller, store]);

  /**
   * Execute one submitted line: slash commands stay out of the transcript and
   * answer through alerts/modals/views; plain chat lines echo and delegate.
   */
  const executeLine = useCallback(
    (line: string): void => {
      const text = line.trim();
      if (!text) return;
      const command = findCommand(text);

      actions.pushHistory(text);
      store.dispatch({ type: "push-history", line: text });

      // `/effort <level>` sets immediately; bare `/effort` opens the picker.
      const effortArg = /^\/effort\s+(\S+)\s*$/i.exec(text)?.[1]?.toLowerCase();
      if (effortArg !== undefined) {
        if (effortArg === "none" || effortArg === "off") applyEffort(null);
        else if ((REASONING_EFFORTS as readonly string[]).includes(effortArg)) {
          applyEffort(effortArg as ReasoningEffort);
        } else {
          alert(`Unknown reasoning effort. Use ${REASONING_VARIANTS.join(", ")}.`, "error");
        }
        return;
      }

      if (!command) {
        // Unknown slash lines are still command-like (delegated to the router);
        // plain chat messages keep their user echo in the transcript.
        if (!text.startsWith("/")) store.dispatch({ type: "append-user", text });
        void actions.submit(text);
        return;
      }
      if (!command.local) {
        void actions.submit(text);
        return;
      }
      switch (command.id) {
        case "help":
          alert(helpLines().join("\n"));
          break;
        case "status":
          alert(statusLines(actions.status()).join("\n"));
          break;
        case "usage":
          alert(usageLines(actions.usage()).join("\n"));
          break;
        case "stop":
          stopTurn();
          break;
        case "settings":
          store.dispatch({ type: "set-view", view: { kind: "settings" } });
          break;
        case "new":
          void startNewSession();
          break;
        case "sessions":
          void openSessions();
          break;
        case "delete":
          void openDelete();
          break;
        case "model":
          void openModelPicker();
          break;
        case "effort":
          void openEffortPicker();
          break;
      }
    },
    [
      actions,
      alert,
      applyEffort,
      openDelete,
      openEffortPicker,
      openModelPicker,
      openSessions,
      startNewSession,
      stopTurn,
      store,
    ],
  );

  const clearComposer = useCallback((): void => {
    textareaRef.current?.setText("");
    store.dispatch({ type: "set-draft", text: "" });
  }, [store]);

  const submitDraft = useCallback((): void => {
    store.flush();
    const text = (textareaRef.current?.plainText ?? "").trim();
    if (!text) return;
    const command = findCommand(text);
    const current = store.getState();
    // While the agent works, new messages (and non-stop commands) wait in the
    // queue; /stop still goes through immediately.
    if (current.live.busy && command?.id !== "stop") {
      store.dispatch({ type: "enqueue", text });
      clearComposer();
      return;
    }
    clearComposer();
    executeLine(text);
  }, [clearComposer, executeLine, store]);

  const choosePalette = useCallback(
    (index: number): void => {
      const items = filterPalette(store.getState().palette.query);
      const item = items[index];
      if (!item) return;
      store.dispatch({ type: "palette-close" });
      executeLine(item.command);
    },
    [executeLine, store],
  );

  const handleDraft = useCallback(
    (text: string): void => {
      store.dispatch({ type: "set-draft", text });
    },
    [store],
  );

  const quit = useCallback(async (): Promise<void> => {
    if (quittingRef.current) return;
    quittingRef.current = true;
    store.flush();
    try {
      // Summarize-on-leave runs while the UI is still alive.
      await runLeaveFlow();
    } finally {
      props.onExit();
    }
  }, [props, runLeaveFlow, store]);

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

  // Drain the queue once the turn ends and no overlay is in the way.
  useEffect(() => {
    if (state.live.busy || state.modal || state.permission || state.palette.open) return;
    if (state.queue.length === 0) return;
    const next = state.queue[0];
    if (next === undefined) return;
    store.dispatch({ type: "shift-queue" });
    executeLine(next);
  }, [
    state.live.busy,
    state.modal,
    state.permission,
    state.palette.open,
    state.queue,
    executeLine,
    store,
  ]);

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
        answerModal(store, current.modalIndex);
      } else if (key.name === "escape") {
        answerModal(store, spec.escResolvesTo);
      } else if (key.ctrl && key.name === "c") {
        answerModal(store, spec.escResolvesTo);
        void quit();
      } else {
        return;
      }
      key.preventDefault();
      return;
    }

    if (quittingRef.current) return;

    if (key.ctrl && key.name === "c") {
      if (current.permission) answerPermission(store, "no");
      const now = Date.now();
      if (current.quitArmedUntil > now) {
        void quit();
        return;
      }
      if (current.live.busy) actions.stop();
      store.dispatch({ type: "arm-quit", until: now + DOUBLE_CTRL_C_MS });
      return;
    }

    // Non-chat views (settings, onboarding) own their keyboard; only the
    // modal layer above them and Ctrl+C are handled here.
    if (current.view.kind !== "chat") return;

    // Command palette: typing goes to its own input.
    if (current.palette.open) {
      const items = filterPalette(current.palette.query);
      const last = Math.max(0, items.length - 1);
      if (key.name === "escape" || (key.ctrl && key.name === "p")) {
        store.dispatch({ type: "palette-close" });
      } else if (key.name === "up" || key.name === "down") {
        const next = current.palette.index + (key.name === "up" ? -1 : 1);
        store.dispatch({ type: "palette-index", index: Math.min(last, Math.max(0, next)) });
      } else if (key.name === "return" || key.name === "kpenter") {
        choosePalette(Math.min(current.palette.index, last));
      } else {
        return;
      }
      key.preventDefault();
      return;
    }

    if (current.permission) {
      if (key.name === "up") {
        setPermissionIndex((i) => (i - 1 + PERMISSION_OPTION_COUNT) % PERMISSION_OPTION_COUNT);
        key.preventDefault();
        return;
      }
      if (key.name === "down") {
        setPermissionIndex((i) => (i + 1) % PERMISSION_OPTION_COUNT);
        key.preventDefault();
        return;
      }
      if (key.name === "escape") {
        answerPermission(store, "no");
        key.preventDefault();
        return;
      }
      if (key.name === "return" || key.name === "kpenter") {
        // A held Enter must not approve the prompt by accident.
        if (Date.now() - current.permissionAt < PERMISSION_ENTER_GUARD_MS) {
          key.preventDefault();
          return;
        }
        const option = PERMISSION_DECISIONS[permissionIndex];
        if (option) answerPermission(store, option.decision);
        key.preventDefault();
        return;
      }
      // Other keys keep flowing to the composer.
    }

    // Hotkeys (plain Ctrl+letter, no modifiers beyond Ctrl).
    if (key.ctrl && !key.meta && !key.shift) {
      if (key.name === "p") {
        store.dispatch({ type: "palette-open" });
        key.preventDefault();
        return;
      }
      if (key.name === "n") {
        if (!current.live.busy) void startNewSession();
        key.preventDefault();
        return;
      }
      if (key.name === "o") {
        if (!current.live.busy) void openSessions();
        key.preventDefault();
        return;
      }
      if (key.name === ",") {
        store.dispatch({ type: "set-view", view: { kind: "settings" } });
        key.preventDefault();
        return;
      }
      if (key.name === "x") {
        store.dispatch({ type: "drop-queued" });
        key.preventDefault();
        return;
      }
    }

    const open = suggestionsFor(current);

    if (key.name === "escape") {
      if (open.length > 0) {
        store.dispatch({ type: "dismiss-ac", forText: current.draft });
        key.preventDefault();
        return;
      }
      const newest = current.toasts[current.toasts.length - 1];
      if (newest) {
        store.dispatch({ type: "dismiss-toast", id: newest.id });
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
            clearComposer();
            executeLine(picked.slash);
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

  const settingsEnv = useMemo<SettingsEnv>(
    () => ({
      controller: props.settings.controller,
      skillsLoader: props.settings.skillsLoader,
      getSession: props.settings.getSession,
      pickModel: () => openSettingsModelManager(),
      addModel: (providerName) => {
        const label =
          props.settings.controller.providerList().find((p) => p.name === providerName)?.label ??
          providerName;
        setModelWizard({
          provider: providerName,
          providerLabel: label,
          existingId: null,
          returnToList: false,
        });
      },
      editModel: (providerName, modelId) => {
        const label =
          props.settings.controller.providerList().find((p) => p.name === providerName)?.label ??
          providerName;
        setModelWizard({
          provider: providerName,
          providerLabel: label,
          existingId: modelId,
          returnToList: false,
        });
      },
      exit: () => store.dispatch({ type: "set-view", view: { kind: "chat" } }),
      advanced: {
        get: () => advancedPathRef.current,
        set: (path: string) => {
          advancedPathRef.current = path;
        },
      },
    }),
    [openSettingsModelManager, props.settings, store],
  );

  const handleOnboardDone = useCallback(
    (result: OnboardingResult): void => {
      if (result.model) store.dispatch({ type: "set-model", model: result.model });
      store.dispatch({ type: "set-view", view: { kind: "chat" } });
    },
    [store],
  );

  const view = state.view;
  const inChat = view.kind === "chat";
  const viewName =
    view.kind === "onboard"
      ? "onboard"
      : view.kind === "settings"
        ? settingsTitle.length > 0
          ? `settings / ${settingsTitle}`
          : "settings"
        : "chat";

  const chatHints = permission
    ? PERMISSION_HINTS
    : modal
      ? parseHint(modal.spec.hint)
      : state.palette.open
        ? PALETTE_HINTS
        : acOpen
          ? AUTOCOMPLETE_HINTS
          : state.quitArmedUntil > Date.now()
            ? QUIT_ARMED_HINTS
            : busy
              ? state.queue.length > 0
                ? [...BUSY_HINTS, QUEUE_HINT]
                : BUSY_HINTS
              : CHAT_HINTS;
  const hints =
    view.kind === "onboard"
      ? ONBOARD_HINTS
      : view.kind === "settings"
        ? modal
          ? parseHint(modal.spec.hint)
          : SETTINGS_HINTS
        : chatHints;

  const paletteItems = filterPalette(state.palette.query);
  const paletteIndex = Math.min(state.palette.index, Math.max(0, paletteItems.length - 1));
  const modelPreview =
    modelPicker && modal
      ? state.modalIndex < modelPicker.ids.length
        ? `Model: ${modelPicker.provider}/${modelPicker.ids[state.modalIndex] ?? ""}`
        : `Add a new model under ${modelPicker.label ?? modelPicker.provider}`
      : undefined;

  if (tooSmall) {
    return (
      <box width="100%" height="100%" flexDirection="column" backgroundColor={palette.background}>
        <TooSmall width={width} height={height} />
        {inChat ? (
          <Composer
            textareaRef={textareaRef}
            model={state.model}
            reasoningEffort={reasoningEffort}
            displayName={modelDisplayName}
            focused
            onSubmit={submitDraft}
            onDraft={handleDraft}
            draft={state.draft}
          />
        ) : null}
      </box>
    );
  }

  return (
    <box width="100%" height="100%" flexDirection="column" backgroundColor={palette.background}>
      <Header view={viewName} workspace={props.workspace} busySince={state.busySince} />
      {inChat &&
        (empty ? (
          <StartView
            version={props.version}
            model={state.model}
            reasoningEffort={reasoningEffort}
            displayName={modelDisplayName}
            rows={height}
          />
        ) : (
          <Transcript store={store} scrollRef={scrollRef} dimmed={modal !== null} />
        ))}
      {inChat && !state.follow && !empty ? <NewMessagesHint onJump={scrollToBottom} /> : null}
      {inChat && permission ? (
        <PermissionCard
          prompt={permission}
          index={permissionIndex}
          onChoose={(decision) => answerPermission(store, decision)}
        />
      ) : null}
      {view.kind === "settings" ? (
        <SettingsView
          env={settingsEnv}
          store={store}
          modalOpen={modal !== null || modelWizard !== null}
          onTitle={setSettingsTitle}
        />
      ) : null}
      {view.kind === "onboard" ? (
        <OnboardingView controller={props.settings.controller} onDone={handleOnboardDone} />
      ) : null}
      {modal ? (
        <box
          position="absolute"
          left={0}
          top={0}
          width="100%"
          height="100%"
          onMouseDown={(event: OtuiMouseEvent) => {
            event.stopPropagation();
            answerModal(store, modal.spec.escResolvesTo);
          }}
        />
      ) : null}
      {modal ? (
        <Modal
          spec={modal.spec}
          index={state.modalIndex}
          onPick={(index) => answerModal(store, index)}
          onStep={(delta) =>
            store.dispatch({ type: "set-modal-index", index: state.modalIndex + delta })
          }
          preview={modelPreview}
        />
      ) : null}
      {inChat && !modal && state.palette.open ? (
        <PaletteModal
          items={paletteItems}
          index={paletteIndex}
          query={state.palette.query}
          onQuery={(query) => store.dispatch({ type: "palette-query", query })}
          onPick={(index) => choosePalette(index)}
        />
      ) : null}
      {inChat && !modal && !state.palette.open && acOpen ? (
        <Autocomplete
          items={suggestions}
          index={state.acIndex}
          onPick={(index) => {
            const picked = suggestions[index];
            if (picked) replaceDraft(`${picked.slash} `);
          }}
        />
      ) : null}
      {!inChat || heavyOverlay ? null : (
        <Composer
          textareaRef={textareaRef}
          model={state.model}
          reasoningEffort={reasoningEffort}
          displayName={modelDisplayName}
          focused
          onSubmit={submitDraft}
          onDraft={handleDraft}
          draft={state.draft}
          queued={state.queue.length}
          onModelClick={() => {
            if (!busy) void openModelPicker();
          }}
        />
      )}
      <StatusBar hints={hints} />
      {modelWizard ? (
        <ModelWizard
          controller={props.settings.controller}
          providerName={modelWizard.provider}
          providerLabel={modelWizard.providerLabel}
          existing={
            modelWizard.existingId
              ? (props.settings.controller
                  .providerModelEntries(modelWizard.provider)
                  .find((m) => m.id === modelWizard.existingId) ?? null)
              : null
          }
          workspace={props.workspace}
          onDone={handleModelWizardDone}
        />
      ) : null}
      <Toasts
        toasts={state.toasts}
        width={width}
        onDismiss={(id) => store.dispatch({ type: "dismiss-toast", id })}
      />
    </box>
  );
}
