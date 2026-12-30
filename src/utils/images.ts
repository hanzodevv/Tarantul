import { existsSync, readFileSync } from "node:fs";

/** Rough per-image prompt-token cost used for context budgeting. */
export const IMAGE_TOKEN_ESTIMATE = 1024;

export interface LazyImageBlock {
  type: "lazy_image";
  /** Local file path for file-backed images. */
  path?: string;
  /** Inline base64 payload (e.g. an MCP image block). */
  data?: string;
  /** MIME type for inline payloads. */
  mime?: string;
  /** Already-formed URL/data-URL source (e.g. API image_url input). */
  url?: string;
}

export interface ResolvedImageBlock {
  type: "image_url";
  image_url: { url: string };
  _meta?: { path?: string };
}

/** True when the resolved model modalities include image input. */
export function modalitiesIncludeImage(modalities?: readonly string[] | null): boolean {
  return Array.isArray(modalities) && modalities.includes("image");
}

/** Detect supported raster image formats from file magic bytes. */
export function detectImageMime(buf: Buffer): string | null {
  if (buf.length >= 4) {
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return "image/png";
    }
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return "image/gif";
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString() === "RIFF" &&
    buf.subarray(8, 12).toString() === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

/** File extension for a supported image MIME type. */
export function imageExtensionForMime(mime: string | null): string {
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/gif") return "gif";
  if (mime === "image/webp") return "webp";
  return "png";
}

/** Text placeholder standing in for an image block that cannot be sent. */
export function imagePlaceholder(path?: string, unsupported = false): string {
  if (unsupported) {
    return path
      ? `[image: ${path} — not sent: active model has no image input]`
      : "[image omitted — active model has no image input]";
  }
  return path ? `[image: ${path}]` : "[image omitted]";
}

const resolvedCache = new WeakMap<LazyImageBlock, ResolvedImageBlock | null>();

/**
 * Resolve a lazy image block on first use. The cache lives in a WeakMap so
 * base64 never attaches to the message object (and is never persisted).
 */
export function resolveLazyImage(block: LazyImageBlock): ResolvedImageBlock | null {
  if (resolvedCache.has(block)) return resolvedCache.get(block) ?? null;

  let resolved: ResolvedImageBlock | null = null;
  if (block.url) {
    resolved = {
      type: "image_url",
      image_url: { url: block.url },
      ...(block.path ? { _meta: { path: block.path } } : {}),
    };
  } else if (block.data) {
    const mime = block.mime ?? "image/png";
    resolved = {
      type: "image_url",
      image_url: { url: `data:${mime};base64,${block.data}` },
    };
  } else if (block.path) {
    try {
      if (existsSync(block.path)) {
        const raw = readFileSync(block.path);
        const mime = detectImageMime(raw);
        if (mime) {
          resolved = {
            type: "image_url",
            image_url: { url: `data:${mime};base64,${raw.toString("base64")}` },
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
 * Materialize any LazyImageBlocks in a message content list.
 * Returns a new array only if any lazy blocks were present; otherwise same ref.
 */
export function materializeContent(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  let changed = false;
  const result: unknown[] = [];
  for (const item of content) {
    if (
      typeof item === "object" &&
      item !== null &&
      (item as Record<string, unknown>)["type"] === "lazy_image"
    ) {
      const block = item as LazyImageBlock;
      const resolved = resolveLazyImage(block);
      result.push(resolved ?? { type: "text", text: imagePlaceholder(block.path) });
      changed = true;
    } else {
      result.push(item);
    }
  }
  return changed ? result : content;
}

/**
 * Replace image blocks (`lazy_image` / `image_url`) with text placeholders.
 * Conditional-copy: returns the same content reference when no images exist.
 */
export function stripImageBlocks(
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
      if (type === "lazy_image") {
        const path = typeof block["path"] === "string" ? block["path"] : undefined;
        result.push({
          type: "text",
          text: imagePlaceholder(path, opts.reason === "unsupported"),
        });
        changed = true;
        continue;
      }
      if (type === "image_url" || type === "image") {
        const meta = block["_meta"] as Record<string, unknown> | undefined;
        const path = typeof meta?.["path"] === "string" ? meta["path"] : undefined;
        result.push({
          type: "text",
          text: imagePlaceholder(path, opts.reason === "unsupported"),
        });
        changed = true;
        continue;
      }
    }
    result.push(item);
  }
  return changed ? result : content;
}

/** Whether a content value contains any image block. */
export function hasImageBlocks(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  for (const item of content) {
    if (typeof item !== "object" || item === null) continue;
    const type = (item as Record<string, unknown>)["type"];
    if (type === "lazy_image" || type === "image_url" || type === "image") return true;
  }
  return false;
}
