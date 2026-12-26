import sharp from "sharp";

import { isAnimatedPhoto } from "@/adapters/pilot/collection-photo";
import type { MediaAnswer, MediaRefusalCode } from "@/domains/pilot/media/port";

/**
 * Writes an uploaded photo again as WebP, so the stored file holds the picture and nothing else: no location, camera
 * data, comment or bytes after the end. The file as sent is never stored.
 */

/** Enough for a phone screen at full zoom, at about 0.1 to 0.3 MB for a photo. */
export const STORED_MAX_SIDE = 2048;
/** Takes the 50-megapixel photos that phones make. A larger one needs too much memory to open. */
export const SOURCE_MAX_PIXELS = 64_000_000;
/** How many photos one server process opens at the same time. A large one can need 175 MB. */
export const AT_ONCE = 2;

export type RewrittenPhoto = { bytes: Uint8Array; width: number; height: number };

const refuse = (refusal: MediaRefusalCode) => ({ ok: false, refusal }) as const;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const HEIF_BRANDS = ["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs", "mif1", "msf1"];

/** Goes by the first bytes: the name and the type that the browser sends prove nothing. */
function kindOf(file: Uint8Array): "jpeg" | "png" | "webp" | "heic" | null {
  const text = (from: number, to: number) => String.fromCharCode(...file.subarray(from, to));
  if (file[0] === 0xff && file[1] === 0xd8 && file[2] === 0xff) return "jpeg";
  if (PNG.every((byte, index) => file[index] === byte)) return "png";
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "webp";
  if (text(4, 8) !== "ftyp") return null;
  // AVIF shares the general brands with HEIC, and only its own brand tells them apart.
  const brands: string[] = [];
  for (let from = 8; from < Math.min(file[2] * 256 + file[3], 256); from += 4) brands.push(text(from, from + 4));
  return !brands.includes("avif") && !brands.includes("avis") && brands.some((brand) => HEIF_BRANDS.includes(brand)) ? "heic" : null;
}

let open = 0;

export async function rewritePhoto(file: Uint8Array): Promise<MediaAnswer<RewrittenPhoto>> {
  const kind = kindOf(file);
  if (kind === null) return refuse("MEDIA_FILE_NOT_PHOTO");
  if (kind === "heic") return refuse("MEDIA_FILE_HEIC");
  if (open >= AT_ONCE) return refuse("MEDIA_BUSY");
  open += 1;
  try {
    // Reads the header alone, so the limit is checked before anything is opened.
    const { width, height, pages = 1 } = await sharp(file, { limitInputPixels: false }).metadata();
    if (width * height > SOURCE_MAX_PIXELS) return refuse("MEDIA_FILE_TOO_MANY_PIXELS");
    if (pages > 1 || (kind === "png" && isAnimatedPhoto(file, "image/png"))) return refuse("MEDIA_FILE_MOVING");
    // Some phones write files that only cause a warning. A file that is cut off is an error.
    const { data, info } = await sharp(file, { limitInputPixels: SOURCE_MAX_PIXELS, failOn: "error" })
      .timeout({ seconds: 10 })
      .autoOrient()
      .resize({ width: STORED_MAX_SIDE, height: STORED_MAX_SIDE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    return { ok: true, value: { bytes: new Uint8Array(data), width: info.width, height: info.height } };
  } catch (error) {
    return refuse(error instanceof Error && error.message.startsWith("timeout") ? "MEDIA_BUSY" : "MEDIA_FILE_DAMAGED");
  } finally {
    open -= 1;
  }
}
