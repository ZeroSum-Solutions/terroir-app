// @vitest-environment node
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { MEDIA_MAX_BYTES, MEDIA_MAX_SIDE } from "@/domains/pilot/media/port";
import { JPEG_MAX_PASSES } from "./picture-parts";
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
/** Left half red, right half blue. */
const halves = async () => {
  const blue = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#0000ff" } }).png().toBuffer();
  return sharp({ create: { width: 80, height: 40, channels: 3, background: "#ff0000" } }).composite([{ input: blue, left: 40, top: 0 }]);
};

const noise = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: "#000", noise: { type: "gaussian", mean: 128, sigma: 60 } } });
/** A small PNG whose header names another size, depth and kind of colour. */
function claiming(width: number, height: number, depth = 8, colours = 2) {
  const file = Buffer.from(png);
  file.writeUInt32BE(width, 16);
  file.writeUInt32BE(height, 20);
  file[24] = depth;
  file[25] = colours;
  file.writeUInt32BE(crc32(file.subarray(12, 29)), 29);
  return file;
}

let jpeg: Buffer, png: Buffer, webp: Buffer;
beforeAll(async () => {
  [jpeg, png, webp] = await Promise.all([flat(60, 40).jpeg().toBuffer(), flat(60, 40).png().toBuffer(), flat(60, 40).webp().toBuffer()]);
});

describe("a photo that can be stored", () => {
  it("comes out as WebP from each type a person may choose", async () => {
    for (const file of [jpeg, png, webp]) {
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

  it("is turned upright, with the size of the upright picture", async () => {
    const sideways = await (await halves()).withMetadata({ orientation: 6 }).png().toBuffer();
    const { bytes, width, height } = await rewritten(sideways);
    expect([width, height]).toEqual([40, 80]);
    const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => [...data.subarray((y * width + x) * info.channels, (y * width + x) * info.channels + 3)];
    const [top, bottom] = [pixel(20, 10), pixel(20, 70)];
    expect(top[0]).toBeGreaterThan(200); // red was on the left, so a quarter turn puts it at the top
    expect(bottom[2]).toBeGreaterThan(200);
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
    const control = Buffer.alloc(20); // an `acTL` chunk after the 33 bytes of the signature and the header
    control.writeUInt32BE(8, 0);
    control.write("acTL", 4, "ascii");
    expect(await refusal(Buffer.concat([png.subarray(0, 33), control, png.subarray(33)]))).toBe("MEDIA_FILE_MOVING");
  });

  it("would take too much memory, which its header tells before it is opened", async () => {
    const tooMany = [
      claiming(8001, 8000, 8, 0), claiming(8001, 8000), claiming(50_000, 50_000),
      claiming(SOURCE_MAX_SIDE + 1, 1), claiming(1, SOURCE_MAX_SIDE + 1), // whole rows are held at once
      claiming(5000, 5000, 16, 6), claiming(7000, 7000, 8, 6), // 8 and 4 bytes a pixel
      await flat(5700, 5700).jpeg({ progressive: true }).toBuffer(), // held whole, at 2 bytes a colour
    ];
    for (const file of tooMany) expect(await refusal(file)).toBe("MEDIA_FILE_TOO_MANY_PIXELS");
    // Just below each limit the header is fine, and only then the rest of the file is looked at.
    for (const file of [claiming(8000, 8000), claiming(SOURCE_MAX_SIDE, 1), claiming(4890, 4890, 16, 6), claiming(6920, 6920, 8, 6)]) {
      expect(await refusal(file)).toBe("MEDIA_FILE_DAMAGED");
    }
    expect(await refusal(await flat(5700, 5700).jpeg().toBuffer())).toBeNull();
  });

  it("is damaged or cut off", async () => {
    for (const file of [jpeg, png, webp]) {
      expect(await refusal(file.subarray(0, Math.floor(file.length / 2)))).toBe("MEDIA_FILE_DAMAGED");
      expect(await refusal(file.subarray(0, 24))).toBe("MEDIA_FILE_DAMAGED");
    }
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
    expect(AT_ONCE).toBeLessThanOrEqual(2); // each can take about 240 MB
    const answers = await Promise.all(Array.from({ length: AT_ONCE + 1 }, () => refusal(jpeg)));
    expect(answers).toEqual([...Array(AT_ONCE).fill(null), "MEDIA_BUSY"]);
    expect(await refusal(jpeg.subarray(0, 24))).toBe("MEDIA_FILE_DAMAGED");
    expect(await Promise.all(Array.from({ length: AT_ONCE }, () => refusal(jpeg)))).toEqual(Array(AT_ONCE).fill(null));
  });
});
