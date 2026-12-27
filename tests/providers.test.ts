/**
 * Tests for provider utility functions.
 * Covers sanitizeEmptyContent, sanitizeRequestMessages, stripImageContent.
 */

import { describe, expect, it } from "bun:test";
import { AgentHook } from "../src/agent/hook.js";
import type { AgentHookContext } from "../src/agent/hook.js";
import { AgentRunner } from "../src/agent/runner.js";
import { Tool } from "../src/agent/tools/base.js";
import { ToolRegistry } from "../src/agent/tools/registry.js";
import {
  LLMProvider,
  responseReasoningText,
  sanitizeEmptyContent,
  sanitizeRequestMessages,
  stripImageContent,
  toolCallToOpenAI,
} from "../src/providers/base.js";
import type { ChatOptions, ChatStreamOptions, LLMResponse } from "../src/providers/base.js";
import type { LLMProvider as LLMProviderType } from "../src/providers/base.js";
import {
  DEFAULT_OPENROUTER_HEADERS,
  OpenAICompatProvider,
} from "../src/providers/openai_compat.js";
import { buildAssistantMessage } from "../src/utils/runtime.js";

// ---------------------------------------------------------------------------
// sanitizeEmptyContent
// ---------------------------------------------------------------------------

describe("sanitizeEmptyContent", () => {
  it("passes through non-empty string content unchanged", () => {
    const msgs = [{ role: "user", content: "Hello" }];
    const result = sanitizeEmptyContent(msgs);
    expect(result[0]!["content"]).toBe("Hello");
  });

  it("replaces empty string content with (empty) for user messages", () => {
    const msgs = [{ role: "user", content: "" }];
    const result = sanitizeEmptyContent(msgs);
    expect(result[0]!["content"]).toBe("(empty)");
  });

  it("replaces empty string with null for assistant with tool_calls", () => {
    const msgs = [{ role: "assistant", content: "", tool_calls: [{ id: "c1" }] }];
    const result = sanitizeEmptyContent(msgs);
    expect(result[0]!["content"]).toBeNull();
  });

  it("replaces empty string with (empty) for assistant without tool_calls", () => {
    const msgs = [{ role: "assistant", content: "" }];
    const result = sanitizeEmptyContent(msgs);
    expect(result[0]!["content"]).toBe("(empty)");
  });

  it("removes empty text blocks from array content", () => {
    const msgs = [
      {
        role: "assistant",
        content: [
          { type: "text", text: "" },
          { type: "text", text: "actual content" },
        ],
      },
    ];
    const result = sanitizeEmptyContent(msgs);
    const content = result[0]!["content"] as unknown[];
    expect(content).toHaveLength(1);
    expect((content[0] as Record<string, unknown>)["text"]).toBe("actual content");
  });

  it("removes _meta from blocks in array content", () => {
    const msgs = [
      {
        role: "user",
        content: [
          { type: "image_url", image_url: { url: "data:..." }, _meta: { path: "/tmp/img.png" } },
        ],
      },
    ];
    const result = sanitizeEmptyContent(msgs);
    const block = (result[0]!["content"] as unknown[])[0] as Record<string, unknown>;
    expect("_meta" in block).toBe(false);
    expect(block["type"]).toBe("image_url");
  });

  it("collapses all-empty array content to (empty) for user", () => {
    const msgs = [
      {
        role: "user",
        content: [{ type: "text", text: "" }],
      },
    ];
    const result = sanitizeEmptyContent(msgs);
    expect(result[0]!["content"]).toBe("(empty)");
  });

  it("collapses all-empty array content to null for assistant with tool_calls", () => {
    const msgs = [
      {
        role: "assistant",
        content: [{ type: "text", text: "" }],
        tool_calls: [{ id: "c1" }],
      },
    ];
    const result = sanitizeEmptyContent(msgs);
    expect(result[0]!["content"]).toBeNull();
  });

  it("wraps single object content in array", () => {
    const msgs = [
      {
        role: "user",
        content: { type: "text", text: "hi" } as unknown as string,
      },
    ];
    const result = sanitizeEmptyContent(msgs);
    expect(Array.isArray(result[0]!["content"])).toBe(true);
  });

  it("passes through null content unchanged", () => {
    const msgs = [{ role: "assistant", content: null as unknown as string }];
    const result = sanitizeEmptyContent(msgs);
    expect(result[0]!["content"]).toBeNull();
  });

  it("keeps input_text and output_text empty blocks as removed", () => {
    const msgs = [
      {
        role: "assistant",
        content: [
          { type: "input_text", text: "" },
          { type: "output_text", text: "" },
          { type: "text", text: "real" },
        ],
      },
    ];
    const result = sanitizeEmptyContent(msgs);
    const content = result[0]!["content"] as unknown[];
    expect(content).toHaveLength(1);
    expect((content[0] as Record<string, unknown>)["text"]).toBe("real");
  });
});

// ---------------------------------------------------------------------------
// sanitizeRequestMessages
// ---------------------------------------------------------------------------

describe("sanitizeRequestMessages", () => {
  it("removes extra keys not in allowed set", () => {
    const msgs = [
      {
        role: "user",
        content: "Hello",
        timestamp: "2024-01-01",
        custom_field: "value",
      },
    ];
    const result = sanitizeRequestMessages(msgs);
    expect("timestamp" in result[0]!).toBe(false);
    expect("custom_field" in result[0]!).toBe(false);
    expect(result[0]!["role"]).toBe("user");
    expect(result[0]!["content"]).toBe("Hello");
  });

  it("preserves allowed keys: role, content, tool_calls, tool_call_id, name", () => {
    const tc = [{ id: "c1", type: "function" }];
    const msgs = [
      {
        role: "assistant",
        content: null,
        tool_calls: tc,
        name: "bot",
        extra: "remove",
      },
    ];
    const result = sanitizeRequestMessages(msgs);
    expect(result[0]!["tool_calls"]).toEqual(tc);
    expect(result[0]!["name"]).toBe("bot");
    expect("extra" in result[0]!).toBe(false);
  });

  it("adds null content for assistant messages missing content", () => {
    const msgs = [{ role: "assistant", tool_calls: [{ id: "c1" }] }];
    const result = sanitizeRequestMessages(msgs);
    expect("content" in result[0]!).toBe(true);
    expect(result[0]!["content"]).toBeNull();
  });

  it("does not add null content for non-assistant messages missing content", () => {
    const msgs = [{ role: "user" }];
    const result = sanitizeRequestMessages(msgs);
    expect("content" in result[0]!).toBe(false);
  });

  it("accepts custom allowed keys set", () => {
    const msgs = [{ role: "user", content: "hi", custom: "keep" }];
    const result = sanitizeRequestMessages(msgs, new Set(["role", "content", "custom"]));
    expect(result[0]!["custom"]).toBe("keep");
  });

  it("handles empty messages array", () => {
    expect(sanitizeRequestMessages([])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// stripImageContent
// ---------------------------------------------------------------------------

describe("stripImageContent", () => {
  it("returns null when no images present", () => {
    const msgs = [{ role: "user", content: "hello" }];
    expect(stripImageContent(msgs)).toBeNull();
  });

  it("returns null when content is string (no array)", () => {
    const msgs = [{ role: "user", content: "text only" }];
    expect(stripImageContent(msgs)).toBeNull();
  });

  it("replaces image_url blocks with text placeholder", () => {
    const msgs = [
      {
        role: "user",
        content: [
          { type: "text", text: "Look at this:" },
          { type: "image_url", image_url: { url: "data:image/png;base64,abc" } },
        ],
      },
    ];
    const result = stripImageContent(msgs);
    expect(result).not.toBeNull();
    const content = result![0]!["content"] as unknown[];
    const imageBlock = content[1] as Record<string, unknown>;
    expect(imageBlock["type"]).toBe("text");
    expect(String(imageBlock["text"])).toContain("[image");
  });

  it("uses _meta.path in placeholder when available", () => {
    const msgs = [
      {
        role: "user",
        content: [
          { type: "image_url", image_url: { url: "data:..." }, _meta: { path: "/tmp/photo.png" } },
        ],
      },
    ];
    const result = stripImageContent(msgs);
    expect(result).not.toBeNull();
    const block = (result![0]!["content"] as unknown[])[0] as Record<string, unknown>;
    expect(String(block["text"])).toContain("/tmp/photo.png");
  });

  it("uses [image omitted] when no _meta.path", () => {
    const msgs = [
      {
        role: "user",
        content: [{ type: "image_url", image_url: { url: "data:..." } }],
      },
    ];
    const result = stripImageContent(msgs);
    expect(result).not.toBeNull();
    const block = (result![0]!["content"] as unknown[])[0] as Record<string, unknown>;
    expect(String(block["text"])).toContain("[image omitted]");
  });

  it("preserves non-image blocks unchanged", () => {
    const msgs = [
      {
        role: "user",
        content: [
          { type: "text", text: "intro" },
          { type: "image_url", image_url: { url: "data:..." } },
          { type: "text", text: "outro" },
        ],
      },
    ];
    const result = stripImageContent(msgs);
    expect(result).not.toBeNull();
    const content = result![0]!["content"] as unknown[];
    expect(content).toHaveLength(3);
    expect((content[0] as Record<string, unknown>)["text"]).toBe("intro");
    expect((content[2] as Record<string, unknown>)["text"]).toBe("outro");
  });

  it("handles messages without array content alongside messages with images", () => {
    const msgs = [
      { role: "system", content: "system prompt" },
      {
        role: "user",
        content: [{ type: "image_url", image_url: { url: "data:..." } }],
      },
    ];
    const result = stripImageContent(msgs);
    expect(result).not.toBeNull();
    expect(result![0]!["content"]).toBe("system prompt"); // unchanged
  });
});

// ---------------------------------------------------------------------------
// LLMProvider.chatWithRetry — abort short-circuit
// ---------------------------------------------------------------------------

class CountingProvider extends LLMProvider {
  calls = 0;
  getDefaultModel(): string {
    return "mock-model";
  }
  async chat(_opts: ChatOptions): Promise<LLMResponse> {
    this.calls++;
    return { content: "hi", toolCalls: [], finishReason: "stop", usage: {} };
  }
}

describe("LLMProvider.chatWithRetry", () => {
  it("returns a cancelled response without calling chat() when the signal is already aborted", async () => {
    const provider = new CountingProvider();
    const controller = new AbortController();
    controller.abort();

    const result = await provider.chatWithRetry({
      messages: [{ role: "user", content: "hi" }],
      signal: controller.signal,
    });

    expect(result.finishReason).toBe("cancelled");
    expect(provider.calls).toBe(0);
  });

  it("calls chat() normally when no signal is passed", async () => {
    const provider = new CountingProvider();
    const result = await provider.chatWithRetry({ messages: [{ role: "user", content: "hi" }] });

    expect(result.finishReason).toBe("stop");
    expect(provider.calls).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// toolCallToOpenAI — extra_content round-trip (Gemini thought_signature)
// ---------------------------------------------------------------------------

describe("toolCallToOpenAI — extra_content round-trip", () => {
  it("emits extra_content when set on the request", () => {
    const out = toolCallToOpenAI({
      id: "call_1",
      name: "web_search",
      arguments: { query: "x" },
      extraContent: { google: { thought_signature: "abc123" } },
    });
    expect(out["extra_content"]).toEqual({ google: { thought_signature: "abc123" } });
    expect((out["function"] as Record<string, unknown>)["name"]).toBe("web_search");
  });

  it("omits extra_content when not set", () => {
    const out = toolCallToOpenAI({ id: "call_1", name: "f", arguments: {} });
    expect("extra_content" in out).toBe(false);
  });

  it("emits provider_specific_fields and function provider_specific_fields", () => {
    const out = toolCallToOpenAI({
      id: "call_1",
      name: "f",
      arguments: {},
      providerSpecificFields: { trace: "x" },
      functionProviderSpecificFields: { region: "us" },
    });
    expect(out["provider_specific_fields"]).toEqual({ trace: "x" });
    expect((out["function"] as Record<string, unknown>)["provider_specific_fields"]).toEqual({
      region: "us",
    });
  });
});

describe("Assistant message with thought_signature survives buildAssistantMessage", () => {
  it("keeps extra_content on the inner tool_calls object", () => {
    const tc = toolCallToOpenAI({
      id: "call_1",
      name: "web_search",
      arguments: { query: "Rux" },
      extraContent: { google: { thought_signature: "deadbeef" } },
    });
    const msg = buildAssistantMessage(null, { toolCalls: [tc] });
    const tcs = msg["tool_calls"] as Array<Record<string, unknown>>;
    expect(tcs[0]!["extra_content"]).toEqual({ google: { thought_signature: "deadbeef" } });
  });
});

describe("AgentRunner — thought_signature round-trip via mock provider", () => {
  it("echoes the tool_call's extra_content back to the second provider call", async () => {
    const seenToolCalls: Array<unknown> = [];
    let callCount = 0;
    class CaptureProvider {
      readonly generation = { temperature: 0.7, maxTokens: 4096, reasoningEffort: null };
      getDefaultModel() {
        return "mock-gemini";
      }
      async chat(opts: ChatOptions): Promise<LLMResponse> {
        callCount++;
        if (callCount === 1) {
          return {
            content: null,
            toolCalls: [
              {
                id: "call_42",
                name: "noop",
                arguments: { x: 1 },
                extraContent: { google: { thought_signature: "SIG_42" } },
              },
            ],
            finishReason: "tool_calls",
            usage: {},
          };
        }
        for (const m of opts.messages) {
          if (m["role"] === "assistant") {
            const tcs = m["tool_calls"] as Array<Record<string, unknown>> | undefined;
            if (tcs) seenToolCalls.push(...tcs);
          }
        }
        return { content: "done", toolCalls: [], finishReason: "stop", usage: {} };
      }
      chatWithRetry(opts: ChatOptions) {
        return this.chat(opts);
      }
      chatStreamWithRetry(opts: ChatOptions) {
        return this.chat(opts);
      }
    }
    const { Tool } = await import("../src/agent/tools/base.js");
    class Noop extends Tool {
      readonly name = "noop";
      readonly description = "noop";
      readonly parameters = { type: "object", properties: { x: { type: "number" } } };
      async execute() {
        return "ok";
      }
    }
    const registry = new ToolRegistry();
    registry.register(new Noop());
    const runner = new AgentRunner(new CaptureProvider() as unknown as LLMProviderType);
    await runner.run({
      initialMessages: [{ role: "user", content: "go" }],
      tools: registry,
      model: "mock-gemini",
      maxIterations: 3,
      maxToolResultChars: 4000,
    });
    expect(seenToolCalls).toHaveLength(1);
    const tc = seenToolCalls[0] as Record<string, unknown>;
    expect(tc["id"]).toBe("call_42");
    expect(tc["extra_content"]).toEqual({ google: { thought_signature: "SIG_42" } });
  });
});

describe("reasoning streaming", () => {
  it("extracts reasoning text from reasoningContent or Anthropic thinking blocks", () => {
    const base: LLMResponse = { content: "a", toolCalls: [], finishReason: "stop", usage: {} };
    expect(responseReasoningText(base)).toBeNull();
    expect(responseReasoningText({ ...base, reasoningContent: "thought" })).toBe("thought");
    expect(
      responseReasoningText({
        ...base,
        thinkingBlocks: [
          { type: "thinking", thinking: "first" },
          { type: "redacted_thinking", data: "?" },
          { type: "thinking", thinking: "second" },
        ],
      }),
    ).toBe("first\n\nsecond");
    expect(
      responseReasoningText({
        ...base,
        reasoningDetails: [
          { type: "reasoning.text", text: "detail one" },
          { type: "reasoning.summary", summary: "summary two" },
        ],
      }),
    ).toBe("detail one\n\nsummary two");
  });

  it("base chatStream emits reasoning before content", async () => {
    class ReasoningProvider extends LLMProvider {
      getDefaultModel(): string {
        return "m";
      }
      async chat(_opts: ChatOptions): Promise<LLMResponse> {
        return {
          content: "answer",
          toolCalls: [],
          finishReason: "stop",
          usage: {},
          reasoningContent: "thought",
        };
      }
    }
    const events: string[] = [];
    await new ReasoningProvider().chatStream({
      messages: [],
      onReasoningDelta: async (delta: string) => {
        events.push(`r:${delta}`);
      },
      onContentDelta: async (delta: string) => {
        events.push(`c:${delta}`);
      },
    });
    expect(events).toEqual(["r:thought", "c:answer"]);
  });

  it("AgentRunner forwards provider reasoning deltas to hook.onReasoning", async () => {
    class StreamProvider extends LLMProvider {
      getDefaultModel(): string {
        return "m";
      }
      async chat(_opts: ChatOptions): Promise<LLMResponse> {
        return { content: "answer", toolCalls: [], finishReason: "stop", usage: {} };
      }
      override async chatStream(opts: ChatStreamOptions): Promise<LLMResponse> {
        await opts.onReasoningDelta?.("think");
        await opts.onContentDelta?.("answer");
        return {
          content: "answer",
          toolCalls: [],
          finishReason: "stop",
          usage: {},
          reasoningContent: "think",
        };
      }
    }
    class CaptureHook extends AgentHook {
      readonly seen: string[] = [];
      override wantsStreaming(): boolean {
        return true;
      }
      override async onReasoning(_ctx: AgentHookContext, delta: string): Promise<void> {
        this.seen.push(`r:${delta}`);
      }
      override async onStream(_ctx: AgentHookContext, delta: string): Promise<void> {
        this.seen.push(`c:${delta}`);
      }
    }
    const hook = new CaptureHook();
    const runner = new AgentRunner(new StreamProvider());
    await runner.run({
      initialMessages: [{ role: "user", content: "hi" }],
      tools: new ToolRegistry(),
      model: "m",
      maxIterations: 3,
      maxToolResultChars: 4000,
      reasoningEffort: "medium",
      hook,
    });
    expect(hook.seen).toEqual(["r:think", "c:answer"]);
  });
});

type FakeCreate = (body: Record<string, unknown>, opts?: unknown) => Promise<unknown>;

function compatProvider(apiBase: string): OpenAICompatProvider {
  return new OpenAICompatProvider({ apiKey: "test-key", apiBase });
}

function setCompletionsCreate(provider: OpenAICompatProvider, create: FakeCreate): void {
  const holder = provider as unknown as {
    client: { chat: { completions: { create: FakeCreate } } };
  };
  holder.client.chat.completions.create = create;
}

function sanitizeFor(
  provider: OpenAICompatProvider,
  messages: Record<string, unknown>[],
): Record<string, unknown>[] {
  const holder = provider as unknown as {
    sanitizeMessages: (msgs: Record<string, unknown>[]) => Record<string, unknown>[];
  };
  return holder.sanitizeMessages(messages);
}

describe("OpenAI-compatible provider — reasoning metadata and attribution", () => {
  it("uses the configured OpenRouter attribution headers", () => {
    expect(DEFAULT_OPENROUTER_HEADERS).toEqual({
      "HTTP-Referer": "https://tarantull.uz",
      "X-OpenRouter-Title": "Tarantul",
      "X-OpenRouter-Categories": "cli-agent,personal-agent",
    });
  });

  it("keeps reasoning metadata for reasoning providers and strips it for strict OpenAI", () => {
    const sample = [
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "exec", arguments: "{}" },
            extra_content: { google: { thought_signature: "tc-sig" } },
          },
        ],
        reasoning_content: "thought",
        reasoning: "plain",
        reasoning_details: [{ type: "reasoning.text", text: "step", id: "r1" }],
        thought_signature: "sig",
        extra_content: { google: { thought_signature: "msg-sig" } },
        custom: "drop-me",
      },
    ];

    const kept = sanitizeFor(compatProvider("https://api.deepseek.com"), sample);
    expect(kept[0]).toMatchObject({
      reasoning_content: "thought",
      reasoning: "plain",
      reasoning_details: [{ type: "reasoning.text", text: "step", id: "r1" }],
      thought_signature: "sig",
      extra_content: { google: { thought_signature: "msg-sig" } },
    });
    expect("custom" in kept[0]!).toBe(false);
    const keptTcs = kept[0]?.["tool_calls"] as Array<Record<string, unknown>>;
    expect(keptTcs[0]?.["extra_content"]).toEqual({ google: { thought_signature: "tc-sig" } });

    const strict = sanitizeFor(compatProvider("https://api.openai.com/v1"), sample);
    expect("reasoning_content" in strict[0]!).toBe(false);
    expect("reasoning" in strict[0]!).toBe(false);
    expect("reasoning_details" in strict[0]!).toBe(false);
    expect("thought_signature" in strict[0]!).toBe(false);
    expect("extra_content" in strict[0]!).toBe(false);
    expect("custom" in strict[0]!).toBe(false);
  });

  it("captures reasoning_details and provider fields from non-streaming responses", async () => {
    const provider = compatProvider("https://openrouter.ai/api/v1");
    setCompletionsCreate(provider, async () => ({
      choices: [
        {
          message: {
            role: "assistant",
            content: "hi",
            reasoning: "think",
            reasoning_details: [
              { type: "reasoning.text", text: "step", signature: "s1", id: "r1", index: 0 },
            ],
            thought_signature: "sig-top",
            extra_content: { google: { thought_signature: "sig-msg" } },
          },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
    }));
    const resp = await provider.chat({ messages: [] });
    expect(resp.reasoningContent).toBe("think");
    expect(resp.reasoningDetails).toEqual([
      { type: "reasoning.text", text: "step", signature: "s1", id: "r1", index: 0 },
    ]);
    expect(resp.providerFields).toEqual({
      thought_signature: "sig-top",
      extra_content: { google: { thought_signature: "sig-msg" } },
    });
  });

  it("merges streamed reasoning_details fragments and preserves extras on the assistant message", async () => {
    const provider = compatProvider("https://openrouter.ai/api/v1");
    const chunks: Record<string, unknown>[] = [
      {
        choices: [
          {
            delta: {
              reasoning_details: [{ type: "reasoning.text", text: "st", id: "r1", index: 0 }],
            },
            finish_reason: null,
          },
        ],
      },
      {
        choices: [
          {
            delta: {
              reasoning_details: [
                { type: "reasoning.text", text: "ep", id: "r1", index: 0 },
                {
                  type: "reasoning.encrypted",
                  data: "DATA",
                  format: "google-gemini-v1",
                  id: "r2",
                  index: 1,
                },
              ],
            },
            finish_reason: null,
          },
        ],
      },
      {
        choices: [
          {
            delta: { content: "hi", thought_signature: "sig-stream" },
            finish_reason: "stop",
          },
        ],
      },
      { choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
    ];
    setCompletionsCreate(provider, async () => ({
      [Symbol.asyncIterator]: async function* () {
        for (const chunk of chunks) yield chunk;
      },
    }));
    const reasoningDeltas: string[] = [];
    const contentDeltas: string[] = [];
    const resp = await provider.chatStream({
      messages: [],
      onReasoningDelta: async (delta: string) => {
        reasoningDeltas.push(delta);
      },
      onContentDelta: async (delta: string) => {
        contentDeltas.push(delta);
      },
    });
    expect(reasoningDeltas).toEqual(["st", "ep"]);
    expect(contentDeltas).toEqual(["hi"]);
    expect(resp.reasoningDetails).toEqual([
      { type: "reasoning.text", text: "step", id: "r1", index: 0 },
      {
        type: "reasoning.encrypted",
        data: "DATA",
        format: "google-gemini-v1",
        id: "r2",
        index: 1,
      },
    ]);
    expect(resp.providerFields).toEqual({ thought_signature: "sig-stream" });

    const msg = buildAssistantMessage("hi", {
      reasoningDetails: resp.reasoningDetails ?? null,
      providerFields: resp.providerFields ?? null,
    });
    expect(msg["reasoning_details"]).toEqual(resp.reasoningDetails);
    expect(msg["thought_signature"]).toBe("sig-stream");
    expect(msg["content"]).toBe("hi");
  });

  it("AgentRunner keeps reasoning_details and provider fields on the tool-call assistant message", async () => {
    let callCount = 0;
    let capturedAssistant: Record<string, unknown> | undefined;
    class LoopProvider extends LLMProvider {
      getDefaultModel(): string {
        return "gemini-test";
      }
      async chat(opts: ChatOptions): Promise<LLMResponse> {
        callCount++;
        if (callCount === 1) {
          return {
            content: null,
            toolCalls: [{ id: "c1", name: "noop", arguments: { x: 1 } }],
            finishReason: "tool_calls",
            usage: {},
            reasoningDetails: [
              {
                type: "reasoning.encrypted",
                data: "encrypted-thought",
                format: "google-gemini-v1",
                id: "r1",
                index: 0,
              },
            ],
            providerFields: { thought_signature: "msg-sig" },
          };
        }
        for (const message of opts.messages) {
          if (message["role"] === "assistant" && Array.isArray(message["tool_calls"])) {
            capturedAssistant = message;
          }
        }
        return { content: "done", toolCalls: [], finishReason: "stop", usage: {} };
      }
    }
    class Noop extends Tool {
      readonly name = "noop";
      readonly description = "noop";
      readonly parameters = { type: "object", properties: { x: { type: "number" } } };
      async execute(): Promise<string> {
        return "ok";
      }
    }
    const registry = new ToolRegistry();
    registry.register(new Noop());
    const runner = new AgentRunner(new LoopProvider());
    await runner.run({
      initialMessages: [{ role: "user", content: "go" }],
      tools: registry,
      model: "gemini-test",
      maxIterations: 3,
      maxToolResultChars: 4000,
    });
    expect(callCount).toBe(2);
    expect(capturedAssistant?.["reasoning_details"]).toEqual([
      {
        type: "reasoning.encrypted",
        data: "encrypted-thought",
        format: "google-gemini-v1",
        id: "r1",
        index: 0,
      },
    ]);
    expect(capturedAssistant?.["thought_signature"]).toBe("msg-sig");
  });
});
