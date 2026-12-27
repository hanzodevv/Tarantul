import OpenAI from "openai";
import { createHash, randomBytes } from "node:crypto";
import type { ChatOptions, ChatStreamOptions, LLMResponse, ToolCallRequest } from "./base.js";
import { LLMProvider, sanitizeEmptyContent, sanitizeRequestMessages } from "./base.js";
import type { ProviderSpec } from "./registry.js";

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const BASE_MSG_KEYS = ["role", "content", "tool_calls", "tool_call_id", "name"] as const;
const REASONING_MSG_KEYS = [
  "reasoning",
  "reasoning_content",
  "reasoning_details",
  "extra_content",
  "provider_specific_fields",
  "thought_signature",
] as const;
const REASONING_DETAIL_STRING_FIELDS = ["text", "summary", "data"] as const;
const MESSAGE_PROVIDER_EXTRA_KEYS = ["thought_signature", "extra_content"] as const;

export const DEFAULT_OPENROUTER_HEADERS: Record<string, string> = {
  "HTTP-Referer": "https://tarantull.uz",
  "X-OpenRouter-Title": "Tarantul",
  "X-OpenRouter-Categories": "cli-agent,personal-agent",
};

/**
 * Message keys are kept provider-aware: gateways and reasoning models need
 * their reasoning metadata replayed, while strict OpenAI-style APIs reject it.
 */
function allowedMessageKeys(spec: ProviderSpec | null, apiBase: string | null): Set<string> {
  const keys = new Set<string>(BASE_MSG_KEYS);
  const name = spec?.name ?? "";
  const base = (apiBase ?? "").toLowerCase();
  const supportsReasoningReplay =
    Boolean(spec?.isGateway) ||
    name === "openrouter" ||
    name === "deepseek" ||
    name === "minimax" ||
    name === "gemini" ||
    base.includes("openrouter") ||
    base.includes("deepseek") ||
    base.includes("minimax") ||
    base.includes("generativelanguage.googleapis.com");
  if (supportsReasoningReplay) {
    for (const key of REASONING_MSG_KEYS) keys.add(key);
  }
  return keys;
}

function mergeReasoningDetail(
  details: Map<string, Record<string, unknown>>,
  raw: unknown,
  fallbackIndex: number,
): void {
  if (typeof raw !== "object" || raw === null) return;
  const item = raw as Record<string, unknown>;
  const type = typeof item["type"] === "string" ? item["type"] : "reasoning";
  const id = typeof item["id"] === "string" && item["id"].length > 0 ? item["id"] : null;
  const index = typeof item["index"] === "number" ? item["index"] : fallbackIndex;
  const key = id ?? `${type}:${index}`;
  const existing = details.get(key);
  if (!existing) {
    details.set(key, { ...item });
    return;
  }
  for (const field of REASONING_DETAIL_STRING_FIELDS) {
    const fragment = item[field];
    if (typeof fragment === "string" && fragment.length > 0) {
      const previous = typeof existing[field] === "string" ? existing[field] : "";
      existing[field] = previous + fragment;
    }
  }
  if (item["signature"] !== undefined && item["signature"] !== null) {
    existing["signature"] = item["signature"];
  }
  if (item["format"] !== undefined && existing["format"] === undefined) {
    existing["format"] = item["format"];
  }
}

function reasoningDetailTextFragment(item: Record<string, unknown>): string {
  if (typeof item["text"] === "string") return item["text"];
  if (typeof item["summary"] === "string") return item["summary"];
  return "";
}

function collectProviderFields(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
): void {
  for (const key of MESSAGE_PROVIDER_EXTRA_KEYS) {
    const value = source[key];
    if (value !== undefined && value !== null) target[key] = value;
  }
}

function shortToolId(): string {
  const bytes = randomBytes(9);
  return Array.from(bytes, (b) => ALNUM[b % ALNUM.length]).join("");
}

function normalizeToolCallId(id: unknown): unknown {
  if (typeof id !== "string") return id;
  return id;
}

function usesOpenrouterAttribution(spec: ProviderSpec | null, apiBase: string | null): boolean {
  if (spec?.name === "openrouter") return true;
  return Boolean(apiBase && apiBase.toLowerCase().includes("openrouter"));
}

// ---------------------------------------------------------------------------
// Cache control injection
// ---------------------------------------------------------------------------

function markContent(msg: Record<string, unknown>): Record<string, unknown> {
  const marker = { type: "ephemeral" };
  const content = msg["content"];
  if (typeof content === "string") {
    return { ...msg, content: [{ type: "text", text: content, cache_control: marker }] };
  }
  if (Array.isArray(content) && content.length > 0) {
    const nc = [...(content as Record<string, unknown>[])];
    nc[nc.length - 1] = { ...nc[nc.length - 1]!, cache_control: marker };
    return { ...msg, content: nc };
  }
  return msg;
}

function applyCacheControl(
  messages: Record<string, unknown>[],
  tools: Record<string, unknown>[] | null | undefined,
): { messages: Record<string, unknown>[]; tools: Record<string, unknown>[] | null } {
  // Only copy the array when we actually have slots to modify
  const markSystem = messages.length > 0 && messages[0]?.["role"] === "system";
  const markPenultimate = messages.length >= 3;
  let newMessages = messages;
  if (markSystem || markPenultimate) {
    newMessages = messages.slice(); // single shallow copy
    if (markSystem) newMessages[0] = markContent(newMessages[0]!);
    if (markPenultimate) {
      const idx = newMessages.length - 2;
      newMessages[idx] = markContent(newMessages[idx]!);
    }
  }

  let newTools: Record<string, unknown>[] | null = tools ?? null;
  if (tools && tools.length > 0) {
    const patched = { ...tools[tools.length - 1]!, cache_control: { type: "ephemeral" } };
    newTools = tools.length === 1 ? [patched] : [...tools.slice(0, -1), patched];
  }
  return { messages: newMessages, tools: newTools };
}

// ---------------------------------------------------------------------------
// Response parsing
// ---------------------------------------------------------------------------

function extractTextContent(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      if (typeof item === "object" && item !== null) {
        const text = (item as Record<string, unknown>)["text"];
        if (typeof text === "string") {
          parts.push(text);
          continue;
        }
      }
      if (typeof item === "string") parts.push(item);
    }
    return parts.join("") || null;
  }
  return String(value);
}

function getNestedInt(obj: unknown, path: string[]): number {
  let current = obj;
  for (const segment of path) {
    if (current == null) return 0;
    if (typeof current === "object") {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return 0;
    }
  }
  return current != null ? parseInt(String(current)) || 0 : 0;
}

function extractUsage(response: unknown): Record<string, number> {
  const resp = response as Record<string, unknown>;
  const usageObj = resp?.["usage"];
  if (!usageObj || typeof usageObj !== "object") return {};

  const u = usageObj as Record<string, unknown>;
  const result: Record<string, number> = {
    prompt_tokens: parseInt(String(u["prompt_tokens"] ?? 0)) || 0,
    completion_tokens: parseInt(String(u["completion_tokens"] ?? 0)) || 0,
    total_tokens: parseInt(String(u["total_tokens"] ?? 0)) || 0,
  };

  // Normalize cached_tokens
  const cachedPaths = [
    ["prompt_tokens_details", "cached_tokens"],
    ["cached_tokens"],
    ["prompt_cache_hit_tokens"],
  ];
  for (const path of cachedPaths) {
    const cached = getNestedInt(u, path);
    if (cached) {
      result["cached_tokens"] = cached;
      break;
    }
  }

  return result;
}

function parseToolCalls(rawToolCalls: Record<string, unknown>[]): ToolCallRequest[] {
  return rawToolCalls.map((tc) => {
    const fn = (tc["function"] as Record<string, unknown>) ?? {};
    let args: unknown = fn["arguments"] ?? {};
    if (typeof args === "string") {
      try {
        args = JSON.parse(args);
      } catch {
        args = {};
      }
    }
    const rawId = typeof tc["id"] === "string" && tc["id"] ? String(tc["id"]) : shortToolId();
    const result: ToolCallRequest = {
      id: rawId,
      name: String(fn["name"] ?? ""),
      arguments: typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {},
    };
    // Round-trip provider-specific metadata (e.g. Gemini's
    // `extra_content.google.thought_signature` is required on the next
    // request, otherwise the native OpenAI-compat shim returns
    // 400 "Function call is missing a thought_signature ...").
    const extra = tc["extra_content"];
    if (extra && typeof extra === "object" && !Array.isArray(extra)) {
      result.extraContent = extra as Record<string, unknown>;
    }
    const psf = tc["provider_specific_fields"];
    if (psf && typeof psf === "object" && !Array.isArray(psf)) {
      result.providerSpecificFields = psf as Record<string, unknown>;
    }
    const fnPsf = fn["provider_specific_fields"];
    if (fnPsf && typeof fnPsf === "object" && !Array.isArray(fnPsf)) {
      result.functionProviderSpecificFields = fnPsf as Record<string, unknown>;
    }
    return result;
  });
}

function parseResponse(response: unknown): LLMResponse {
  const resp = response as Record<string, unknown>;
  const choices = (resp?.["choices"] as Record<string, unknown>[]) ?? [];

  if (choices.length === 0) {
    const content = extractTextContent(resp?.["content"] ?? resp?.["output_text"]);
    if (content !== null) {
      return {
        content,
        toolCalls: [],
        finishReason: String(resp?.["finish_reason"] ?? "stop"),
        usage: extractUsage(response),
      };
    }
    return {
      content: "Error: API returned empty choices.",
      toolCalls: [],
      finishReason: "error",
      usage: {},
    };
  }

  const choice0 = choices[0]!;
  const msg0 = (choice0["message"] as Record<string, unknown>) ?? {};
  let content = extractTextContent(msg0["content"]);
  let finishReason = String(choice0["finish_reason"] ?? "stop");
  let reasoningContent: string | null = (msg0["reasoning_content"] as string | undefined) ?? null;
  if (!reasoningContent && typeof msg0["reasoning"] === "string") {
    reasoningContent = msg0["reasoning"];
  }
  const reasoningDetails = Array.isArray(msg0["reasoning_details"])
    ? msg0["reasoning_details"]
        .filter(
          (item): item is Record<string, unknown> =>
            typeof item === "object" && item !== null && !Array.isArray(item),
        )
        .map((item) => ({ ...item }))
    : null;
  const providerFields: Record<string, unknown> = {};
  collectProviderFields(providerFields, msg0);

  const rawToolCalls: Record<string, unknown>[] = [];
  for (const ch of choices) {
    const m = (ch["message"] as Record<string, unknown>) ?? {};
    const tcs = m["tool_calls"] as Record<string, unknown>[] | undefined;
    if (tcs?.length) {
      rawToolCalls.push(...tcs);
      if (ch["finish_reason"] === "tool_calls" || ch["finish_reason"] === "stop") {
        finishReason = ch["finish_reason"] as string;
      }
    }
    if (!content) content = extractTextContent(m["content"]);
    if (!reasoningContent) {
      const rc = m["reasoning_content"] ?? m["reasoning"];
      if (typeof rc === "string") reasoningContent = rc;
    }
  }

  return {
    content,
    toolCalls: parseToolCalls(rawToolCalls),
    finishReason,
    usage: extractUsage(response),
    reasoningContent,
    ...(reasoningDetails && reasoningDetails.length > 0 ? { reasoningDetails } : {}),
    ...(Object.keys(providerFields).length > 0 ? { providerFields } : {}),
  };
}

// ---------------------------------------------------------------------------
// Provider class
// ---------------------------------------------------------------------------

export class OpenAICompatProvider extends LLMProvider {
  private readonly client: OpenAI;
  private readonly defaultModel: string;
  private readonly spec: ProviderSpec | null;
  private readonly extraHeaders: Record<string, string>;

  constructor(
    opts: {
      apiKey?: string | null;
      apiBase?: string | null;
      defaultModel?: string;
      extraHeaders?: Record<string, string> | null;
      spec?: ProviderSpec | null;
    } = {},
  ) {
    super(opts.apiKey, opts.apiBase);
    this.defaultModel = opts.defaultModel ?? "gpt-4o";
    this.spec = opts.spec ?? null;
    this.extraHeaders = opts.extraHeaders ?? {};

    if (opts.apiKey && this.spec?.envKey) {
      this.setupEnv(opts.apiKey, opts.apiBase ?? null);
    }

    const effectiveBase = opts.apiBase ?? this.spec?.defaultApiBase ?? undefined;
    const defaultHeaders: Record<string, string> = {
      "x-session-affinity": randomBytes(16).toString("hex"),
    };
    if (usesOpenrouterAttribution(this.spec, effectiveBase ?? null)) {
      Object.assign(defaultHeaders, DEFAULT_OPENROUTER_HEADERS);
    }
    Object.assign(defaultHeaders, this.extraHeaders);

    this.client = new OpenAI({
      apiKey: opts.apiKey ?? "no-key",
      baseURL: effectiveBase,
      defaultHeaders,
    });
  }

  getDefaultModel(): string {
    return this.defaultModel;
  }

  private setupEnv(apiKey: string, apiBase: string | null): void {
    const spec = this.spec;
    if (!spec?.envKey) return;
    const effectiveBase = apiBase ?? spec.defaultApiBase;
    if (spec.isGateway) {
      process.env[spec.envKey] = apiKey;
    } else {
      process.env[spec.envKey] ??= apiKey;
    }
    for (const [envName, envVal] of spec.envExtras) {
      const resolved = envVal.replace("{api_key}", apiKey).replace("{api_base}", effectiveBase);
      process.env[envName] ??= resolved;
    }
  }

  private sanitizeMessages(messages: Record<string, unknown>[]): Record<string, unknown>[] {
    const sanitized = sanitizeRequestMessages(
      messages,
      allowedMessageKeys(this.spec, this.apiBase),
    );
    const idMap = new Map<string, string>();

    const mapId = (value: unknown): unknown => {
      if (typeof value !== "string") return value;
      if (!idMap.has(value)) {
        idMap.set(value, normalizeToolCallId(value) as string);
      }
      return idMap.get(value);
    };

    for (const clean of sanitized) {
      const tcs = clean["tool_calls"];
      if (Array.isArray(tcs)) {
        clean["tool_calls"] = tcs.map((tc: unknown) => {
          if (typeof tc !== "object" || tc === null) return tc;
          const t = { ...(tc as Record<string, unknown>) };
          t["id"] = mapId(t["id"]);
          return t;
        });
      }
      if (clean["tool_call_id"]) {
        clean["tool_call_id"] = mapId(clean["tool_call_id"]);
      }
    }
    return sanitized;
  }

  private buildKwargs(opts: ChatOptions): Record<string, unknown> {
    let modelName = opts.model ?? this.defaultModel;
    let messages = sanitizeEmptyContent(opts.messages);
    let tools = opts.tools ? [...opts.tools] : null;
    const spec = this.spec;

    if (
      spec?.supportsPromptCaching &&
      (modelName.toLowerCase().startsWith("anthropic/") ||
        modelName.toLowerCase().startsWith("claude"))
    ) {
      const cached = applyCacheControl(messages, tools);
      messages = cached.messages;
      tools = cached.tools;
    }

    if (spec?.stripModelPrefix) {
      modelName = modelName.split("/").pop()!;
    }

    const kwargs: Record<string, unknown> = {
      model: modelName,
      messages: this.sanitizeMessages(messages),
      temperature: opts.temperature ?? this.generation.temperature,
    };

    if (spec?.supportsMaxCompletionTokens) {
      kwargs["max_completion_tokens"] = Math.max(1, opts.maxTokens ?? this.generation.maxTokens);
    } else {
      kwargs["max_tokens"] = Math.max(1, opts.maxTokens ?? this.generation.maxTokens);
    }

    // Per-model param overrides
    if (spec) {
      const modelLower = modelName.toLowerCase();
      for (const [pattern, overrides] of spec.modelOverrides) {
        if (modelLower.includes(pattern.toLowerCase())) {
          Object.assign(kwargs, overrides);
          break;
        }
      }
    }

    if (opts.reasoningEffort) {
      kwargs["reasoning_effort"] = opts.reasoningEffort;
    }

    if (tools && tools.length > 0) {
      kwargs["tools"] = tools;
      kwargs["tool_choice"] = opts.toolChoice ?? "auto";
    }

    return kwargs;
  }

  override async chat(opts: ChatOptions): Promise<LLMResponse> {
    try {
      const kwargs = this.buildKwargs(opts);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await this.client.chat.completions.create(kwargs as any, {
        signal: opts.signal ?? undefined,
      });
      return parseResponse(response);
    } catch (err) {
      if (opts.signal?.aborted) {
        return { content: null, toolCalls: [], finishReason: "cancelled", usage: {} };
      }
      return {
        content: `Error calling LLM: ${err}`,
        toolCalls: [],
        finishReason: "error",
        usage: {},
      };
    }
  }

  override async chatStream(opts: ChatStreamOptions): Promise<LLMResponse> {
    // Hoisted above the try block (not just declared inline) so a
    // caller-triggered abort can still return whatever streamed before it
    // fired, instead of discarding the partial reply in the catch below.
    let content = "";
    const toolCallsMap = new Map<
      number,
      {
        id: string;
        name: string;
        args: string;
        extraContent: Record<string, unknown> | null;
        providerSpecificFields: Record<string, unknown> | null;
        functionProviderSpecificFields: Record<string, unknown> | null;
      }
    >();
    let finishReason = "stop";
    let usage: Record<string, number> = {};
    let reasoningContent = "";
    const reasoningDetails = new Map<string, Record<string, unknown>>();
    const providerFields: Record<string, unknown> = {};
    try {
      const kwargs = this.buildKwargs(opts);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const stream: AsyncIterable<Record<string, unknown>> =
        (await this.client.chat.completions.create({ ...kwargs, stream: true } as any, {
          signal: opts.signal ?? undefined,
        })) as any;

      // Accumulate streaming response.
      for await (const chunk of stream) {
        const choices = (chunk["choices"] as Record<string, unknown>[]) ?? [];
        for (const choice of choices) {
          const delta = (choice["delta"] as Record<string, unknown>) ?? {};
          const deltaContent = delta["content"];
          if (typeof deltaContent === "string" && deltaContent) {
            content += deltaContent;
            if (opts.onContentDelta) await opts.onContentDelta(deltaContent);
          }
          let reasoningDeltaText = "";
          const reasoning = delta["reasoning_content"] ?? delta["reasoning"];
          if (typeof reasoning === "string" && reasoning) {
            reasoningContent += reasoning;
            reasoningDeltaText += reasoning;
          }
          const detailsDelta = delta["reasoning_details"];
          if (Array.isArray(detailsDelta)) {
            for (let i = 0; i < detailsDelta.length; i++) {
              const item = detailsDelta[i];
              mergeReasoningDetail(reasoningDetails, item, i);
              if (!reasoningDeltaText && typeof item === "object" && item !== null) {
                const fragment = reasoningDetailTextFragment(item as Record<string, unknown>);
                if (fragment) reasoningDeltaText += fragment;
              }
            }
          }
          collectProviderFields(providerFields, delta);
          if (reasoningDeltaText && opts.onReasoningDelta) {
            await opts.onReasoningDelta(reasoningDeltaText);
          }

          const deltaTcs = delta["tool_calls"] as Record<string, unknown>[] | undefined;
          if (deltaTcs) {
            for (const tc of deltaTcs) {
              const idx = (tc["index"] as number) ?? 0;
              const fn = (tc["function"] as Record<string, unknown>) ?? {};
              if (!toolCallsMap.has(idx)) {
                toolCallsMap.set(idx, {
                  id: "",
                  name: "",
                  args: "",
                  extraContent: null,
                  providerSpecificFields: null,
                  functionProviderSpecificFields: null,
                });
              }
              const entry = toolCallsMap.get(idx)!;
              if (tc["id"]) entry.id += String(tc["id"]);
              if (fn["name"]) entry.name += String(fn["name"]);
              if (fn["arguments"]) entry.args += String(fn["arguments"]);
              // Round-trip Gemini's thought_signature (and any other
              // provider-specific metadata that arrives on a single
              // chunk — typical for the OpenAI-compat Gemini shim).
              const extra = tc["extra_content"];
              if (extra && typeof extra === "object" && !Array.isArray(extra)) {
                entry.extraContent = extra as Record<string, unknown>;
              }
              const psf = tc["provider_specific_fields"];
              if (psf && typeof psf === "object" && !Array.isArray(psf)) {
                entry.providerSpecificFields = psf as Record<string, unknown>;
              }
              const fnPsf = fn["provider_specific_fields"];
              if (fnPsf && typeof fnPsf === "object" && !Array.isArray(fnPsf)) {
                entry.functionProviderSpecificFields = fnPsf as Record<string, unknown>;
              }
            }
          }
          if (choice["finish_reason"]) finishReason = String(choice["finish_reason"]);
        }
        if (chunk["usage"]) usage = extractUsage(chunk);
      }

      // An abort can end the async iterator quietly (no throw) rather than
      // rejecting it, depending on how the underlying fetch surfaces the
      // cancellation — so the loop above may exit "successfully" partway
      // through. Check the signal explicitly instead of only relying on the
      // catch block below.
      if (opts.signal?.aborted) {
        return {
          content: content || null,
          toolCalls: [],
          finishReason: "cancelled",
          usage,
          reasoningContent: reasoningContent || null,
          reasoningDetails: reasoningDetails.size > 0 ? [...reasoningDetails.values()] : null,
          providerFields: Object.keys(providerFields).length > 0 ? providerFields : null,
        };
      }

      const toolCalls: ToolCallRequest[] = [];
      for (const [, entry] of toolCallsMap) {
        let args: unknown;
        try {
          args = JSON.parse(entry.args);
        } catch {
          args = {};
        }
        toolCalls.push({
          id: entry.id || shortToolId(),
          name: entry.name,
          arguments:
            typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {},
          ...(entry.extraContent ? { extraContent: entry.extraContent } : {}),
          ...(entry.providerSpecificFields
            ? { providerSpecificFields: entry.providerSpecificFields }
            : {}),
          ...(entry.functionProviderSpecificFields
            ? { functionProviderSpecificFields: entry.functionProviderSpecificFields }
            : {}),
        });
      }

      return {
        content: content || null,
        toolCalls,
        finishReason,
        usage,
        reasoningContent: reasoningContent || null,
        reasoningDetails: reasoningDetails.size > 0 ? [...reasoningDetails.values()] : null,
        providerFields: Object.keys(providerFields).length > 0 ? providerFields : null,
      };
    } catch (err) {
      if (opts.signal?.aborted) {
        return {
          content: content || null,
          toolCalls: [],
          finishReason: "cancelled",
          usage,
          reasoningContent: reasoningContent || null,
          reasoningDetails: reasoningDetails.size > 0 ? [...reasoningDetails.values()] : null,
          providerFields: Object.keys(providerFields).length > 0 ? providerFields : null,
        };
      }
      return {
        content: `Error calling LLM: ${err}`,
        toolCalls: [],
        finishReason: "error",
        usage: {},
      };
    }
  }
}
