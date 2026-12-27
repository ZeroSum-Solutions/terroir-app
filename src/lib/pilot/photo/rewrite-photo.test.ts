// @vitest-environment node
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { MEDIA_MAX_BYTES, MEDIA_MAX_SIDE } from "@/domains/pilot/media/port";
import { JPEG_MAX_PASSES, jpegParts } from "./picture-parts";
import { AT_ONCE, rewritePhoto, SOURCE_MAX_SIDE, STORED_MAX_SIDE } from "./rewrite-photo";

const refusal = async (file: Uint8Array) => {
  const answer = await rewritePhoto(file);
  return answer.ok ? null : answer.refusal;
};
async function rewritten(file: Uint8Array) {
  const answer = await rewritePhoto(file);
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value;
}
const flat = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "#800020" } });
const ftyp = (major: string, ...others: string[]) => {
  const brands = `${major}\0\0\0\0${others.join("")}`;
  return Buffer.concat([Buffer.from([0, 0, 0, 8 + brands.length]), Buffer.from(`ftyp${brands}`, "latin1"), Buffer.alloc(64, 7)]);
};
/** The colour of one pixel. */
async function pixel(file: Uint8Array, x: number, y: number) {
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  return [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
}
/** Whether each colour is within `most` of what it should be. */
const near = (colour: number[], wanted: number[], most: number) => colour.every((value, index) => Math.abs(value - wanted[index]) <= most);

const noise = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: "#000", noise: { type: "gaussian", mean: 128, sigma: 60 } } });
/** A small PNG whose header names another size, depth and kind of colour. */
function claiming(width: number, height: number, depth = 8, colours = 2, interlaced = 0) {
  const file = Buffer.from(png);
  file.writeUInt32BE(width, 16);
  file.writeUInt32BE(height, 20);
  file[24] = depth;
  file[25] = colours;
  file[28] = interlaced;
  file.writeUInt32BE(crc32(file.subarray(12, 29)), 29);
  return file;
}

let jpeg: Buffer, png: Buffer, webp: Buffer;
beforeAll(async () => {
  [jpeg, png, webp] = await Promise.all([flat(60, 40).jpeg().toBuffer(), flat(60, 40).png().toBuffer(), flat(60, 40).webp().toBuffer()]);
});

describe("a photo that can be stored", () => {
  it("comes out as WebP from each type a person may choose", async () => {
    // The two other kinds of still WebP: one with a profile, camera data and transparency, and one without any loss.
    const others = await Promise.all([
      flat(60, 40).ensureAlpha(0.5).withIccProfile("p3").withMetadata({ orientation: 1 }).webp().toBuffer(), flat(60, 40).webp({ lossless: true }).toBuffer(),
    ]);
    expect(others[0][20] & 0b111100).toBe(0b111000); // alpha, profile and camera data, and no XMP
    expect(others.map((file) => file.toString("latin1", 12, 16))).toEqual(["VP8X", "VP8L"]);
    for (const file of [jpeg, png, webp, ...others]) {
      const { bytes, ...size } = await rewritten(file);
      expect(size).toEqual({ width: 60, height: 40 });
      expect(await sharp(bytes).metadata()).toMatchObject({ format: "webp", ...size });
    }
  });

  it("holds no location, camera data, profile, comment or hidden tail", async () => {
    const tagged = await flat(60, 40).withExif({
      IFD0: { Make: "SecretCamera", Copyright: "SecretOwner" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 0/1" },
    }).withXmp("<x:xmpmeta xmlns:x='adobe:ns:meta/'>SecretNote</x:xmpmeta>").withIccProfile("p3").jpeg().toBuffer();
    const source = Buffer.concat([tagged, Buffer.from("<script>SecretTail</script>")]);
    expect(await sharp(source).metadata()).toMatchObject({ exif: expect.anything(), xmp: expect.anything(), icc: expect.anything() });
    const { bytes } = await rewritten(source);
    const after = await sharp(bytes).metadata();
    for (const key of ["exif", "xmp", "iptc", "icc", "orientation", "comments"] as const) expect(after[key]).toBeUndefined();
    expect(Buffer.from(bytes).toString("latin1")).not.toMatch(/Secret|EXIF|XMP|ICCP/);
  });

  it("holds nothing of a last note without an end mark behind it, which the library does get", async () => {
    const plain = Buffer.from((await rewritten(jpeg)).bytes);
    const xmp = "http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x='adobe:ns:meta/'>SecretNote</x:xmpmeta>";
    for (const [mark, words] of [[0xfe, "SecretNote"], [0xe1, xmp]] as const) {
      const source = Buffer.concat([jpeg.subarray(0, -2), Buffer.from([0xff, mark, 0, words.length + 2]), Buffer.from(words, "latin1")]);
      const parts = jpegParts(source);
      expect("bytes" in parts && Buffer.from(parts.bytes).equals(source)).toBe(true);
      const bytes = Buffer.from((await rewritten(source)).bytes);
      expect(bytes.toString("latin1")).not.toMatch(/Secret|XMP/);
      expect(bytes.equals(plain)).toBe(true); // the same file as without the note
    }
  });

  it("is turned upright, with the size of the upright picture", async () => {
    // A blue picture with a red corner at the top left, and where that corner belongs for each way a camera can be held.
    const corner = await sharp({ create: { width: 40, height: 20, channels: 3, background: "#ff0000" } }).png().toBuffer();
    const places = ["top left", "top right", "bottom right", "bottom left"];
    for (let orientation = 1; orientation <= 8; orientation += 1) {
      const held = sharp({ create: { width: 80, height: 40, channels: 3, background: "#0000ff" } }).composite([{ input: corner, left: 0, top: 0 }]).withMetadata({ orientation });
      for (const file of [await held.clone().jpeg().toBuffer(), await held.clone().png().toBuffer()]) {
        const { bytes, width, height } = await rewritten(file);
        expect([width, height], `${orientation}`).toEqual(orientation < 5 ? [80, 40] : [40, 80]);
        const corners = [[5, 5], [width - 6, 5], [width - 6, height - 6], [5, height - 6]];
        const red = await Promise.all(corners.map(async ([x, y]) => (await pixel(bytes, x, y))[0] > 200));
        expect(places.filter((_, index) => red[index]), `${orientation}`).toEqual([places[(orientation - 1) % 4]]);
      }
    }
  });

  it("keeps its colours when it was taken in other ones, as phones and printers do", async () => {
    const wine = [128, 0, 32];
    const wide = await flat(60, 40).withIccProfile("p3").jpeg({ quality: 100 }).toBuffer();
    expect(near(await pixel(await sharp(wide, { ignoreIcc: true }).png().toBuffer(), 30, 20), wine, 4)).toBe(false); // the numbers differ in the file
    expect(near(await pixel((await rewritten(wide)).bytes, 30, 20), wine, 4)).toBe(true);
    const print = await flat(60, 40).toColourspace("cmyk").jpeg({ quality: 100 }).toBuffer();
    expect(await sharp(print).metadata()).toMatchObject({ space: "cmyk", channels: 4 });
    expect(near(await pixel((await rewritten(print)).bytes, 30, 20), wine, 16)).toBe(true);
  });

  it("is made smaller to fit, never larger", async () => {
    const wide = await rewritten(await flat(5000, 100).png().toBuffer());
    expect([wide.width, wide.height]).toEqual([STORED_MAX_SIDE, 41]);
    const line = await rewritten(await flat(9000, 1).png().toBuffer());
    expect([line.width, line.height]).toEqual([STORED_MAX_SIDE, 1]);
    const tall = await rewritten(await flat(100, 5000).png().toBuffer());
    expect([tall.width, tall.height]).toEqual([41, STORED_MAX_SIDE]);
    expect(STORED_MAX_SIDE).toBeLessThanOrEqual(MEDIA_MAX_SIDE);
  });

  it("keeps its detail, and stays far below the size limit at its worst, which is noise", async () => {
    const largest = (await rewritten(await noise(1024, 1024).png().toBuffer())).bytes.length * (STORED_MAX_SIDE / 1024) ** 2;
    expect(largest).toBeGreaterThan(2_300_000); // a lower quality ruins every photo for good, because the file as sent is gone
    expect(largest).toBeLessThan(MEDIA_MAX_BYTES / 3);
  });

  it("gets a white ground where it is transparent, so nobody can bring back what was rubbed out", async () => {
    const rubbed = Buffer.alloc(64 * 64 * 4);
    for (let pixel = 0; pixel < 64 * 64; pixel += 1) rubbed.set([pixel % 7 < 3 ? 255 : 0, 0, 0, pixel % 64 < 32 ? 255 : 0], pixel * 4);
    const { bytes } = await rewritten(await sharp(rubbed, { raw: { width: 64, height: 64, channels: 4 } }).png().toBuffer());
    const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
    expect(info.channels).toBe(3);
    const right = [...data].filter((_, index) => Math.floor(index / 3) % 64 >= 40);
    expect(Math.min(...right)).toBeGreaterThan(245);
  });

  it("may be as large as phones make them: 50 megapixels, or a long panorama", async () => {
    expect(await rewritten(await flat(8160, 6144).jpeg().toBuffer())).toMatchObject({ width: STORED_MAX_SIDE, height: 1542 });
    expect(await rewritten(await flat(SOURCE_MAX_SIDE, 1000).jpeg().toBuffer())).toMatchObject({ width: STORED_MAX_SIDE, height: 125 });
    // Saved again for the web: in several passes, with each colour at half its size.
    expect(await rewritten(await flat(8160, 6144).jpeg({ progressive: true }).toBuffer())).toMatchObject({ width: STORED_MAX_SIDE, height: 1542 });
  });

  it("may cause a warning, as files from some phones do", async () => {
    const plain = await flat(60, 40).jpeg({ progressive: false }).toBuffer();
    const start = plain.indexOf(Buffer.from([0xff, 0xc0])); // stray bytes before the frame header
    const odd = Buffer.concat([plain.subarray(0, start), Buffer.from([1, 2, 3]), plain.subarray(start)]);
    await expect(sharp(odd, { failOn: "warning" }).raw().toBuffer()).rejects.toThrow();
    expect(await refusal(odd)).toBeNull();
  });
});

describe("a file that is refused", () => {
  it("is not a photo, whatever it is called", async () => {
    const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' width='9' height='9'/>");
    const gif = await flat(9, 9).gif().toBuffer();
    const avif = await flat(9, 9).avif({ effort: 0 }).toBuffer();
    for (const file of [Buffer.alloc(0), Buffer.from("hello"), svg, gif, avif, ftyp("isom", "mp42"), ftyp("mif1", "avif", "miaf")]) {
      expect(await refusal(file)).toBe("MEDIA_FILE_NOT_PHOTO");
    }
  });

  it("is HEIC, also when only its other brands say so", async () => {
    for (const file of [ftyp("heic", "mif1", "miaf"), ftyp("mif1", "heic"), ftyp("mif1"), ftyp("hevc")]) {
      expect(await refusal(file)).toBe("MEDIA_FILE_HEIC");
    }
  });

  it("moves", async () => {
    const frames = await sharp([png, await flat(60, 40).tint("#00ff00").png().toBuffer()], { join: { animated: true } }).webp().toBuffer();
    expect(await refusal(frames)).toBe("MEDIA_FILE_MOVING");
    // It is asked before the library opens it, which could take minutes: here the frames can't even be read.
    expect([frames.toString("latin1", 12, 16), frames[20] & 2]).toEqual(["VP8X", 2]);
    expect(await refusal(frames.subarray(0, 24))).toBe("MEDIA_FILE_MOVING");
    const control = Buffer.alloc(20); // an `acTL` chunk after the 33 bytes of the signature and the header
    control.writeUInt32BE(8, 0);
    control.write("acTL", 4, "ascii");
    expect(await refusal(Buffer.concat([png.subarray(0, 33), control, png.subarray(33)]))).toBe("MEDIA_FILE_MOVING");
  });

  it("would take too much memory, which its header tells before it is opened", async () => {
    const full = await flat(5700, 5700).jpeg({ progressive: true, chromaSubsampling: "4:4:4" }).toBuffer(); // held whole, at 2 bytes a value
    const renamed = Buffer.from(full); // says it with two values across and down for each colour, as a file with a pass for each colour may
    for (const colour of [0, 1, 2]) renamed[renamed.indexOf(Buffer.from([0xff, 0xc2])) + 11 + colour * 3] = 0x22;
    expect((await sharp(renamed).metadata()).chromaSubsampling).toBe("4:2:0");
    // A second frame that says nothing about its colours doesn't hide what the first one needs.
    const broken = Buffer.concat([full.subarray(0, -2), Buffer.from([0xff, 0xc2, 0, 11, 8, 0, 8, 0, 8, 1, 1, 0, 0]), full.subarray(-2)]);
    const tooMany = [
      claiming(8001, 8000, 8, 0), claiming(8001, 8000), claiming(50_000, 50_000),
      claiming(SOURCE_MAX_SIDE + 1, 1), claiming(1, SOURCE_MAX_SIDE + 1), // whole rows are held at once
      claiming(5000, 5000, 16, 6), claiming(7000, 7000, 8, 6), // 8 and 4 bytes a pixel
      full, renamed, broken,
    ];
    for (const file of tooMany) expect(await refusal(file)).toBe("MEDIA_FILE_TOO_MANY_PIXELS");
    // A frame that only the count sees, because the bytes around a dropped comment once joined to a comment that hid it.
    const hidden = Buffer.concat([full.subarray(0, 2), Buffer.from([0xff, 0xff, 0xfe, 0, 2, 0xfe, 0, 6, 0xff, 0xc2, 0, 2]), full.subarray(2)]);
    expect(await refusal(hidden)).toBe("MEDIA_FILE_DAMAGED");
    // Just below each limit the header is fine, and only then the rest of the file is looked at.
    for (const file of [claiming(8000, 8000), claiming(8000, 8000, 8, 2, 1), claiming(SOURCE_MAX_SIDE, 1), claiming(4890, 4890, 16, 6), claiming(6920, 6920, 8, 6)]) {
      expect(await refusal(file)).toBe("MEDIA_FILE_DAMAGED");
    }
    expect(await refusal(await flat(5700, 5700).jpeg({ chromaSubsampling: "4:4:4" }).toBuffer())).toBeNull(); // one pass, so a few rows at a time
  });

  it("is damaged or cut off", async () => {
    for (const file of [jpeg, png, webp]) {
      expect(await refusal(file.subarray(0, Math.floor(file.length / 2)))).toBe("MEDIA_FILE_DAMAGED");
      expect(await refusal(file.subarray(0, 24))).toBe("MEDIA_FILE_DAMAGED");
    }
    // Without its end mark, but with a note there: the whole picture has come.
    const note = Buffer.from([0xff, 0xfe, 0, 6, 1, 2, 3, 4]);
    for (const end of [6, 8]) expect(await refusal(Buffer.concat([jpeg.subarray(0, -2), note.subarray(0, end)]))).toBeNull();
    const whole = await noise(400, 300).jpeg().toBuffer(); // cut inside the picture, where a decoder can fill in the rest
    expect(await refusal(whole)).toBeNull();
    expect(await refusal(whole.subarray(0, Math.floor(whole.length * 0.9)))).toBe("MEDIA_FILE_DAMAGED");
  });

  it("is a JPEG with far more passes than any camera writes, which could keep the server busy for minutes", async () => {
    const part = (mark: number, ...body: number[]) => Buffer.from([0xff, mark, 0, body.length + 2, ...body]);
    /** A grey square of 8 pixels that is valid, but sends each bit of each part of its pattern in a pass of its own. */
    const square = (passes: number) => Buffer.concat([
      Buffer.from([0xff, 0xd8]), part(0xdb, 0, ...Array<number>(64).fill(1)), part(0xc2, 8, 0, 8, 0, 8, 1, 1, 0x11, 0),
      ...[0x00, 0x10].map((table) => part(0xc4, table, 1, ...Array<number>(16).fill(0))),
      ...Array.from({ length: passes }, (_, index) => {
        const [step, bit] = [Math.ceil(index / 14), 13 - ((index + 13) % 14)];
        return Buffer.concat([part(0xda, 1, 1, 0, step, step, index === 0 ? 0 : bit === 13 ? 13 : ((bit + 1) << 4) | bit), Buffer.from([0x7f])]);
      }),
      Buffer.from([0xff, 0xd9]),
    ]);
    expect((await sharp(square(500), { failOn: "warning" }).toBuffer({ resolveWithObject: true })).info).toMatchObject({ width: 8, height: 8 });
    expect([await refusal(square(JPEG_MAX_PASSES)), await refusal(square(JPEG_MAX_PASSES + 1))]).toEqual([null, "MEDIA_FILE_DAMAGED"]);
  });

  it("takes too long, which may be the server's fault, so it can be sent again", async () => {
    const work = vi.spyOn(Object.getPrototypeOf(sharp(jpeg)), "toBuffer").mockRejectedValueOnce(new Error("timeout: 1% complete"));
    try {
      expect(await refusal(jpeg)).toBe("MEDIA_BUSY");
    } finally {
      work.mockRestore();
    }
    expect(await refusal(jpeg)).toBeNull();
  });

  it("arrives while enough others are being prepared, and can be sent again after them", async () => {
    expect(AT_ONCE).toBeLessThanOrEqual(2); // each can take about 275 MB
    const opened = vi.fn();
    const answers = await Promise.all(Array.from({ length: AT_ONCE + 1 }, () => rewritePhoto(jpeg, opened)));
    expect(answers.map((answer) => answer.ok ? null : answer.refusal)).toEqual([...Array(AT_ONCE).fill(null), "MEDIA_BUSY"]);
    expect(opened).toHaveBeenCalledTimes(AT_ONCE); // the one that found no place does not count as a try
    expect(await refusal(jpeg.subarray(0, 24))).toBe("MEDIA_FILE_DAMAGED");
    expect(await Promise.all(Array.from({ length: AT_ONCE }, () => refusal(jpeg)))).toEqual(Array(AT_ONCE).fill(null));
  });
});
