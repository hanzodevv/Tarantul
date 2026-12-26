/** Snapshot behind `/status`, assembled by main.ts. */
export interface StatusInfo {
  version: string;
  /** Full model id as configured, e.g. `anthropic/claude-opus-4-5`. */
  model: string;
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

/**
 * Imperative surface main.ts hands to the TUI. The TUI owns the screen and
 * calls back for anything that needs the agent, the session store or the
 * provider; main.ts keeps running turns, persisting sessions and rebuilding
 * providers.
 */
export interface TuiActions {
  /** Runs one submitted line: a chat turn or a command main.ts still owns. */
  submit(line: string): Promise<void>;
  /** Aborts the in-flight turn. Returns false when nothing is running. */
  stop(): boolean;
  /** Persists a submitted line in the shared CLI history file. */
  pushHistory(line: string): void;
  /** Snapshot for `/status`. */
  status(): StatusInfo;
  /** Snapshot for `/usage`. */
  usage(): UsageInfo;
  /** Leaves the TUI and opens the settings menu (legacy path until M3). */
  openSettings(): void;
}
