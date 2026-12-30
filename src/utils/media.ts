import { closeSync, openSync, readSync } from "node:fs";
import {
  type LazyImageBlock,
  detectImageMime,
  imagePlaceholder,
  materializeContent as materializeImageContent,
  resolveLazyImage,
  stripImageBlocks,
} from "./images.js";
import {
  type LazyVideoBlock,
  detectVideoMime,
  materializeVideoContent,
  resolveLazyVideo,
  stripVideoBlocks,
  videoPlaceholder,
} from "./video.js";

export type MediaKind = "image" | "video";

export interface MediaCapabilities {
  images: boolean;
  videos: boolean;
}

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp"]);
const VIDEO_EXTENSIONS = new Set([
  "mp4",
  "m4v",
  "mov",
  "webm",
  "mkv",
  "avi",
  "mpg",
  "mpeg",
  "flv",
  "wmv",
  "3gp",
  "3g2",
  "ogv",
]);

/** Detect an image or video MIME type from magic bytes. */
export function detectMediaMime(buf: Buffer): { kind: MediaKind; mime: string } | null {
  const image = detectImageMime(buf);
  if (image) return { kind: "image", mime: image };
  const video = detectVideoMime(buf);
  if (video) return { kind: "video", mime: video };
  return null;
}

/** Classify a local media file by magic bytes (falling back to extension). */
export function classifyMediaFile(path: string): MediaKind | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const head = Buffer.alloc(64);
    const bytesRead = readSync(fd, head, 0, head.length, 0);
    const media = detectMediaMime(head.subarray(0, bytesRead));
    if (media) return media.kind;
  } catch {
    /* fall through to extension */
  } finally {
    if (fd !== null) closeSync(fd);
  }

  const dot = path.lastIndexOf(".");
  const ext = dot >= 0 ? path.slice(dot + 1).toLowerCase() : "";
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  return null;
}

/** Materialize all lazy image/video blocks (without modality gating). */
export function materializeContent(content: unknown): unknown {
  return materializeVideoContent(materializeImageContent(content));
}

/**
 * Prepare content for the provider according to the active model's media
 * capabilities: supported lazy media resolves to provider URL blocks;
 * unsupported media becomes a text placeholder.
 */
export function materializeForModalities(content: unknown, caps: MediaCapabilities): unknown {
  if (!Array.isArray(content)) return content;
  let changed = false;
  const result: unknown[] = [];
  for (const item of content) {
    if (typeof item === "object" && item !== null && !Array.isArray(item)) {
      const block = item as Record<string, unknown>;
      const type = block["type"];
      if (type === "lazy_image") {
        changed = true;
        if (caps.images) {
          const resolved = resolveLazyImage(block as unknown as LazyImageBlock);
          result.push(
            resolved ?? {
              type: "text",
              text: imagePlaceholder(typeof block["path"] === "string" ? block["path"] : undefined),
            },
          );
        } else {
          result.push({
            type: "text",
            text: imagePlaceholder(
              typeof block["path"] === "string" ? block["path"] : undefined,
              true,
            ),
          });
        }
        continue;
      }
      if (type === "lazy_video") {
        changed = true;
        if (caps.videos) {
          const resolved = resolveLazyVideo(block as unknown as LazyVideoBlock);
          result.push(
            resolved ?? {
              type: "text",
              text: videoPlaceholder(typeof block["path"] === "string" ? block["path"] : undefined),
            },
          );
        } else {
          result.push({
            type: "text",
            text: videoPlaceholder(
              typeof block["path"] === "string" ? block["path"] : undefined,
              true,
            ),
          });
        }
        continue;
      }
      if (type === "image_url" || type === "image") {
        if (!caps.images) {
          const meta = block["_meta"] as Record<string, unknown> | undefined;
          const path = typeof meta?.["path"] === "string" ? meta["path"] : undefined;
          result.push({ type: "text", text: imagePlaceholder(path, true) });
          changed = true;
          continue;
        }
      }
      if (type === "video_url" || type === "video") {
        if (!caps.videos) {
          const meta = block["_meta"] as Record<string, unknown> | undefined;
          const path = typeof meta?.["path"] === "string" ? meta["path"] : undefined;
          result.push({ type: "text", text: videoPlaceholder(path, true) });
          changed = true;
          continue;
        }
      }
    }
    result.push(item);
  }
  return changed ? result : content;
}

/**
 * Strip unsupported image/video blocks while leaving supported lazy blocks
 * untouched (used before storing tool results in the message buffer).
 */
export function stripUnsupportedMedia(content: unknown, caps: MediaCapabilities): unknown {
  if (!Array.isArray(content)) return content;
  let changed = false;
  const result: unknown[] = [];
  for (const item of content) {
    if (typeof item === "object" && item !== null && !Array.isArray(item)) {
      const block = item as Record<string, unknown>;
      const type = block["type"];
      if (type === "lazy_image" || type === "image_url" || type === "image") {
        if (!caps.images) {
          const meta = block["_meta"] as Record<string, unknown> | undefined;
          const path =
            typeof block["path"] === "string"
              ? block["path"]
              : typeof meta?.["path"] === "string"
                ? meta["path"]
                : undefined;
          result.push({ type: "text", text: imagePlaceholder(path, true) });
          changed = true;
          continue;
        }
      } else if (type === "lazy_video" || type === "video_url" || type === "video") {
        if (!caps.videos) {
          const meta = block["_meta"] as Record<string, unknown> | undefined;
          const path =
            typeof block["path"] === "string"
              ? block["path"]
              : typeof meta?.["path"] === "string"
                ? meta["path"]
                : undefined;
          result.push({ type: "text", text: videoPlaceholder(path, true) });
          changed = true;
          continue;
        }
      }
    }
    result.push(item);
  }
  return changed ? result : content;
}

/** Strip every image/video block (provider fallback when media is rejected). */
export function stripAllMediaBlocks(
  content: unknown,
  opts: { reason?: "unsupported" | "omitted" } = {},
): unknown {
  return stripVideoBlocks(stripImageBlocks(content, opts), opts);
}

/** Whether a content value contains any image or video block. */
export function hasMediaBlocks(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  for (const item of content) {
    if (typeof item !== "object" || item === null) continue;
    const type = (item as Record<string, unknown>)["type"];
    if (
      type === "lazy_image" ||
      type === "image_url" ||
      type === "image" ||
      type === "lazy_video" ||
      type === "video_url" ||
      type === "video"
    ) {
      return true;
    }
  }
  return false;
}
