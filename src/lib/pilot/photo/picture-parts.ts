import type { MediaRefusalCode } from "@/domains/pilot/media/port";

/**
 * Goes through a JPEG or PNG file without decoding it, and gives back only the parts that its picture needs. The decoder
 * never sees the rest. A small file can otherwise fill the server's memory with packed text, or keep it busy for minutes with
 * thousands of passes over one picture.
 */

/** Cameras and editors write up to about 20 passes. Each pass goes over the whole picture again. */
export const JPEG_MAX_PASSES = 50;
/**
 * A colour profile comes in up to 255 parts, and a photo has a few other notes. The library holds each note in memory, at many times
 * the size of a small one: a file full of them took about 700 MB. A file with more is refused, because without its later notes the
 * photo could be stored on its side or in wrong colours.
 */
export const JPEG_MAX_NOTES = 300;

/** `valuesPerPixel` is how many values a JPEG holds for each pixel: 3 with every colour at full size, 1.5 for most photos. */
type Parts = { bytes: Uint8Array; valuesPerPixel?: number } | { refusal: MediaRefusalCode };

const view = (file: Uint8Array) => Buffer.from(file.buffer, file.byteOffset, file.byteLength);

/** The kept parts of a file, copied one after another. A list of them would take far more memory: a file can have millions. */
class Kept {
  private readonly copy: Buffer;
  private length = 0;
  constructor(private readonly file: Buffer) { this.copy = Buffer.allocUnsafe(file.length); }
  add(from: number, to: number): void { this.length += this.file.copy(this.copy, this.length, from, to); }
  bytes = () => this.copy.subarray(0, this.length);
}

/** What a JPEG may say about its picture besides the picture: its density, which way is up, its colours. */
const JPEG_NOTES: Record<number, string> = { 0xe0: "JFIF\0", 0xe1: "Exif\0\0", 0xe2: "ICC_PROFILE\0", 0xee: "Adobe" };
const [START, END, PASS] = [0xd8, 0xd9, 0xda];
/** The part that gives the picture's size and, for each colour, how many values it has across and down. */
const isFrame = (mark: number) => mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark);
/** The values for each pixel, or null for a frame that makes no sense. The decoder refuses the same ones. */
function frameValues(frame: Buffer): number | null {
  const colours = Array.from({ length: frame[9] ?? 0 }, (_, index) => frame[11 + index * 3]);
  if (colours.length === 0 || frame.length !== 10 + colours.length * 3) return null;
  const [across, down] = [colours.map((size) => size >> 4), colours.map((size) => size & 15)];
  if ([...across, ...down].some((size) => size < 1 || size > 4)) return null;
  return colours.reduce((sum, _, index) => sum + across[index] * down[index], 0) / (Math.max(...across) * Math.max(...down));
}
/** Marks without a length: those between blocks of data, and those that no JPEG has. The decoder goes on right behind one, or gives up. */
const isBare = (mark: number) => mark < 0xc0 || (mark >= 0xd0 && mark <= START);

/**
 * What is kept has the same marks in the same order for the decoder as it had here, without the dropped notes. So the counts below hold
 * for it. Bytes between two parts are kept only where they are the data of a pass, and never the 0xff that may fill up the room in front
 * of a mark: without the note behind it, it would make a new mark with the byte that comes next.
 */
export function jpegParts(source: Uint8Array): Parts {
  const file = view(source);
  const kept = new Kept(file);
  kept.add(0, 2);
  let passes = 0;
  let notes = 0;
  let valuesPerPixel: number | undefined;
  let inData = false;
  for (let at = 2; at < file.length;) {
    // As the decoder does: a mark is 0xff and then neither 0xff nor 0. What comes before it is data, or stray bytes.
    let mark = at;
    while (mark < file.length && !(file[mark] === 0xff && file[mark + 1] !== 0xff && file[mark + 1] !== 0)) mark += 1;
    if (inData) {
      let dataEnd = mark;
      while (dataEnd > at && file[dataEnd - 1] === 0xff) dataEnd -= 1;
      kept.add(at, dataEnd);
    }
    if (mark + 1 >= file.length) break;
    const kind = file[mark + 1];
    const length = kind === END || isBare(kind) ? 0 : mark + 4 > file.length ? 2 : Math.max(2, file.readUInt16BE(mark + 2));
    const end = mark + 2 + length;
    if (kind === PASS && (passes += 1) > JPEG_MAX_PASSES) return { refusal: "MEDIA_FILE_DAMAGED" };
    if (isFrame(kind) && valuesPerPixel === undefined) { // the decoder refuses a second one
      const values = frameValues(file.subarray(mark, end));
      if (values === null) return { refusal: "MEDIA_FILE_DAMAGED" };
      valuesPerPixel = values;
    }
    const note = JPEG_NOTES[kind];
    const isNote = (kind >= 0xe0 && kind <= 0xef) || kind === 0xfe;
    const isNeeded = note !== undefined && file.toString("latin1", mark + 4, Math.min(end, mark + 4 + note.length)) === note;
    if (isNeeded && (notes += 1) > JPEG_MAX_NOTES) return { refusal: "MEDIA_FILE_DAMAGED" };
    // A last note without an end mark behind it still tells the decoder that the picture is over.
    if (!isNote || isNeeded || end >= file.length) kept.add(mark, end);
    // What follows the end is another picture, such as the brightness map of an HDR photo, or no picture at all.
    if (kind === END) break;
    if (!isBare(kind)) inData = kind === PASS;
    at = end;
  }
  return valuesPerPixel === undefined ? { refusal: "MEDIA_FILE_DAMAGED" } : { bytes: kept.bytes(), valuesPerPixel };
}

/**
 * Whether a WebP says at its start that it moves. The library would first go through all its frames, and that takes minutes for a small
 * file with very many. A moving picture with a single frame is refused too.
 */
export const isMovingWebp = (file: Uint8Array) => view(file).toString("latin1", 12, 16) === "VP8X" && (file[20] & 2) !== 0;

const PNG_PARTS = ["IHDR", "PLTE", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "eXIf", "IDAT", "IEND"];

export function pngParts(source: Uint8Array): Parts {
  const file = view(source);
  const kept = new Kept(file);
  kept.add(0, 8);
  const wanted = new Set(PNG_PARTS); // only gets smaller: a file can make up hundreds of thousands of other names
  for (let at = 8; at + 12 <= file.length;) {
    const kind = file.toString("latin1", at + 4, at + 8);
    const end = at + 12 + file.readUInt32BE(at);
    if (kind === "acTL") return { refusal: "MEDIA_FILE_MOVING" };
    if (wanted.has(kind)) kept.add(at, end);
    if (kind !== "IDAT") wanted.delete(kind); // only the data may come in more than one part
    if (kind === "IEND") break;
    at = end;
  }
  return { bytes: kept.bytes() };
}
