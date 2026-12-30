import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { getMediaDir } from "../config/paths.js";
import { detectImageMime, imageExtensionForMime } from "../utils/images.js";
import { logger } from "../utils/logger.js";

/** Hard cap on a single inbound image download (20 MB). */
export const MAX_CHANNEL_MEDIA_BYTES = 20 * 1024 * 1024;

/** Persist an image buffer under the channel's media dir; null for non-images. */
export function saveChannelImage(
  channel: string,
  data: Uint8Array | Buffer,
  filename?: string,
  dir?: string,
): string | null {
  try {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (buf.length === 0 || buf.length > MAX_CHANNEL_MEDIA_BYTES) return null;
    const mime = detectImageMime(buf);
    if (!mime) return null;

    const rawName = (filename ?? "image").split("/").pop() ?? "image";
    const safeBase = rawName.replace(/[^\w.-]+/g, "_").slice(-80) || "image";
    const stem = safeBase.replace(/\.[^.]+$/, "") || "image";
    const ext = imageExtensionForMime(mime);
    const name = `${Date.now()}-${randomBytes(4).toString("hex")}-${stem}.${ext}`;
    const targetDir = dir ?? getMediaDir(channel);
    const path = join(targetDir, name);
    writeFileSync(path, buf);
    return path;
  } catch (err) {
    logger.warn({ err, channel }, "Failed to save channel image");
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
  try {
    const fetchFn = opts.fetchImpl ?? fetch;
    const res = await fetchFn(url, opts.headers ? { headers: opts.headers } : undefined);
    if (!res.ok) {
      logger.warn({ channel, status: res.status }, "Channel image download failed");
      return null;
    }
    const arrayBuf = await res.arrayBuffer();
    const maxBytes = opts.maxBytes ?? MAX_CHANNEL_MEDIA_BYTES;
    if (arrayBuf.byteLength > maxBytes) {
      logger.warn({ channel, bytes: arrayBuf.byteLength }, "Channel image exceeds size limit");
      return null;
    }
    return saveChannelImage(channel, new Uint8Array(arrayBuf), opts.filename, opts.dir);
  } catch (err) {
    logger.warn({ err, channel }, "Channel image download failed");
    return null;
  }
}
