import type { ReasoningEffort } from "../../config/schema.js";

/** Snapshot behind `/status`, assembled by main.ts. */
export interface StatusInfo {
  version: string;
  /** Full model id as configured, e.g. `anthropic/claude-opus-4-5`. */
  model: string;
  /** Effective reasoning effort for the active model, when set. */
  reasoningEffort?: ReasoningEffort | null;
  /** Display name of the active model, when configured. */
  displayName?: string | null;
  uptimeMs: number;
  /** `default`, or a formatted token count when the model overrides it. */
  contextWindow: string;
  sessionMessages: number;
}

/** Snapshot behind `/usage`, assembled by main.ts. */
export interface UsageInfo {
  calls: number;
  lastModel: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/** One row of the "Switch session" / "Delete session" overlay. */
export interface SessionChoice {
  key: string;
  title: string;
  /** Relative timestamp, e.g. "2h ago". */
  detail: string;
  current: boolean;
}

/** One row of the "Select provider" overlay. */
export interface ProviderChoice {
  name: string;
  label: string;
  modelCount: number;
  current: boolean;
}

/** One row of the "Select model" overlay. */
export interface ModelChoice {
  id: string;
  /** Human-friendly name configured for the model, when present. */
  displayName?: string | null;
  current: boolean;
}

/**
 * Imperative surface main.ts hands to the TUI. The TUI owns the screen and
 * every prompt; main.ts keeps running turns, persisting sessions, the session
 * store, memory consolidation and provider rebuilds.
 */
export interface TuiActions {
  /** Runs one chat line or an unknown slash command on the imperative side. */
  submit(line: string): Promise<void>;
  /** Aborts the in-flight turn. Returns false when nothing is running. */
  stop(): boolean;
  /** Persists a submitted line in the shared CLI history file. */
  pushHistory(line: string): void;
  /** Snapshot for `/status`. */
  status(): StatusInfo;
  /** Snapshot for `/usage`. */
  usage(): UsageInfo;
  /** True when the current session has unconsolidated turns worth summarizing. */
  hasPendingSummary(): boolean;
  /** Consolidate the pending turns into memory, title and persist the session. */
  summarizeSession(): Promise<void>;
  /** Skip consolidation: only the fallback title and save. */
  skipSummary(): Promise<void>;
  /** Skip consolidation and persist the never-summarize flag for this session. */
  neverSummarizeSession(): Promise<void>;
  /** Start a fresh session without a summary prompt. */
  newSession(): Promise<void>;
  listSessions(): SessionChoice[];
  /** Switch to a saved session; the leave flow already ran. */
  switchSession(key: string): Promise<void>;
  /** Delete a saved session; the confirmation already happened. */
  deleteSession(key: string): Promise<void>;
  listProviders(): ProviderChoice[];
  listModels(provider: string): ModelChoice[];
  /** Persist the new active model (rebuilds provider/runner). */
  setModel(provider: string, modelId: string): { ok: boolean; error?: string };
}
