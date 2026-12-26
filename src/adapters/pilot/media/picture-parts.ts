import type { MediaRefusalCode } from "@/domains/pilot/media/port";

/**
 * Goes through a JPEG or PNG file without decoding it, and gives back only the parts that its picture needs. The decoder
 * never sees the rest. A small file can otherwise fill the server's memory with packed text, or keep it busy for minutes with
 * thousands of passes over one picture.
 */

/** Cameras and editors write up to about 20 passes. Each pass goes over the whole picture again. */
export const JPEG_MAX_PASSES = 50;

/** `valuesPerPixel` is how many values a JPEG holds for each pixel: 3 with every colour at full size, 1.5 for most photos. */
type Parts = { bytes: Uint8Array; valuesPerPixel?: number } | { refusal: MediaRefusalCode };

const view = (file: Uint8Array) => Buffer.from(file.buffer, file.byteOffset, file.byteLength);

/** The kept stretches of a file. Neighbours become one, because a file can have a million parts. */
class Kept {
  private readonly stretches: [from: number, to: number][] = [];
  constructor(private readonly file: Buffer) {}
  add(from: number, to: number): void {
    const last = this.stretches.at(-1);
    if (last?.[1] === from) last[1] = to;
    else this.stretches.push([from, to]);
  }
  bytes = () => Buffer.concat(this.stretches.map(([from, to]) => this.file.subarray(from, to)));
}

/** What a JPEG may say about its picture besides the picture: its density, which way is up, its colours. */
const JPEG_NOTES: Record<number, string> = { 0xe0: "JFIF\0", 0xe1: "Exif\0\0", 0xe2: "ICC_PROFILE\0", 0xee: "Adobe" };
const [START, END, PASS] = [0xd8, 0xd9, 0xda];
/** The part that gives the picture's size and, for each colour, how many values it has across and down. */
const isFrame = (mark: number) => mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark);
function frameValues(frame: Buffer): number {
  const colours = Array.from({ length: Math.floor((frame.length - 10) / 3) }, (_, index) => frame[11 + index * 3]);
  const [across, down] = [colours.map((size) => size >> 4), colours.map((size) => size & 15)];
  return colours.reduce((sum, _, index) => sum + across[index] * down[index], 0) / (Math.max(...across) * Math.max(...down));
}
/** Marks without a length: the marks between blocks of data, and one that means nothing. */
const isBare = (mark: number) => (mark >= 0xd0 && mark <= START) || mark === 0x01;

export function jpegParts(source: Uint8Array): Parts {
  const file = view(source);
  const kept = new Kept(file);
  kept.add(0, 2);
  let passes = 0;
  let valuesPerPixel: number | undefined;
  let at = 2;
  while (at < file.length) {
    // As the decoder does: a mark is 0xff and then neither 0xff nor 0. What comes before it is data, or stray bytes.
    let mark = at;
    while (mark < file.length && !(file[mark] === 0xff && file[mark + 1] !== 0xff && file[mark + 1] !== 0)) mark += 1;
    const kind = file[mark + 1];
    const end = kind === END || isBare(kind) ? mark + 2 : mark + 2 + file[mark + 2] * 256 + file[mark + 3];
    // Cut off in the middle. The decoder says whether enough is left.
    if (!(end <= file.length)) {
      kept.add(at, file.length);
      break;
    }
    if (kind === PASS && (passes += 1) > JPEG_MAX_PASSES) return { refusal: "MEDIA_FILE_DAMAGED" };
    if (isFrame(kind)) valuesPerPixel ??= frameValues(file.subarray(mark, end)); // the decoder refuses a second one
    const note = JPEG_NOTES[kind];
    const isNote = (kind >= 0xe0 && kind <= 0xef) || kind === 0xfe;
    const isNeeded = !isNote || (note !== undefined && file.toString("latin1", mark + 4, mark + 4 + note.length) === note);
    kept.add(at, isNeeded ? end : mark);
    // What follows the end is another picture, such as the brightness map of an HDR photo, or no picture at all.
    if (kind === END) break;
    at = end;
  }
  return { bytes: kept.bytes(), valuesPerPixel };
}

const PNG_PARTS = new Set(["IHDR", "PLTE", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "eXIf", "IDAT", "IEND"]);

export function pngParts(source: Uint8Array): Parts {
  const file = view(source);
  const kept = new Kept(file);
  kept.add(0, 8);
  const seen = new Set<string>();
  for (let at = 8; at + 12 <= file.length;) {
    const kind = file.toString("latin1", at + 4, at + 8);
    const end = at + 12 + file.readUInt32BE(at);
    if (kind === "acTL") return { refusal: "MEDIA_FILE_MOVING" };
    // Only the data may come in more than one part.
    if (PNG_PARTS.has(kind) && (kind === "IDAT" || !seen.has(kind))) kept.add(at, end);
    seen.add(kind);
    if (kind === "IEND") break;
    at = end;
  }
  return { bytes: kept.bytes() };
}
