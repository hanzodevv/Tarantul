import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { getMediaDir } from "../config/paths.js";
import { imageExtensionForMime } from "../utils/images.js";
import { logger } from "../utils/logger.js";
import { type MediaKind, detectMediaMime } from "../utils/media.js";
import { videoExtensionForMime } from "../utils/video.js";

/** Hard cap on a single inbound image download (20 MB). */
export const MAX_CHANNEL_MEDIA_BYTES = 20 * 1024 * 1024;

/** Hard cap on a single inbound video download (50 MB). */
export const MAX_CHANNEL_VIDEO_BYTES = 50 * 1024 * 1024;

const MEDIA_EXT_RE = /\.(png|jpe?g|gif|webp|mp4|m4v|mov|webm|mkv|avi|mpe?g|flv|wmv|3g[2p]|ogv)$/i;

/** Whether a filename carries a supported image/video extension. */
export function isMediaFilename(name: string): boolean {
  return MEDIA_EXT_RE.test(name);
}

function maxBytesForKind(kind: MediaKind): number {
  return kind === "video" ? MAX_CHANNEL_VIDEO_BYTES : MAX_CHANNEL_MEDIA_BYTES;
}

/** Persist an image/video buffer under the channel's media dir. */
export function saveChannelMedia(
  channel: string,
  data: Uint8Array | Buffer,
  filename?: string,
  dir?: string,
  expectedKind?: MediaKind,
): string | null {
  try {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (buf.length === 0) return null;
    const detected = detectMediaMime(buf);
    if (!detected) return null;
    if (expectedKind && detected.kind !== expectedKind) return null;
    if (buf.length > maxBytesForKind(detected.kind)) return null;

    const fallback = detected.kind === "video" ? "video" : "image";
    const rawName = (filename ?? fallback).split("/").pop() ?? fallback;
    const safeBase = rawName.replace(/[^\w.-]+/g, "_").slice(-80) || fallback;
    const stem = safeBase.replace(/\.[^.]+$/, "") || fallback;
    const ext =
      detected.kind === "video"
        ? videoExtensionForMime(detected.mime)
        : imageExtensionForMime(detected.mime);
    const name = `${Date.now()}-${randomBytes(4).toString("hex")}-${stem}.${ext}`;
    const targetDir = dir ?? getMediaDir(channel);
    const path = join(targetDir, name);
    writeFileSync(path, buf);
    return path;
  } catch (err) {
    logger.warn({ err, channel }, "Failed to save channel media");
    return null;
  }
}

/** Persist an image buffer under the channel's media dir; null for non-images. */
export function saveChannelImage(
  channel: string,
  data: Uint8Array | Buffer,
  filename?: string,
  dir?: string,
): string | null {
  return saveChannelMedia(channel, data, filename, dir, "image");
}

/** Persist a video buffer under the channel's media dir; null for non-videos. */
export function saveChannelVideo(
  channel: string,
  data: Uint8Array | Buffer,
  filename?: string,
  dir?: string,
): string | null {
  return saveChannelMedia(channel, data, filename, dir, "video");
}

/** Download a media URL and persist it locally; returns null on failure. */
export async function downloadChannelMedia(
  channel: string,
  url: string,
  opts: {
    headers?: Record<string, string>;
    filename?: string;
    maxBytes?: number;
    dir?: string;
    fetchImpl?: typeof fetch;
    kind?: MediaKind;
  } = {},
): Promise<string | null> {
  try {
    const fetchFn = opts.fetchImpl ?? fetch;
    const res = await fetchFn(url, opts.headers ? { headers: opts.headers } : undefined);
    if (!res.ok) {
      logger.warn({ channel, status: res.status }, "Channel media download failed");
      return null;
    }
    const arrayBuf = await res.arrayBuffer();
    const maxBytes =
      opts.maxBytes ?? (opts.kind === "image" ? MAX_CHANNEL_MEDIA_BYTES : MAX_CHANNEL_VIDEO_BYTES);
    if (arrayBuf.byteLength > maxBytes) {
      logger.warn({ channel, bytes: arrayBuf.byteLength }, "Channel media exceeds size limit");
      return null;
    }
    return saveChannelMedia(channel, new Uint8Array(arrayBuf), opts.filename, opts.dir, opts.kind);
  } catch (err) {
    logger.warn({ err, channel }, "Channel media download failed");
    return null;
  }
}

/** Download an image URL and persist it locally; returns null on any failure. */
export async function downloadChannelImage(
  channel: string,
  url: string,
  opts: {
    headers?: Record<string, string>;
    filename?: string;
    maxBytes?: number;
    dir?: string;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<string | null> {
  return downloadChannelMedia(channel, url, { ...opts, kind: "image" });
}

/** Download a video URL and persist it locally; returns null on any failure. */
export async function downloadChannelVideo(
  channel: string,
  url: string,
  opts: {
    headers?: Record<string, string>;
    filename?: string;
    maxBytes?: number;
    dir?: string;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<string | null> {
  return downloadChannelMedia(channel, url, { ...opts, kind: "video" });
}
