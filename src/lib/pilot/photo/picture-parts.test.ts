// @vitest-environment node
import { crc32, deflateSync } from "node:zlib";
import sharp from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { JPEG_MAX_NOTES, JPEG_MAX_PASSES, jpegParts, pngParts } from "./picture-parts";

const text = (words: string) => Buffer.from(words, "latin1");
const flat = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "#800020" } });
/** Puts bytes into a file at one place. */
const put = (file: Buffer, at: number, ...more: Buffer[]) => Buffer.concat([file.subarray(0, at), ...more, file.subarray(at)]);
const cleaned = (answer: ReturnType<typeof jpegParts>) => ("refusal" in answer ? answer.refusal : Buffer.from(answer.bytes));

describe("a JPEG", () => {
  const part = (mark: number, body: Buffer) => Buffer.concat([Buffer.from([0xff, mark, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
  const pass = part(0xda, Buffer.from([1, 1, 0, 0, 63, 0]));
  const values = (file: Buffer) => { const answer = jpegParts(file); return "refusal" in answer ? answer.refusal : answer.valuesPerPixel; };
  let plain: Buffer, progressive: Buffer, full: Buffer;
  beforeAll(async () => {
    [plain, progressive, full] = await Promise.all([
      flat(60, 40).jpeg().toBuffer(), flat(60, 40).jpeg({ progressive: true }).toBuffer(),
      flat(60, 40).jpeg({ progressive: true, chromaSubsampling: "4:4:4" }).toBuffer(),
    ]);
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

  it("keeps as many notes as a real photo has, and not a million", () => {
    const profile = Array.from({ length: 255 }, (_, index) => part(0xe2, Buffer.concat([text("ICC_PROFILE\0"), Buffer.from([index + 1, 255])])));
    const real = [part(0xe0, text("JFIF\0")), part(0xe1, text("Exif\0\0II")), ...profile, part(0xee, text("Adobe"))];
    expect(cleaned(jpegParts(put(plain, 2, ...real)))).toEqual(put(plain, 2, ...real));
    const exif = (count: number) => put(plain, 2, ...Array<Buffer>(count).fill(part(0xe1, text("Exif\0\0"))));
    expect(cleaned(jpegParts(exif(JPEG_MAX_NOTES)))).toEqual(exif(JPEG_MAX_NOTES));
    // Refused, and not stored without the note that comes too late: that one may say which way is up.
    for (const late of [part(0xe0, text("JFIF\0")), part(0xe1, text("Exif\0\0II")), profile[0], part(0xee, text("Adobe"))]) {
      expect(cleaned(jpegParts(put(exif(JPEG_MAX_NOTES), 2 + JPEG_MAX_NOTES * 10, late)))).toBe("MEDIA_FILE_DAMAGED");
    }
    const comments = Array<Buffer>(JPEG_MAX_NOTES + 1).fill(part(0xfe, text("a comment"))); // the library never sees these
    expect(cleaned(jpegParts(put(plain, 2, ...comments)))).toEqual(plain);
    expect(JPEG_MAX_NOTES).toBeLessThan(1000); // each takes about 500 bytes
  });

  it("loses comments, notes of other programs and whatever comes after its end, such as a second picture", () => {
    const notes = [
      part(0xfe, text("a comment")), part(0xe1, text("http://ns.adobe.com/xap/1.0/\0<x/>")), part(0xe2, text("MPF\0II")), part(0xed, text("Photoshop 3.0\0")),
      part(0xe0, text("JFXX\0")), part(0xe4, text("Exif\0\0")), part(0xee, text("Other")),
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
    const grey = await flat(60, 40).toColourspace("b-w").jpeg().toBuffer();
    expect([plain, progressive, full, grey].map(values)).toEqual([1.5, 1.5, 3, 1]);
    const at = full.indexOf(Buffer.from([0xff, 0xc2])) + 11;
    const sized = (...sizes: number[]) => { const file = Buffer.from(full); sizes.forEach((size, index) => { file[at + index * 3] = size; }); return file; };
    expect([sized(0x21, 0x11, 0x11), sized(0x22, 0x22, 0x11), sized(0x11, 0x22, 0x22), sized(0x22, 0x22, 0x22)].map(values)).toEqual([2, 2.25, 2.25, 3]);
    const extended = Buffer.from(plain); // another kind of frame, with the same body
    extended[plain.indexOf(Buffer.from([0xff, 0xc0])) + 1] = 0xc1;
    expect(values(extended)).toBe(1.5);
    for (const table of [0xc4, 0xcc]) expect(values(put(plain, 2, part(table, Buffer.alloc(19, 0x12))))).toBe(1.5); // some cameras write one before the frame
    const frame = full.subarray(at - 11, at + 8);
    expect([put(plain, 2, frame), put(plain, plain.length - 2, frame)].map(values)).toEqual([3, 1.5]); // the first of two, as the decoder does
  });

  it("is refused when its frame makes no sense or is missing, because nobody knows then what it takes to open", () => {
    const start = full.indexOf(Buffer.from([0xff, 0xc2]));
    const framed = (body: number[]) => Buffer.concat([full.subarray(0, start), part(0xc2, Buffer.from(body)), full.subarray(start + 19)]);
    const size = [8, 0, 40, 0, 60];
    const colour = (sizes: number) => [1, sizes, 0];
    expect(values(framed([...size, 1, ...colour(0x11)]))).toBe(1);
    expect(values(framed([...size, 3, ...colour(0x44), ...colour(0x12), ...colour(0x21)]))).toBe(1.25);
    const bad = [
      [], size, [...size, 0], [...size, 1], [...size, 1, 1, 0x11], [...size, 2, ...colour(0x11)], [...size, 1, ...colour(0x11), ...colour(0x11)],
      ...[0x00, 0x01, 0x10, 0x51, 0x15, 0xff].map((sizes) => [...size, 3, ...colour(0x11), ...colour(sizes), ...colour(0x11)]),
    ];
    for (const body of bad) expect(values(framed(body))).toBe("MEDIA_FILE_DAMAGED");
    expect(values(Buffer.concat([full.subarray(0, start), full.subarray(start + 19)]))).toBe("MEDIA_FILE_DAMAGED");
  });

  it("is followed through stray bytes, filling, marks inside the data and zeros after 0xff", () => {
    const [table, frame] = [part(0xdb, Buffer.alloc(65, 1)), part(0xc0, Buffer.from([8, 0, 8, 0, 8, 1, 1, 0x11, 0]))];
    const data = Buffer.from([5, 0xff, 0, 0xda, 7, 0xff, 0xd0, 9, 0xff, 0x05, 0xff, 0xff, 0, 0xff, 0xd7, 8]);
    const [start, end, filling, stray] = [[0xff, 0xd8], [0xff, 0xd9], [0xff, 0xff], [1, 2, 3]].map((bytes) => Buffer.from(bytes));
    const odd = Buffer.concat([start, stray, filling, table, stray, frame, pass, data, filling, part(0xfe, text("dropped")), stray, end]);
    expect(cleaned(jpegParts(odd))).toEqual(Buffer.concat([start, table, frame, pass, data, end]));
  });

  it("has no part that hides behind another one", () => {
    // Without the comment in the middle, the 0xff in front of it and the byte behind it would make a mark that was never counted.
    const joined = (...more: number[]) => Buffer.from([0xff, 0xff, 0xfe, 0, 2, ...more]);
    for (const mark of [0xda, 0xc2]) expect(cleaned(jpegParts(put(full, 2, joined(mark, 0, 6, 0, 0, 0, 0))))).toEqual(full);
    // The new mark was a comment here, and hid the frame that had been counted.
    expect(values(put(full, 2, joined(0xfe, 0, 6, 0xff, 0xc2, 0, 2)))).toBe("MEDIA_FILE_DAMAGED");
    const small = part(0xc2, Buffer.from([8, 0, 8, 0, 8, 1, 1, 0x11, 0]));
    expect(cleaned(jpegParts(put(full, 2, joined(0xfe, 0, small.length + 2), small)))).toEqual(put(full, 2, small));
    // A mark that no JPEG has: the decoder may look for the next one right behind it, whatever length it seems to give.
    const passes = Array<Buffer>(JPEG_MAX_PASSES).fill(pass);
    expect(values(put(plain, plain.length - 2, Buffer.from([0xff, 0x05, 0x7f, 0xff]), ...passes))).toBe("MEDIA_FILE_DAMAGED");
  });

  it("has the same marks for the decoder as it had here, whatever it is made of", () => {
    const isDropped = (mark: string) => /^(fe|ed|e1(?!....457869660000))/.test(mark);
    /** Every mark with what belongs to it, found the way the decoder's `next_marker` and its readers do. */
    const marks = (file: Buffer, without: (mark: string, isLast: boolean) => boolean = () => false) => {
      const found: string[] = [];
      for (let at = 2; ;) {
        while (at < file.length && file[at] !== 0xff) at += 1;
        while (file[at] === 0xff) at += 1;
        if (at >= file.length) return found;
        const [mark, from] = [file[at], at];
        at += 1;
        if (mark === 0) continue;
        const isAlone = mark < 0xc0 || (mark >= 0xd0 && mark <= 0xd9);
        if (!isAlone) at += Math.max(2, (file[at] ?? 0) * 256 + (file[at + 1] ?? 0));
        const whole = file.toString("hex", from, at);
        if (!without(whole, at >= file.length)) found.push(whole);
        if (mark === 0xd9) return found;
      }
    };
    let seed = 1;
    const random = (below: number) => { seed = (seed * 48_271) % 2_147_483_647; return seed % below; };
    const frame = (sizes: number) => part(0xc2, Buffer.from([8, 0, 8, 0, 8, 2, 1, sizes, 0, 2, 0x11, 0]));
    const counts = new Map([[0x11, 2], [0x22, 1.25]].map(([sizes, count]) => [frame(sizes).toString("hex", 1), count]));
    const loose = [
      [0xff], [0xff, 0xff], [0], [0xfe], [0xda], [0xc2], [0, 2], [0, 6], [7], [0xff, 0], [0xff, 5], [0xff, 1], [0xff, 0xd0], [0xff, 0xd8],
      [0xff, 0xfe, 0, 0], [0xff, 0xda, 0, 1], [0xff, 0xc4, 0, 0], [0xff, 0xd9], [0xff, 0xe1, 0, 2],
    ];
    const pieces = [
      ...loose.map((bytes) => Buffer.from(bytes)), pass, frame(0x11), frame(0x22), frame(0x50), part(0xfe, Buffer.alloc(0)), part(0xfe, text("a comment")),
      part(0xed, Buffer.from([0xff, 0xda])), part(0xe1, text("Exif\0\0II")), text("Exif\0\0"), part(0xc4, Buffer.from([0xff, 0xff])),
    ];
    let taken = 0;
    for (let round = 0; round < 10_000; round += 1) {
      const some = Array.from({ length: 2 + random(14) }, () => pieces[random(pieces.length)]);
      const file = Buffer.concat([Buffer.from([0xff, 0xd8]), ...some]).subarray(0, round % 3 === 0 ? 3 + random(60) : undefined);
      const wanted = marks(file, (mark, isLast) => isDropped(mark) && !isLast);
      const count = counts.get(wanted.find((mark) => mark.startsWith("c2")) ?? "");
      const answer = jpegParts(file);
      const about = file.toString("hex");
      if (count === undefined || "refusal" in answer) {
        expect([answer, count], about).toEqual([{ refusal: "MEDIA_FILE_DAMAGED" }, undefined]);
        continue;
      }
      taken += 1;
      expect([marks(Buffer.from(answer.bytes)), answer.valuesPerPixel], about).toEqual([wanted, count]);
      expect(Buffer.compare(cleaned(jpegParts(answer.bytes)) as Buffer, answer.bytes), about).toBe(0);
    }
    expect(taken).toBeGreaterThan(1000);
  });

  it("is passed on as far as it goes when it is cut off anywhere behind its frame", () => {
    const behind = progressive.indexOf(Buffer.from([0xff, 0xc2])) + 19;
    for (let length = 3; length < progressive.length; length += 1) {
      const cut = progressive.subarray(0, length);
      const whole = cut.at(-1) === 0xff ? cut.subarray(0, -1) : cut; // the first half of a mark says nothing
      expect(cleaned(jpegParts(cut))).toEqual(length < behind ? "MEDIA_FILE_DAMAGED" : whole);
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

  it("adds no name that a file makes up to a set, because one can hold hundreds of thousands", () => {
    const others = Array.from({ length: 1000 }, (_, index) => part(`x${String(index).padStart(3, "0")}`, Buffer.alloc(0)));
    const file = put(plain, HEADER_END, ...others);
    const add = vi.spyOn(Set.prototype, "add");
    let answer: ReturnType<typeof pngParts>, added: number;
    try {
      answer = pngParts(file);
      added = add.mock.calls.length;
    } finally {
      add.mockRestore();
    }
    expect(cleaned(answer)).toEqual(cleaned(pngParts(plain)));
    expect(added).toBeLessThan(100);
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
