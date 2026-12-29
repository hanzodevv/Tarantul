import { EventEmitter } from "node:events";

/**
 * Renderer-agnostic contract between the imperative agent turn runner and the
 * TUI: the events the agent loop emits and the selector/permission prompt
 * shapes the UI answers.
 */

/** A finalized transcript entry. */
export type TranscriptItem =
  | { id: number; kind: "user"; text: string }
  | { id: number; kind: "thinking"; text: string }
  | { id: number; kind: "assistant"; text: string; model: string; time: string }
  | {
      id: number;
      kind: "tool";
      label: string;
      name: string;
      ok: boolean;
      /** Short one-line summary (used when no full output was captured). */
      detail: string;
      /** Full result text shown when the tool row is expanded. */
      output?: string;
      /** Parallel-batch id; consecutive tool items with the same group collapse into one block. */
      group?: string;
    }
  | { id: number; kind: "notice"; text: string; tone: "info" | "error" };

/** A tool call currently executing (shown live, before it is finalized). */
export interface RunningTool {
  id: string;
  /** `name(arg)` chip; kept as a fallback when the raw tool name is absent. */
  label: string;
  /** Raw tool name, e.g. "memory_search". */
  name: string;
  /** Parallel-batch id shared by tool calls from the same model iteration. */
  group?: string;
}

/** User's answer to a permission prompt. Emitted at the main.ts call site. */
export type PermDecision = "yes" | "no" | "always";

/** A guard-blocked action waiting for the user's answer. */
export interface PermissionPrompt {
  tool: string;
  action: string;
  reason: string;
  /** Raw tool arguments when the guard site had them (diff for write_file/edit_file). */
  args?: Record<string, unknown>;
  resolve: (decision: PermDecision) => void;
}

/** One row in a {@link SelectorSpec} overlay; rows with `header` are non-selectable group labels. */
export interface SelectOption {
  label: string;
  /** Dim inline detail, e.g. a relative timestamp. */
  detail?: string;
  /** Group heading (e.g. provider name) rendered as a label and skipped by navigation. */
  header?: boolean;
}

/**
 * Declarative spec for the generic arrow-key selector overlay, reused by the
 * permission prompt, the summarize-on-leave confirm, and the /sessions picker.
 */
export interface SelectorSpec {
  /** Header line (accent-colored). */
  title: string;
  /** Optional dim context lines under the header. */
  body?: string[];
  options: readonly SelectOption[];
  /** What Esc resolves to: an option index, or null = cancel. */
  escResolvesTo: number | null;
  /** Border/header accent: "warn" = orange (permission), "info" = primary. */
  accent: "warn" | "info";
  /** Footer hint override. */
  hint?: string;
  /** Option highlighted when the overlay opens (default 0). */
  selectedIndex?: number;
}

/** A persisted tool result attached to a replayed assistant turn. */
export interface ReplayTool {
  name: string;
  ok: boolean;
  detail: string;
  output: string;
}

/** One replayed transcript line when resuming a session. */
export interface ReplayEntry {
  role: "user" | "assistant";
  text: string;
  /** Persisted model reasoning for an assistant line, when present. */
  reasoning?: string;
  /** Tool results produced by this assistant turn (replayed as tool rows). */
  tools?: ReplayTool[];
}

/** Events the turn runner pushes to the UI via {@link UiBridge}. */
export type UiEvent =
  | { t: "assistant-delta"; text: string }
  | { t: "reasoning-delta"; text: string }
  | { t: "assistant-end"; model: string }
  | { t: "tool-start"; id: string; label: string; name?: string; group?: string }
  | {
      t: "tool-end";
      id: string;
      ok: boolean;
      detail: string;
      output?: string;
      name?: string;
    }
  | { t: "notice"; text: string; tone: "info" | "error" }
  /** Transient command/action message shown as a toast, never in the transcript. */
  | { t: "alert"; text: string; tone: "info" | "error" }
  | { t: "busy"; value: boolean; label?: string }
  | { t: "select"; spec: SelectorSpec; resolve: (index: number | null) => void }
  | { t: "permission"; prompt: PermissionPrompt }
  | { t: "replay"; entries: ReplayEntry[] }
  | { t: "clear" };

/**
 * Thin event bus between the imperative agent loop (which emits UiEvents from
 * the streaming hook / permission callback) and the UI (which subscribes and
 * maps them to state). Kept outside React so it survives remounts.
 */
export class UiBridge extends EventEmitter {
  emitEvent(e: UiEvent): void {
    this.emit("ui", e);
  }

  onEvent(listener: (e: UiEvent) => void): () => void {
    this.on("ui", listener);
    return () => this.off("ui", listener);
  }
}
