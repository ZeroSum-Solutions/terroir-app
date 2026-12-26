// @vitest-environment node
import { crc32, deflateSync } from "node:zlib";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";

import { JPEG_MAX_PASSES, jpegParts, pngParts } from "./picture-parts";

const text = (words: string) => Buffer.from(words, "latin1");
const flat = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "#800020" } });
/** Puts bytes into a file at one place. */
const put = (file: Buffer, at: number, ...more: Buffer[]) => Buffer.concat([file.subarray(0, at), ...more, file.subarray(at)]);
const cleaned = (answer: ReturnType<typeof jpegParts>) => ("refusal" in answer ? answer.refusal : Buffer.from(answer.bytes));

describe("a JPEG", () => {
  const part = (mark: number, body: Buffer) => Buffer.concat([Buffer.from([0xff, mark, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
  const pass = part(0xda, Buffer.from([1, 1, 0, 0, 63, 0]));
  let plain: Buffer, progressive: Buffer;
  beforeAll(async () => {
    [plain, progressive] = await Promise.all([flat(60, 40).jpeg().toBuffer(), flat(60, 40).jpeg({ progressive: true }).toBuffer()]);
  });

  it("stays as it is when it holds only its picture", async () => {
    const tagged = await flat(60, 40).withMetadata({ orientation: 6 }).withIccProfile("p3").jpeg().toBuffer();
    expect(await sharp(tagged).metadata()).toMatchObject({ orientation: 6, icc: expect.anything() });
    for (const file of [plain, progressive, tagged]) expect(cleaned(jpegParts(file))).toEqual(file);
    const inside = new Uint8Array(put(plain, 0, Buffer.alloc(3))).subarray(3); // a view that doesn't start where its memory does
    expect(cleaned(jpegParts(inside))).toEqual(plain);
  });

  it("keeps the notes that say how to show the picture", () => {
    for (const note of [part(0xe0, text("JFIF\0\x01\x01")), part(0xe1, text("Exif\0\0II")), part(0xe2, text("ICC_PROFILE\0\x01\x01")), part(0xee, text("Adobe\0d"))]) {
      expect(cleaned(jpegParts(put(plain, 2, note)))).toEqual(put(plain, 2, note));
    }
    const profile = put(plain, 2, ...[1, 2, 3].map((n) => part(0xe2, text(`ICC_PROFILE\0${String.fromCharCode(n)}\x03words ${n}`)))); // a long one comes in several parts
    expect(cleaned(jpegParts(profile))).toEqual(profile);
  });

  it("loses comments, notes of other programs and whatever comes after its end, such as a second picture", () => {
    const notes = [
      part(0xfe, text("a comment")), part(0xe1, text("http://ns.adobe.com/xap/1.0/\0<x/>")), part(0xe2, text("MPF\0II")), part(0xed, text("Photoshop 3.0\0")),
    ];
    expect(cleaned(jpegParts(Buffer.concat([put(plain, 2, ...notes), plain, text("tail")])))).toEqual(plain);
  });

  it("may have as many passes as a real photo, and not thousands", () => {
    const passes = (count: number) => put(plain, plain.length - 2, ...Array<Buffer>(count - 1).fill(pass));
    expect(cleaned(jpegParts(passes(JPEG_MAX_PASSES)))).toEqual(passes(JPEG_MAX_PASSES));
    expect(cleaned(jpegParts(passes(JPEG_MAX_PASSES + 1)))).toBe("MEDIA_FILE_DAMAGED");
    // Bytes inside a note, in the data or after the end that look like a pass are none.
    const inNote = put(plain, 2, part(0xe1, Buffer.concat([text("Exif\0\0"), ...Array<Buffer>(99).fill(pass)])));
    expect(cleaned(jpegParts(inNote))).toEqual(inNote);
    expect(cleaned(jpegParts(Buffer.concat([plain, ...Array<Buffer>(99).fill(pass)])))).toEqual(plain);
    expect(JPEG_MAX_PASSES).toBeGreaterThan(20);
  });

  it("says how many values it holds for each pixel, by its frame and not by its name", async () => {
    const values = (file: Buffer) => { const answer = jpegParts(file); return "refusal" in answer ? answer.refusal : answer.valuesPerPixel; };
    const full = await flat(60, 40).jpeg({ progressive: true, chromaSubsampling: "4:4:4" }).toBuffer();
    const grey = await flat(60, 40).toColourspace("b-w").jpeg().toBuffer();
    expect([plain, progressive, full, grey].map(values)).toEqual([1.5, 1.5, 3, 1]);
    const at = full.indexOf(Buffer.from([0xff, 0xc2])) + 11;
    const sized = (...sizes: number[]) => { const file = Buffer.from(full); sizes.forEach((size, index) => { file[at + index * 3] = size; }); return file; };
    expect([sized(0x21, 0x11, 0x11), sized(0x22, 0x22, 0x11), sized(0x11, 0x22, 0x22), sized(0x22, 0x22, 0x22)].map(values)).toEqual([2, 2.25, 2.25, 3]);
    const extended = Buffer.from(plain); // another kind of frame, with the same body
    extended[plain.indexOf(Buffer.from([0xff, 0xc0])) + 1] = 0xc1;
    expect(values(extended)).toBe(1.5);
    expect(values(put(plain, 2, part(0xc4, Buffer.alloc(19, 0x12))))).toBe(1.5); // a table that some cameras write before the frame
    const frame = full.subarray(at - 11, at + 8);
    expect([put(plain, 2, frame), put(plain, plain.length - 2, frame)].map(values)).toEqual([3, 1.5]); // the first of two, as the decoder does
  });

  it("is followed through stray bytes, filling, marks inside the data and zeros after 0xff", () => {
    const odd = Buffer.concat([
      plain.subarray(0, 2), Buffer.from([1, 2, 3, 0xff, 0xff]), part(0xdb, Buffer.alloc(65, 1)), pass,
      Buffer.from([5, 0xff, 0, 0xda, 7, 0xff, 0xd0, 9, 0xff, 0xd7, 8]), part(0xfe, text("dropped")), Buffer.from([0xff, 0xd9]),
    ]);
    const start = odd.indexOf(text("dropped")) - 4;
    expect(cleaned(jpegParts(odd))).toEqual(Buffer.concat([odd.subarray(0, start), Buffer.from([0xff, 0xd9])]));
  });

  it("is passed on as far as it goes when it is cut off anywhere", () => {
    for (let length = 3; length < progressive.length; length += 1) {
      expect(cleaned(jpegParts(progressive.subarray(0, length)))).toEqual(progressive.subarray(0, length));
    }
  });
});

describe("a PNG", () => {
  const part = (kind: string, body: Buffer) => {
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(body.length);
    sum.writeUInt32BE(crc32(Buffer.concat([text(kind), body])));
    return Buffer.concat([length, text(kind), body, sum]);
  };
  const HEADER_END = 33;
  let plain: Buffer;
  beforeAll(async () => { plain = await flat(60, 40).png().toBuffer(); });

  it("stays as it is when it holds only its picture", async () => {
    const tagged = await flat(60, 40).withMetadata({ orientation: 6 }).withIccProfile("p3").png().toBuffer();
    expect(await sharp(tagged).metadata()).toMatchObject({ orientation: 6, icc: expect.anything() });
    const pale = await sharp({ create: { width: 9, height: 9, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 0.5 } } }).png({ palette: true }).toBuffer();
    expect(pale.includes("PLTE") && pale.includes("tRNS")).toBe(true);
    for (const file of [tagged, pale]) {
      const kept = cleaned(pngParts(file)) as Buffer;
      const about = async (one: Buffer) => { const { width, height, orientation, icc } = await sharp(one).metadata(); return { width, height, orientation, icc }; };
      expect(await about(kept)).toEqual(await about(file));
      expect(await sharp(kept).raw().toBuffer()).toEqual(await sharp(file).raw().toBuffer());
    }
    const inside = new Uint8Array(put(plain, 0, Buffer.alloc(3))).subarray(3);
    expect(cleaned(pngParts(inside))).toEqual(cleaned(pngParts(plain)));
  });

  it("keeps the parts that say how to show the picture", () => {
    const base = cleaned(pngParts(plain)) as Buffer;
    for (const kind of ["PLTE", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "eXIf"]) {
      const note = part(kind, Buffer.from([1, 2, 3]));
      expect(cleaned(pngParts(put(base, HEADER_END, note)))).toEqual(put(base, HEADER_END, note));
    }
  });

  it("loses packed text, unknown parts, repeated parts and whatever comes after its end", () => {
    const base = cleaned(pngParts(plain));
    const packed = part("zTXt", Buffer.concat([text("a\0\0"), deflateSync(Buffer.alloc(1_000_000, 120))]));
    const others = ["iTXt", "tEXt", "tIME", "prVt", "fdAT"].map((kind) => part(kind, text("a\0Secret")));
    expect(cleaned(pngParts(Buffer.concat([put(plain, HEADER_END, packed, ...others, packed), packed, part("IDAT", text("more")), text("tail")])))).toEqual(base);
    const gamma = part("gAMA", Buffer.from([0, 1, 0, 0]));
    expect(cleaned(pngParts(put(plain, HEADER_END, gamma, gamma, gamma)))).toEqual(cleaned(pngParts(put(plain, HEADER_END, gamma))));
  });

  it("keeps all its data, however many parts it comes in", () => {
    const at = plain.indexOf("IDAT") - 4;
    const many = put(plain, at, ...Array<Buffer>(50_000).fill(part("IDAT", Buffer.alloc(0))));
    expect(cleaned(pngParts(many))).toHaveLength(cleaned(pngParts(plain)).length + 50_000 * 12);
  });

  it("is refused when it moves", () => {
    expect(pngParts(put(plain, HEADER_END, part("acTL", Buffer.alloc(8))))).toEqual({ refusal: "MEDIA_FILE_MOVING" });
  });

  it("gives an answer when it is cut off anywhere, or when a part says it is longer than the file", () => {
    for (let length = 8; length < plain.length; length += 1) expect(cleaned(pngParts(plain.subarray(0, length)))).toBeInstanceOf(Uint8Array);
    const long = Buffer.from(plain);
    long.writeUInt32BE(0xffffffff, HEADER_END);
    expect(cleaned(pngParts(long)).length).toBeLessThanOrEqual(long.length);
  });
});
