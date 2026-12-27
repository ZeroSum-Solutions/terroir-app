import sharp, { type Metadata } from "sharp";

import type { MediaAnswer, MediaRefusalCode } from "@/domains/pilot/media/port";
import { isMovingWebp, jpegParts, pngParts } from "./picture-parts";

/**
 * Writes an uploaded photo again as WebP, so the stored file holds the picture and nothing else: no location, camera
 * data, comment, bytes after the end or colours under a transparent part. The file as sent is never stored.
 * Every API route that opens a person's photo does it here, so that `AT_ONCE` holds for the whole server process.
 */

/** Enough for a phone screen at full zoom, at about 0.1 to 0.3 MB for a photo and about 1 MB for a very busy one. */
export const STORED_MAX_SIDE = 2048;
/** Takes the 50-megapixel photos that phones make. */
export const SOURCE_MAX_PIXELS = 64_000_000;
/** Takes the panoramas that phones make. Several whole rows are held at once, so a few very long ones would take gigabytes. */
export const SOURCE_MAX_SIDE = 16_384;
/**
 * The most memory for an opened photo, if it is held whole. That happens when it is interlaced or a JPEG in several passes,
 * and nobody needs more than 3 bytes for each of the pixels above. A small file can ask for far more, with transparency, 16 bits
 * a colour, or a JPEG in several passes with every colour at full size.
 */
export const SOURCE_MAX_MEMORY = SOURCE_MAX_PIXELS * 3;
/** How many photos one server process opens at the same time. Each can take about 275 MB, and that sets this number. */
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

/**
 * Whether opening this photo would take too much, by its header. `valuesPerPixel` is only known for a JPEG. The library says "4:2:0"
 * also of files that hold twice as much, so the frame's own numbers count.
 */
function isTooLarge({ width, height, channels, depth, format, isProgressive }: Metadata, valuesPerPixel: number = channels): boolean {
  const bytesEach = format === "jpeg" && isProgressive ? valuesPerPixel * 2 : channels * (depth === "ushort" ? 2 : 1);
  return Math.max(width, height) > SOURCE_MAX_SIDE || width * height > SOURCE_MAX_PIXELS || width * height * bytesEach > SOURCE_MAX_MEMORY;
}

let open = 0;

/** `onOpen` is called when there is a place to open the photo, so that a refusal for want of one costs its owner nothing. */
export async function rewritePhoto(file: Uint8Array, onOpen: () => void = () => {}): Promise<MediaAnswer<RewrittenPhoto>> {
  const kind = kindOf(file);
  if (kind === null) return refuse("MEDIA_FILE_NOT_PHOTO");
  if (kind === "heic") return refuse("MEDIA_FILE_HEIC");
  if (kind === "webp" && isMovingWebp(file)) return refuse("MEDIA_FILE_MOVING");
  if (open >= AT_ONCE) return refuse("MEDIA_BUSY");
  open += 1;
  try {
    onOpen();
    const parts = kind === "jpeg" ? jpegParts(file) : kind === "png" ? pngParts(file) : { bytes: file };
    if ("refusal" in parts) return refuse(parts.refusal);
    const picture = parts.bytes;
    const header = await sharp(picture, { limitInputPixels: false }).metadata(); // opens nothing yet
    if (isTooLarge(header, parts.valuesPerPixel)) return refuse("MEDIA_FILE_TOO_MANY_PIXELS");
    if ((header.pages ?? 1) > 1) return refuse("MEDIA_FILE_MOVING");
    // Some phones write files that only cause a warning. A file that is cut off is an error.
    const { data, info } = await sharp(picture, { limitInputPixels: SOURCE_MAX_PIXELS, failOn: "error" })
      .timeout({ seconds: 10 }) // Can't stop the opening of a photo that is turned, interlaced or in several passes. The limits above bound that.
      .autoOrient()
      .flatten({ background: "#ffffff" })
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
