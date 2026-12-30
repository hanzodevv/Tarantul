import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemPromptCache, buildMessages } from "../src/agent/context.js";
import { AgentRunner } from "../src/agent/runner.js";
import type { AgentRunSpec } from "../src/agent/runner.js";
import { Tool } from "../src/agent/tools/base.js";
import { ReadFileTool } from "../src/agent/tools/filesystem.js";
import { ToolRegistry } from "../src/agent/tools/registry.js";
import { WebFetchTool } from "../src/agent/tools/web.js";
import { ApiServer } from "../src/api/server.js";
import type { ApiServerOpts } from "../src/api/types.js";
import {
  MAX_CHANNEL_MEDIA_BYTES,
  downloadChannelImage,
  downloadChannelMedia,
  saveChannelImage,
  saveChannelMedia,
  saveChannelVideo,
} from "../src/channels/media.js";
import { toolContentText } from "../src/cli/tui/replay.js";
import { LLMProvider, stripMediaContent } from "../src/providers/base.js";
import type { ChatOptions, LLMResponse } from "../src/providers/base.js";
import { Session, SessionManager } from "../src/session/manager.js";
import {
  IMAGE_TOKEN_ESTIMATE,
  detectImageMime,
  imagePlaceholder,
  materializeContent,
  modalitiesIncludeImage,
  resolveLazyImage,
  stripImageBlocks,
} from "../src/utils/images.js";
import { estimateMessageTokens } from "../src/utils/tokens.js";
import { VIDEO_TOKEN_ESTIMATE, detectVideoMime, videoPlaceholder } from "../src/utils/video.js";

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const GIF_BYTES = Buffer.from("GIF89a");
const WEBP_BYTES = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.alloc(4),
  Buffer.from("WEBP"),
  Buffer.alloc(4),
]);
const WAV_BYTES = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.alloc(4),
  Buffer.from("WAVE"),
  Buffer.alloc(8),
]);
const MP4_BYTES = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from("ftypisom"),
  Buffer.alloc(16),
]);
const MOV_BYTES = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x14]),
  Buffer.from("ftypqt  "),
  Buffer.alloc(8),
]);
const WEBM_BYTES = Buffer.concat([
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
  Buffer.alloc(20),
  Buffer.from("webm"),
  Buffer.alloc(8),
]);
const AVI_BYTES = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.alloc(4),
  Buffer.from("AVI "),
  Buffer.alloc(8),
]);

const dirs: string[] = [];
function makeTmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tarantul-mm-test-"));
  dirs.push(dir);
  return dir;
}

function writePng(dir: string, name = "photo.png"): string {
  const fp = join(dir, name);
  writeFileSync(fp, PNG_BYTES);
  return fp;
}

function writeMp4(dir: string, name = "clip.mp4"): string {
  const fp = join(dir, name);
  writeFileSync(fp, MP4_BYTES);
  return fp;
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

const realFetch = globalThis.fetch;

// ---------------------------------------------------------------------------
// Shared image helpers
// ---------------------------------------------------------------------------

describe("image utilities", () => {
  it("detects supported image formats and rejects RIFF non-WebP files", () => {
    expect(detectImageMime(PNG_BYTES)).toBe("image/png");
    expect(detectImageMime(JPEG_BYTES)).toBe("image/jpeg");
    expect(detectImageMime(GIF_BYTES)).toBe("image/gif");
    expect(detectImageMime(WEBP_BYTES)).toBe("image/webp");
    expect(detectImageMime(WAV_BYTES)).toBeNull();
    expect(detectImageMime(Buffer.from("plain text"))).toBeNull();
  });

  it("resolves a lazy file image without mutating the block", () => {
    const dir = makeTmpDir();
    const fp = writePng(dir);
    const block = { type: "lazy_image" as const, path: fp };
    const resolved = resolveLazyImage(block);
    expect(resolved?.type).toBe("image_url");
    expect(resolved?.image_url.url.startsWith("data:image/png;base64,")).toBe(true);
    expect(resolved?._meta?.path).toBe(fp);
    // Base64 must never be attached to the original block (it gets persisted).
    expect(JSON.stringify(block)).toBe(JSON.stringify({ type: "lazy_image", path: fp }));
    // Cached resolution returns the same reference.
    expect(resolveLazyImage(block)).toBe(resolved);
  });

  it("materializes lazy blocks and keeps non-lazy content references stable", () => {
    const dir = makeTmpDir();
    const fp = writePng(dir);
    const content = [
      { type: "text", text: "look" },
      { type: "lazy_image", path: fp },
    ];
    const materialized = materializeContent(content) as unknown[];
    expect(materialized).not.toBe(content);
    expect((materialized[1] as Record<string, unknown>)["type"]).toBe("image_url");

    const plain = [{ type: "text", text: "no images" }];
    expect(materializeContent(plain)).toBe(plain);

    const inline = materializeContent([
      { type: "lazy_image", mime: "image/png", data: "AAAA" },
    ]) as Record<string, unknown>[];
    expect((inline[0] as Record<string, unknown>)["image_url"]).toEqual({
      url: "data:image/png;base64,AAAA",
    });
  });

  it("strips image blocks to modality-aware placeholders with conditional copy", () => {
    const content = [
      { type: "text", text: "hi" },
      {
        type: "image_url",
        image_url: { url: "data:image/png;base64,AAAA" },
        _meta: { path: "/a.png" },
      },
      { type: "lazy_image", path: "/b.png" },
    ];
    const stripped = stripImageBlocks(content, { reason: "unsupported" }) as Record<
      string,
      unknown
    >[];
    expect(stripped).not.toBe(content);
    expect(stripped[0]?.["text"]).toBe("hi");
    expect(String(stripped[1]?.["text"])).toContain("/a.png");
    expect(String(stripped[1]?.["text"])).toContain("no image input");
    expect(String(stripped[2]?.["text"])).toContain("/b.png");

    const plain = [{ type: "text", text: "ok" }];
    expect(stripImageBlocks(plain)).toBe(plain);
  });

  it("gates modalities on the image entry", () => {
    expect(modalitiesIncludeImage(["text", "image"])).toBe(true);
    expect(modalitiesIncludeImage(["text"])).toBe(false);
    expect(modalitiesIncludeImage(undefined)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Token estimation
// ---------------------------------------------------------------------------

describe("image token estimation", () => {
  it("uses a fixed image budget instead of counting base64 as text", () => {
    const huge = "A".repeat(200_000);
    const msg = {
      role: "user",
      content: [
        { type: "text", text: "describe" },
        { type: "image_url", image_url: { url: `data:image/png;base64,${huge}` } },
      ],
    };
    const tokens = estimateMessageTokens(msg);
    expect(tokens).toBeGreaterThanOrEqual(IMAGE_TOKEN_ESTIMATE);
    expect(tokens).toBeLessThan(IMAGE_TOKEN_ESTIMATE + 100);
  });

  it("counts lazy image blocks the same way", () => {
    const tokens = estimateMessageTokens({
      role: "user",
      content: [{ type: "lazy_image", path: "/tmp/a.png" }],
    });
    expect(tokens).toBeGreaterThanOrEqual(IMAGE_TOKEN_ESTIMATE);
    expect(tokens).toBeLessThan(IMAGE_TOKEN_ESTIMATE + 100);
  });
});

// ---------------------------------------------------------------------------
// buildMessages / system prompt
// ---------------------------------------------------------------------------

describe("buildMessages modality gating", () => {
  it("attaches lazy image blocks for vision models", () => {
    const dir = makeTmpDir();
    const fp = writePng(dir);
    const msgs = buildMessages({
      history: [],
      currentMessage: "what is this?",
      systemPrompt: "sys",
      media: [fp],
      modalities: ["text", "image"],
    });
    const content = msgs[msgs.length - 1]!["content"] as unknown[];
    expect(Array.isArray(content)).toBe(true);
    expect(content).toContainEqual({ type: "lazy_image", path: fp });
    expect(content).toContainEqual({ type: "text", text: "what is this?" });
  });

  it("replaces media with text placeholders for text-only models", () => {
    const dir = makeTmpDir();
    const fp = writePng(dir);
    const msgs = buildMessages({
      history: [],
      currentMessage: "what is this?",
      systemPrompt: "sys",
      media: [fp],
      modalities: ["text"],
    });
    const content = String(msgs[msgs.length - 1]!["content"]);
    expect(content).toContain(imagePlaceholder(fp, true));
    expect(content).not.toContain("lazy_image");
  });

  it("expands persisted history media based on current modalities", () => {
    const dir = makeTmpDir();
    const fp = writePng(dir);
    const history = [{ role: "user", content: "old", media: [fp] }];

    const vision = buildMessages({
      history,
      currentMessage: "next",
      systemPrompt: "sys",
      modalities: ["text", "image"],
    });
    const visionHistory = vision[1]!;
    expect(Array.isArray(visionHistory["content"])).toBe(true);
    expect("media" in visionHistory).toBe(false);
    expect(visionHistory["content"]).toContainEqual({ type: "lazy_image", path: fp });

    const textOnly = buildMessages({
      history,
      currentMessage: "next",
      systemPrompt: "sys",
      modalities: ["text"],
    });
    expect(String(textOnly[1]!["content"])).toContain(imagePlaceholder(fp, true));
  });

  it("handles inline image_url media", () => {
    const msgs = buildMessages({
      history: [],
      currentMessage: "describe",
      systemPrompt: "sys",
      media: [{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }],
      modalities: ["text", "image"],
    });
    const content = msgs[msgs.length - 1]!["content"] as unknown[];
    expect(content).toContainEqual({
      type: "lazy_image",
      url: "data:image/png;base64,AAAA",
    });
  });
});

describe("SystemPromptCache modalities", () => {
  it("switches image guidance based on model modalities and rebuilds on change", () => {
    const dir = makeTmpDir();
    const cache = new SystemPromptCache(dir);
    const textOnly = cache.get("cli", "", "", "", ["read_file"], ["text"]);
    expect(textOnly).not.toContain("native image content");
    expect(textOnly).toContain("text-only");

    const vision = cache.get("cli", "", "", "", ["read_file"], ["text", "image"]);
    expect(vision).toContain("native image content");
    expect(vision).not.toBe(textOnly);
    expect(cache.get("cli", "", "", "", ["read_file"], ["text", "image"])).toBe(vision);
  });
});

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

describe("ReadFileTool images", () => {
  it("returns a lazy image block for vision models (no base64 in result)", async () => {
    const dir = makeTmpDir();
    const fp = writePng(dir);
    const tool = new ReadFileTool(null, null, null, null, true);
    const result = (await tool.execute({ path: fp })) as Array<Record<string, unknown>>;
    expect(Array.isArray(result)).toBe(true);
    expect(result[0]).toEqual({ type: "lazy_image", path: fp });
    expect(JSON.stringify(result)).not.toContain("base64");
  });

  it("returns a placeholder for text-only models", async () => {
    const dir = makeTmpDir();
    const fp = writePng(dir);
    const tool = new ReadFileTool(null, null, null, null, false);
    const result = String(await tool.execute({ path: fp }));
    expect(result).toContain(imagePlaceholder(fp, true));
    expect(result).toContain("image/png");
    expect(result).not.toContain("base64");
  });

  it("evaluates a dynamic capability callback per read", async () => {
    const dir = makeTmpDir();
    const fp = writePng(dir);
    let vision = false;
    const tool = new ReadFileTool(null, null, null, null, () => vision);
    expect(String(await tool.execute({ path: fp }))).toContain("not sent");
    vision = true;
    const result = (await tool.execute({ path: fp })) as Array<Record<string, unknown>>;
    expect(result[0]).toEqual({ type: "lazy_image", path: fp });
  });

  it("does not misdetect RIFF WAV files as images", async () => {
    const dir = makeTmpDir();
    const fp = join(dir, "sound.wav");
    writeFileSync(fp, WAV_BYTES);
    const tool = new ReadFileTool(null, null, null, null, true);
    const result = await tool.execute({ path: fp });
    expect(Array.isArray(result)).toBe(false);
  });
});

describe("WebFetchTool images", () => {
  it("returns a lazy URL image block when vision is enabled", async () => {
    globalThis.fetch = (async () =>
      new Response(PNG_BYTES, {
        status: 200,
        headers: { "content-type": "image/png" },
      })) as unknown as typeof fetch;
    const tool = new WebFetchTool(null, true, true);
    const result = (await tool.execute({ url: "http://127.0.0.1/image.png" })) as Array<
      Record<string, unknown>
    >;
    expect(result[0]).toEqual({
      type: "lazy_image",
      url: "http://127.0.0.1/image.png",
      path: "http://127.0.0.1/image.png",
    });
  });

  it("returns a placeholder for text-only models without downloading content", async () => {
    globalThis.fetch = (async () =>
      new Response(PNG_BYTES, {
        status: 200,
        headers: { "content-type": "image/png" },
      })) as unknown as typeof fetch;
    const tool = new WebFetchTool(null, true, false);
    const result = String(await tool.execute({ url: "http://127.0.0.1/image.png" }));
    expect(result).toContain("active model has no image input");
  });
});

// ---------------------------------------------------------------------------
// AgentRunner modality gating
// ---------------------------------------------------------------------------

class CaptureProvider extends LLMProvider {
  calls: Record<string, unknown>[][] = [];
  private first = true;
  constructor(private readonly toolName = "image_tool") {
    super();
  }
  override async chat(opts: ChatOptions): Promise<LLMResponse> {
    this.calls.push(opts.messages);
    if (this.first) {
      this.first = false;
      return {
        content: null,
        toolCalls: [{ id: "t1", name: this.toolName, arguments: {} }],
        finishReason: "tool_calls",
        usage: {},
      };
    }
    return { content: "done", toolCalls: [], finishReason: "stop", usage: {} };
  }
  getDefaultModel(): string {
    return "mock";
  }
}

class NoVideoProvider extends CaptureProvider {
  override readonly supportsVideoInput = false;
  constructor() {
    super("video_tool");
  }
}

class ImageTool extends Tool {
  readonly name = "image_tool";
  readonly description = "returns a lazy image";
  readonly parameters = { type: "object", properties: {} };
  constructor(private readonly path: string) {
    super();
  }
  async execute(): Promise<unknown> {
    return [{ type: "lazy_image", path: this.path }];
  }
}

class VideoTool extends Tool {
  readonly name = "video_tool";
  readonly description = "returns a lazy video";
  readonly parameters = { type: "object", properties: {} };
  constructor(private readonly path: string) {
    super();
  }
  async execute(): Promise<unknown> {
    return [{ type: "lazy_video", path: this.path }];
  }
}

function baseSpec(
  tools: ToolRegistry,
  inputModalities: AgentRunSpec["inputModalities"],
): AgentRunSpec {
  return {
    initialMessages: [
      { role: "system", content: "sys" },
      { role: "user", content: "go" },
    ],
    tools,
    model: "mock",
    maxIterations: 3,
    maxToolResultChars: 4000,
    inputModalities,
  };
}

describe("AgentRunner modality gating", () => {
  it("materializes lazy images only when the model accepts images", async () => {
    const dir = makeTmpDir();
    const fp = writePng(dir);
    const registry = new ToolRegistry();
    registry.register(new ImageTool(fp));
    const provider = new CaptureProvider();
    const runner = new AgentRunner(provider);

    const result = await runner.run(baseSpec(registry, ["text", "image"]));
    const probe = JSON.stringify(provider.calls[1]);
    expect(probe).toContain("data:image/png;base64,");
    expect(probe).toContain('"type":"image_url"');
    // Stored tool message in the buffer stays lazy (no base64 persistence).
    const storedTool = result.messages.find((m) => m["role"] === "tool");
    expect(JSON.stringify(storedTool)).not.toContain("base64");
    expect(JSON.stringify(storedTool)).toContain("lazy_image");
  });

  it("strips image blocks before sending to text-only models", async () => {
    const dir = makeTmpDir();
    const fp = writePng(dir);
    const registry = new ToolRegistry();
    registry.register(new ImageTool(fp));
    const provider = new CaptureProvider();
    const runner = new AgentRunner(provider);

    const result = await runner.run(baseSpec(registry, ["text"]));
    const sent = JSON.stringify(provider.calls[1]);
    expect(sent).not.toContain("base64");
    expect(sent).not.toContain("image_url");
    expect(sent).toContain("active model has no image input");
    const storedTool = result.messages.find((m) => m["role"] === "tool");
    expect(JSON.stringify(storedTool)).not.toContain("lazy_image");
  });

  it("omitted modalities default to text-only", async () => {
    const dir = makeTmpDir();
    const fp = writePng(dir);
    const registry = new ToolRegistry();
    registry.register(new ImageTool(fp));
    const provider = new CaptureProvider();
    const runner = new AgentRunner(provider);
    await runner.run(baseSpec(registry, undefined));
    expect(JSON.stringify(provider.calls[1])).not.toContain("image_url");
  });
});

// ---------------------------------------------------------------------------
// Session history
// ---------------------------------------------------------------------------

describe("Session media persistence", () => {
  it("keeps media fields in projected history", () => {
    const session = new Session({ key: "cli:test" });
    session.addMessage("user", "look", { media: ["/tmp/a.png"] });
    const history = session.getHistory(0);
    expect(history).toHaveLength(1);
    expect(history[0]!["media"]).toEqual(["/tmp/a.png"]);
    expect(history[0]!["content"]).toBe("look");
  });
});

// ---------------------------------------------------------------------------
// API image content parts
// ---------------------------------------------------------------------------

async function runApi(
  inputModalities: AgentRunSpec["inputModalities"],
  messages: Record<string, unknown>[],
): Promise<{
  status: number;
  captured: Record<string, unknown>[] | null;
  sessionMessages: Record<string, unknown>[];
}> {
  const dir = makeTmpDir();
  const sessions = new SessionManager(dir);
  let captured: Record<string, unknown>[] | null = null;
  const runner = {
    run: async (spec: AgentRunSpec) => {
      captured = spec.initialMessages;
      return {
        finalContent: "ok",
        messages: [],
        toolsUsed: [],
        usage: {},
        stopReason: "stop",
        error: null,
        toolEvents: [],
      };
    },
  } as unknown as AgentRunner;
  const opts: ApiServerOpts = {
    host: "127.0.0.1",
    port: 0,
    timeoutSecs: 10,
    modelName: "tarantul",
  };
  const server = new ApiServer(opts, runner, sessions, new ToolRegistry(), {
    tools: new ToolRegistry(),
    model: "tarantul",
    maxIterations: 3,
    maxToolResultChars: 4000,
    inputModalities,
  });
  server.start();
  try {
    const res = await fetch(`${server.url}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "tarantul", messages }),
    });
    const session = sessions.getOrCreate("api:default");
    return { status: res.status, captured, sessionMessages: session.messages };
  } finally {
    server.stop();
  }
}

describe("API server image content parts", () => {
  const imageMessages = [
    {
      role: "user",
      content: [
        { type: "text", text: "what is this?" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
      ],
    },
  ];

  it("passes image_url parts to vision models as lazy image blocks", async () => {
    const out = await runApi(["text", "image"], imageMessages);
    expect(out.status).toBe(200);
    const last = out.captured![out.captured!.length - 1]!;
    const content = last["content"] as unknown[];
    expect(content).toContainEqual({ type: "lazy_image", url: "data:image/png;base64,AAAA" });
    expect(content).toContainEqual({ type: "text", text: "what is this?" });
    // Persisted user message keeps media for follow-up turns.
    const userMsg = out.sessionMessages.find((m) => m["role"] === "user");
    expect(userMsg?.["media"]).toEqual([
      { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
    ]);
  });

  it("turns image_url parts into placeholders for text-only models", async () => {
    const out = await runApi(["text"], imageMessages);
    expect(out.status).toBe(200);
    const last = out.captured![out.captured!.length - 1]!;
    const content = String(last["content"]);
    expect(content).toContain("active model has no image input");
    expect(content).not.toContain("image_url");
  });

  it("accepts an image-only user message", async () => {
    const out = await runApi(
      ["text", "image"],
      [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://x/y.png" } }] }],
    );
    expect(out.status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// Channel media helpers
// ---------------------------------------------------------------------------

describe("channel image downloads", () => {
  it("saves valid image buffers and rejects non-images/oversized payloads", () => {
    const dir = makeTmpDir();
    const saved = saveChannelImage("telegram", PNG_BYTES, "photo.jpg", dir);
    expect(saved).not.toBeNull();
    expect(saved!.endsWith(".png")).toBe(true);
    expect(readFileSync(saved!)).toEqual(PNG_BYTES);

    expect(saveChannelImage("telegram", Buffer.from("not-an-image"), "x.txt", dir)).toBeNull();
    const tooBig = Buffer.concat([PNG_BYTES, Buffer.alloc(MAX_CHANNEL_MEDIA_BYTES)]);
    expect(saveChannelImage("telegram", tooBig, "big.png", dir)).toBeNull();
  });

  it("downloads images with auth headers and handles failures", async () => {
    const dir = makeTmpDir();
    let seenHeaders: Record<string, string> | undefined;
    const saved = await downloadChannelImage("slack", "https://files.example/img", {
      headers: { Authorization: "Bearer tok" },
      filename: "img",
      dir,
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        seenHeaders = init?.headers as Record<string, string> | undefined;
        return new Response(PNG_BYTES, { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(saved).not.toBeNull();
    expect(seenHeaders).toEqual({ Authorization: "Bearer tok" });

    const failed = await downloadChannelImage("discord", "https://files.example/404", {
      dir,
      fetchImpl: (async () => new Response("nope", { status: 404 })) as unknown as typeof fetch,
    });
    expect(failed).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Video utilities
// ---------------------------------------------------------------------------

describe("video utilities", () => {
  it("detects common video containers and rejects non-video RIFF/WAV", () => {
    expect(detectVideoMime(MP4_BYTES)).toBe("video/mp4");
    expect(detectVideoMime(MOV_BYTES)).toBe("video/quicktime");
    expect(detectVideoMime(WEBM_BYTES)).toBe("video/webm");
    expect(detectVideoMime(AVI_BYTES)).toBe("video/x-msvideo");
    expect(detectVideoMime(PNG_BYTES)).toBeNull();
    expect(detectVideoMime(WAV_BYTES)).toBeNull();
    expect(detectVideoMime(Buffer.from("plain text"))).toBeNull();
  });

  it("estimates video tokens with a fixed budget instead of base64 size", () => {
    const huge = "A".repeat(200_000);
    const msg = {
      role: "user",
      content: [
        { type: "text", text: "describe" },
        { type: "video_url", video_url: { url: `data:video/mp4;base64,${huge}` } },
      ],
    };
    const tokens = estimateMessageTokens(msg);
    expect(tokens).toBeGreaterThanOrEqual(VIDEO_TOKEN_ESTIMATE);
    expect(tokens).toBeLessThan(VIDEO_TOKEN_ESTIMATE + 100);

    const lazy = estimateMessageTokens({
      role: "user",
      content: [{ type: "lazy_video", path: "/tmp/a.mp4" }],
    });
    expect(lazy).toBeGreaterThanOrEqual(VIDEO_TOKEN_ESTIMATE);
    expect(lazy).toBeLessThan(VIDEO_TOKEN_ESTIMATE + 100);
  });

  it("renders video blocks as placeholders in persisted tool output", () => {
    expect(toolContentText([{ type: "lazy_video", path: "/tmp/a.mp4" }])).toBe(
      "[video: /tmp/a.mp4]",
    );
    expect(
      toolContentText([{ type: "video_url", video_url: { url: "data:video/mp4;base64,AAAA" } }]),
    ).toBe("[video omitted]");
  });

  it("strips both image and video blocks in provider fallback", () => {
    const msgs = [
      {
        role: "user",
        content: [
          { type: "text", text: "look" },
          { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
          { type: "video_url", video_url: { url: "data:video/mp4;base64,BBBB" } },
        ],
      },
    ];
    const stripped = stripMediaContent(msgs);
    expect(stripped).not.toBeNull();
    const content = stripped![0]!["content"] as Record<string, unknown>[];
    expect(content[1]?.["text"]).toContain("[image omitted]");
    expect(content[2]?.["text"]).toContain("[video omitted]");
  });
});

// ---------------------------------------------------------------------------
// buildMessages video modality gating
// ---------------------------------------------------------------------------

describe("buildMessages video modality gating", () => {
  it("attaches lazy video blocks when the model accepts video", () => {
    const dir = makeTmpDir();
    const fp = writeMp4(dir);
    const msgs = buildMessages({
      history: [],
      currentMessage: "watch this",
      systemPrompt: "sys",
      media: [fp],
      modalities: ["text", "video"],
    });
    const content = msgs[msgs.length - 1]!["content"] as unknown[];
    expect(Array.isArray(content)).toBe(true);
    expect(content).toContainEqual({ type: "lazy_video", path: fp });
    expect(content).toContainEqual({ type: "text", text: "watch this" });
  });

  it("replaces videos with placeholders when video modality is missing", () => {
    const dir = makeTmpDir();
    const fp = writeMp4(dir);
    const msgs = buildMessages({
      history: [],
      currentMessage: "watch this",
      systemPrompt: "sys",
      media: [fp],
      modalities: ["text", "image"],
    });
    const content = String(msgs[msgs.length - 1]!["content"]);
    expect(content).toContain(videoPlaceholder(fp, true));
    expect(content).not.toContain("lazy_video");
  });

  it("handles mixed image + video media independently", () => {
    const dir = makeTmpDir();
    const img = writePng(dir);
    const vid = writeMp4(dir);
    const imgModel = buildMessages({
      history: [],
      currentMessage: "both",
      systemPrompt: "sys",
      media: [img, vid],
      modalities: ["text", "image"],
    });
    const imgContent = imgModel[imgModel.length - 1]!["content"] as unknown[];
    expect(imgContent).toContainEqual({ type: "lazy_image", path: img });
    expect(JSON.stringify(imgContent)).toContain(videoPlaceholder(vid, true));

    const videoModel = buildMessages({
      history: [],
      currentMessage: "both",
      systemPrompt: "sys",
      media: [img, vid],
      modalities: ["text", "video"],
    });
    const videoContent = videoModel[videoModel.length - 1]!["content"] as unknown[];
    expect(videoContent).toContainEqual({ type: "lazy_video", path: vid });
    expect(JSON.stringify(videoContent)).toContain(imagePlaceholder(img, true));
  });

  it("handles inline video_url media and history expansion", () => {
    const dir = makeTmpDir();
    const vid = writeMp4(dir);
    const videoInput = {
      type: "video_url" as const,
      video_url: { url: "data:video/mp4;base64,AAAA" },
    };
    const withVideo = buildMessages({
      history: [],
      currentMessage: "describe",
      systemPrompt: "sys",
      media: [videoInput],
      modalities: ["text", "video"],
    });
    expect(withVideo[withVideo.length - 1]!["content"]).toContainEqual({
      type: "lazy_video",
      url: "data:video/mp4;base64,AAAA",
    });

    const withoutVideo = buildMessages({
      history: [],
      currentMessage: "describe",
      systemPrompt: "sys",
      media: [videoInput],
      modalities: ["text"],
    });
    expect(String(withoutVideo[withoutVideo.length - 1]!["content"])).toContain(
      "active model has no video input",
    );

    const history = [{ role: "user", content: "old", media: [vid] }];
    const historyVision = buildMessages({
      history,
      currentMessage: "next",
      systemPrompt: "sys",
      modalities: ["text", "video"],
    });
    expect(historyVision[1]!["content"]).toContainEqual({ type: "lazy_video", path: vid });
    expect("media" in historyVision[1]!).toBe(false);

    const historyText = buildMessages({
      history,
      currentMessage: "next",
      systemPrompt: "sys",
      modalities: ["text"],
    });
    expect(String(historyText[1]!["content"])).toContain(videoPlaceholder(vid, true));
  });
});

describe("SystemPromptCache video modalities", () => {
  it("advertises video guidance only when video modality is enabled", () => {
    const dir = makeTmpDir();
    const cache = new SystemPromptCache(dir);
    const videoOnly = cache.get("cli", "", "", "", ["read_file"], ["text", "video"]);
    expect(videoOnly).toContain("native video content");
    expect(videoOnly).not.toContain("native image content");

    const both = cache.get("cli", "", "", "", ["read_file"], ["text", "image", "video"]);
    expect(both).toContain("native image and video content");
  });
});

// ---------------------------------------------------------------------------
// Tools — video
// ---------------------------------------------------------------------------

describe("ReadFileTool video", () => {
  it("returns a lazy_video block for video-capable models", async () => {
    const dir = makeTmpDir();
    const fp = writeMp4(dir);
    const tool = new ReadFileTool(null, null, null, null, true, true);
    const result = (await tool.execute({ path: fp })) as Array<Record<string, unknown>>;
    expect(result[0]).toEqual({ type: "lazy_video", path: fp });
    expect(JSON.stringify(result)).not.toContain("base64");
  });

  it("returns a placeholder when video modality is disabled", async () => {
    const dir = makeTmpDir();
    const fp = writeMp4(dir);
    const tool = new ReadFileTool(null, null, null, null, true, false);
    const result = String(await tool.execute({ path: fp }));
    expect(result).toContain(videoPlaceholder(fp, true));
    expect(result).toContain("video/mp4");
    expect(result).not.toContain("base64");
  });
});

describe("WebFetchTool video", () => {
  it("returns a lazy_video URL block when video is enabled", async () => {
    globalThis.fetch = (async () =>
      new Response(MP4_BYTES, {
        status: 200,
        headers: { "content-type": "video/mp4" },
      })) as unknown as typeof fetch;
    const tool = new WebFetchTool(null, true, true, true);
    const result = (await tool.execute({ url: "http://127.0.0.1/clip.mp4" })) as Array<
      Record<string, unknown>
    >;
    expect(result[0]).toEqual({
      type: "lazy_video",
      url: "http://127.0.0.1/clip.mp4",
      path: "http://127.0.0.1/clip.mp4",
    });
  });

  it("returns a placeholder for video-disabled models", async () => {
    globalThis.fetch = (async () =>
      new Response(MP4_BYTES, {
        status: 200,
        headers: { "content-type": "video/mp4" },
      })) as unknown as typeof fetch;
    const tool = new WebFetchTool(null, true, true, false);
    const result = String(await tool.execute({ url: "http://127.0.0.1/clip.mp4" }));
    expect(result).toContain("active model has no video input");
  });
});

// ---------------------------------------------------------------------------
// AgentRunner video modality gating
// ---------------------------------------------------------------------------

describe("AgentRunner video gating", () => {
  it("materializes lazy videos only when the model accepts video", async () => {
    const dir = makeTmpDir();
    const fp = writeMp4(dir);
    const registry = new ToolRegistry();
    registry.register(new VideoTool(fp));
    const provider = new CaptureProvider("video_tool");
    const runner = new AgentRunner(provider);

    const result = await runner.run(baseSpec(registry, ["text", "video"]));
    const probe = JSON.stringify(provider.calls[1]);
    expect(probe).toContain("data:video/mp4;base64,");
    expect(probe).toContain('"type":"video_url"');
    const storedTool = result.messages.find((m) => m["role"] === "tool");
    expect(JSON.stringify(storedTool)).not.toContain("base64");
    expect(JSON.stringify(storedTool)).toContain("lazy_video");
  });

  it("strips videos before sending to image-only or text-only models", async () => {
    const dir = makeTmpDir();
    const fp = writeMp4(dir);
    const registry = new ToolRegistry();
    registry.register(new VideoTool(fp));
    const provider = new CaptureProvider("video_tool");
    const runner = new AgentRunner(provider);

    const result = await runner.run(baseSpec(registry, ["text", "image"]));
    const sent = JSON.stringify(provider.calls[1]);
    expect(sent).not.toContain("base64");
    expect(sent).not.toContain("video_url");
    expect(sent).toContain("active model has no video input");
    const storedTool = result.messages.find((m) => m["role"] === "tool");
    expect(JSON.stringify(storedTool)).not.toContain("lazy_video");
  });

  it("drops videos when the provider does not support video input", async () => {
    const dir = makeTmpDir();
    const fp = writeMp4(dir);
    const registry = new ToolRegistry();
    registry.register(new VideoTool(fp));
    const provider = new NoVideoProvider();
    const runner = new AgentRunner(provider);
    await runner.run(baseSpec(registry, ["text", "video"]));
    const sent = JSON.stringify(provider.calls[1]);
    expect(sent).not.toContain("video_url");
    expect(sent).toContain("active model has no video input");
  });
});

// ---------------------------------------------------------------------------
// API video content parts
// ---------------------------------------------------------------------------

describe("API server video content parts", () => {
  const videoMessages = [
    {
      role: "user",
      content: [
        { type: "text", text: "what happens?" },
        { type: "video_url", video_url: { url: "data:video/mp4;base64,AAAA" } },
      ],
    },
  ];

  it("passes video_url parts to video models as lazy video blocks", async () => {
    const out = await runApi(["text", "video"], videoMessages);
    expect(out.status).toBe(200);
    const last = out.captured![out.captured!.length - 1]!;
    expect(last["content"]).toContainEqual({
      type: "lazy_video",
      url: "data:video/mp4;base64,AAAA",
    });
    const userMsg = out.sessionMessages.find((m) => m["role"] === "user");
    expect(userMsg?.["media"]).toEqual([
      { type: "video_url", video_url: { url: "data:video/mp4;base64,AAAA" } },
    ]);
  });

  it("turns video_url parts into placeholders for image-only models", async () => {
    const out = await runApi(["text", "image"], videoMessages);
    expect(out.status).toBe(200);
    const last = out.captured![out.captured!.length - 1]!;
    const content = String(last["content"]);
    expect(content).toContain("active model has no video input");
    expect(content).not.toContain("video_url");
  });
});

// ---------------------------------------------------------------------------
// Channel video downloads
// ---------------------------------------------------------------------------

describe("channel video downloads", () => {
  it("saves videos with video extensions and keeps image/video types separate", () => {
    const dir = makeTmpDir();
    const savedVideo = saveChannelVideo("telegram", MP4_BYTES, "clip.mov", dir);
    expect(savedVideo).not.toBeNull();
    expect(savedVideo!.endsWith(".mp4")).toBe(true);
    expect(readFileSync(savedVideo!)).toEqual(MP4_BYTES);

    expect(saveChannelVideo("telegram", PNG_BYTES, "photo.png", dir)).toBeNull();
    expect(saveChannelMedia("discord", PNG_BYTES, "photo.png", dir)?.endsWith(".png")).toBe(true);
    expect(saveChannelMedia("discord", MP4_BYTES, "clip.mp4", dir)?.endsWith(".mp4")).toBe(true);
  });

  it("downloads videos with kind validation", async () => {
    const dir = makeTmpDir();
    const saved = await downloadChannelMedia("discord", "https://files.example/clip.mp4", {
      filename: "clip.mp4",
      dir,
      kind: "video",
      fetchImpl: (async () => new Response(MP4_BYTES, { status: 200 })) as unknown as typeof fetch,
    });
    expect(saved).not.toBeNull();
    expect(saved!.endsWith(".mp4")).toBe(true);

    const wrongKind = await downloadChannelMedia("discord", "https://files.example/clip.mp4", {
      filename: "clip.mp4",
      dir,
      kind: "image",
      fetchImpl: (async () => new Response(MP4_BYTES, { status: 200 })) as unknown as typeof fetch,
    });
    expect(wrongKind).toBeNull();
  });
});
