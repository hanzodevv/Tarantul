import { AgentHook } from "../../agent/hook.js";
import type { AgentHookContext, ToolEvent } from "../../agent/hook.js";
import { type ToolCallRequest, responseReasoningText } from "../../providers/base.js";
import { toolCallLabel } from "../render.js";
import type { UiBridge } from "./types.js";

/**
 * Streaming hook that forwards the agent loop's lifecycle to the UI as
 * {@link UiEvent}s. One instance per turn; the UI maps the events to state.
 * Each tool call gets a stable id so its running→done transition updates the
 * right live row. Renderer-agnostic: the OpenTUI app consumes these events.
 */
export class TuiHook extends AgentHook {
  private toolSeq = 0;
  private readonly idFor = new Map<ToolCallRequest, string>();
  /** True once any assistant text has streamed — lets the caller synthesize a
   *  final block for providers that return content without streaming. */
  didStream = false;
  /** True once reasoning streamed in the current iteration (avoid duplicate fallback). */
  private didReasoning = false;

  constructor(
    private readonly bridge: UiBridge,
    private readonly model: string,
  ) {
    super();
  }

  override wantsStreaming(): boolean {
    return true;
  }

  override async beforeIteration(_ctx: AgentHookContext): Promise<void> {
    this.didStream = false;
    this.didReasoning = false;
    this.bridge.emitEvent({ t: "busy", value: true, label: "Thinking…" });
  }

  override async beforeExecuteTools(_ctx: AgentHookContext): Promise<void> {
    this.bridge.emitEvent({ t: "busy", value: true, label: "Working…" });
  }

  override async onReasoning(_ctx: AgentHookContext, delta: string): Promise<void> {
    if (!delta) return;
    this.didReasoning = true;
    this.bridge.emitEvent({ t: "reasoning-delta", text: delta });
  }

  override async onStream(_ctx: AgentHookContext, delta: string): Promise<void> {
    if (delta) {
      if (!this.didStream) {
        this.didStream = true;
        this.bridge.emitEvent({ t: "busy", value: true, label: "Writing…" });
      }
      this.bridge.emitEvent({ t: "assistant-delta", text: delta });
    }
  }

  override async onStreamEnd(ctx: AgentHookContext, opts: { resuming: boolean }): Promise<void> {
    // Providers that return reasoning without streaming deltas still get a
    // thinking block (e.g. non-streaming fallbacks or buffered responses).
    if (!this.didReasoning && ctx.response) {
      const reasoning = responseReasoningText(ctx.response);
      if (reasoning) {
        this.didReasoning = true;
        this.bridge.emitEvent({ t: "reasoning-delta", text: reasoning });
      }
    }
    // A "resuming" stream end is an intermediate turn boundary (the model will
    // call tools and continue), so only the final one closes the block.
    if (!opts.resuming) this.bridge.emitEvent({ t: "assistant-end", model: this.model });
  }

  override async onToolStart(ctx: AgentHookContext, tc: ToolCallRequest): Promise<void> {
    const id = `t${this.toolSeq++}`;
    this.idFor.set(tc, id);
    this.bridge.emitEvent({
      t: "tool-start",
      id,
      label: toolCallLabel(tc.name, tc.arguments),
      name: tc.name,
      group: `iter:${ctx.iteration}`,
    });
    this.bridge.emitEvent({ t: "busy", value: true, label: "Working…" });
  }

  override async onToolEnd(
    _ctx: AgentHookContext,
    tc: ToolCallRequest,
    event: ToolEvent,
  ): Promise<void> {
    const id = this.idFor.get(tc) ?? `t${this.toolSeq}`;
    this.idFor.delete(tc);
    const output = event.output;
    this.bridge.emitEvent({
      t: "tool-end",
      id,
      name: tc.name,
      ok: event.status === "ok",
      detail: event.detail ?? "",
      ...(output !== undefined ? { output } : {}),
    });
  }
}
