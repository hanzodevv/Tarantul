import { existsSync, readFileSync } from "node:fs";

/** Rough per-video prompt-token cost used for context budgeting. */
export const VIDEO_TOKEN_ESTIMATE = 4096;

export interface LazyVideoBlock {
  type: "lazy_video";
  /** Local file path for file-backed videos. */
  path?: string;
  /** Inline base64 payload. */
  data?: string;
  /** MIME type for inline payloads. */
  mime?: string;
  /** Already-formed URL/data-URL source. */
  url?: string;
}

export interface ResolvedVideoBlock {
  type: "video_url";
  video_url: { url: string };
  _meta?: { path?: string };
}

/** True when the resolved model modalities include video input. */
export function modalitiesIncludeVideo(modalities?: readonly string[] | null): boolean {
  return Array.isArray(modalities) && modalities.includes("video");
}

/** Detect common video container formats from magic bytes. */
export function detectVideoMime(buf: Buffer): string | null {
  if (buf.length >= 12) {
    // ISO Base Media File Format: MP4, MOV, 3GP, M4V.
    if (buf.subarray(4, 8).toString("latin1") === "ftyp") {
      const brand = buf.subarray(8, 12).toString("latin1");
      if (brand === "qt  ") return "video/quicktime";
      if (brand.startsWith("3gp") || brand.startsWith("3g2")) return "video/3gpp";
      return "video/mp4";
    }
    if (
      buf.subarray(0, 4).toString("latin1") === "RIFF" &&
      buf.subarray(8, 12).toString("latin1") === "AVI "
    ) {
      return "video/x-msvideo";
    }
  }
  if (buf.length >= 8) {
    // EBML: WebM vs Matroska.
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
      const head = buf.subarray(0, Math.min(buf.length, 64)).toString("latin1").toLowerCase();
      return head.includes("webm") ? "video/webm" : "video/x-matroska";
    }
    // ASF / WMV.
    if (
      buf[0] === 0x30 &&
      buf[1] === 0x26 &&
      buf[2] === 0xb2 &&
      buf[3] === 0x75 &&
      buf[4] === 0x8e &&
      buf[5] === 0x66 &&
      buf[6] === 0xcf &&
      buf[7] === 0x11
    ) {
      return "video/x-ms-wmv";
    }
  }
  if (buf.length >= 4) {
    if (buf[0] === 0x46 && buf[1] === 0x4c && buf[2] === 0x56) return "video/x-flv";
    if (
      buf[0] === 0x00 &&
      buf[1] === 0x00 &&
      buf[2] === 0x01 &&
      (buf[3] === 0xba || buf[3] === 0xb3)
    ) {
      return "video/mpeg";
    }
  }
  return null;
}

/** File extension for a supported video MIME type. */
export function videoExtensionForMime(mime: string | null): string {
  if (mime === "video/quicktime") return "mov";
  if (mime === "video/webm") return "webm";
  if (mime === "video/x-matroska") return "mkv";
  if (mime === "video/x-msvideo") return "avi";
  if (mime === "video/mpeg") return "mpg";
  if (mime === "video/x-flv") return "flv";
  if (mime === "video/x-ms-wmv") return "wmv";
  if (mime === "video/3gpp") return "3gp";
  return "mp4";
}

/** Text placeholder standing in for a video block that cannot be sent. */
export function videoPlaceholder(path?: string, unsupported = false): string {
  if (unsupported) {
    return path
      ? `[video: ${path} — not sent: active model has no video input]`
      : "[video omitted — active model has no video input]";
  }
  return path ? `[video: ${path}]` : "[video omitted]";
}

const resolvedCache = new WeakMap<LazyVideoBlock, ResolvedVideoBlock | null>();

/**
 * Resolve a lazy video block on first use. Cached in a WeakMap so base64 never
 * attaches to the message object (and is never persisted).
 */
export function resolveLazyVideo(block: LazyVideoBlock): ResolvedVideoBlock | null {
  if (resolvedCache.has(block)) return resolvedCache.get(block) ?? null;

  let resolved: ResolvedVideoBlock | null = null;
  if (block.url) {
    resolved = {
      type: "video_url",
      video_url: { url: block.url },
      ...(block.path ? { _meta: { path: block.path } } : {}),
    };
  } else if (block.data) {
    const mime = block.mime ?? "video/mp4";
    resolved = {
      type: "video_url",
      video_url: { url: `data:${mime};base64,${block.data}` },
    };
  } else if (block.path) {
    try {
      if (existsSync(block.path)) {
        const raw = readFileSync(block.path);
        const mime = detectVideoMime(raw);
        if (mime) {
          resolved = {
            type: "video_url",
            video_url: { url: `data:${mime};base64,${raw.toString("base64")}` },
            _meta: { path: block.path },
          };
        }
      }
    } catch {
      resolved = null;
    }
  }

  resolvedCache.set(block, resolved);
  return resolved;
}

/**
 * Materialize any LazyVideoBlocks in a message content list.
 * Returns a new array only if any lazy blocks were present; otherwise same ref.
 */
export function materializeVideoContent(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  let changed = false;
  const result: unknown[] = [];
  for (const item of content) {
    if (
      typeof item === "object" &&
      item !== null &&
      (item as Record<string, unknown>)["type"] === "lazy_video"
    ) {
      const block = item as LazyVideoBlock;
      const resolved = resolveLazyVideo(block);
      result.push(resolved ?? { type: "text", text: videoPlaceholder(block.path) });
      changed = true;
    } else {
      result.push(item);
    }
  }
  return changed ? result : content;
}

/**
 * Replace video blocks (`lazy_video` / `video_url`) with text placeholders.
 * Conditional-copy: returns the same content reference when no videos exist.
 */
export function stripVideoBlocks(
  content: unknown,
  opts: { reason?: "unsupported" | "omitted" } = {},
): unknown {
  if (!Array.isArray(content)) return content;
  let changed = false;
  const result: unknown[] = [];
  for (const item of content) {
    if (typeof item === "object" && item !== null && !Array.isArray(item)) {
      const block = item as Record<string, unknown>;
      const type = block["type"];
      if (type === "lazy_video") {
        const path = typeof block["path"] === "string" ? block["path"] : undefined;
        result.push({
          type: "text",
          text: videoPlaceholder(path, opts.reason === "unsupported"),
        });
        changed = true;
        continue;
      }
      if (type === "video_url" || type === "video") {
        const meta = block["_meta"] as Record<string, unknown> | undefined;
        const path = typeof meta?.["path"] === "string" ? meta["path"] : undefined;
        result.push({
          type: "text",
          text: videoPlaceholder(path, opts.reason === "unsupported"),
        });
        changed = true;
        continue;
      }
    }
    result.push(item);
  }
  return changed ? result : content;
}

/** Whether a content value contains any video block. */
export function hasVideoBlocks(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  for (const item of content) {
    if (typeof item !== "object" || item === null) continue;
    const type = (item as Record<string, unknown>)["type"];
    if (type === "lazy_video" || type === "video_url" || type === "video") return true;
  }
  return false;
}
