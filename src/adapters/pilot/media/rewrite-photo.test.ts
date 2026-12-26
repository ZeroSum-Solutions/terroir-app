// @vitest-environment node
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";

import { MEDIA_MAX_BYTES, MEDIA_MAX_SIDE } from "@/domains/pilot/media/port";
import { AT_ONCE, rewritePhoto, SOURCE_MAX_PIXELS, STORED_MAX_SIDE } from "./rewrite-photo";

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
    expect(STORED_MAX_SIDE).toBeLessThanOrEqual(MEDIA_MAX_SIDE);
  });

  it("stays far below the size limit at its worst, which is noise", async () => {
    const noise = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: "#000", noise: { type: "gaussian", mean: 128, sigma: 60 } } })
      .png().toBuffer();
    const largest = (await rewritten(noise)).bytes.length * (STORED_MAX_SIDE / 1024) ** 2;
    expect(largest).toBeLessThan(MEDIA_MAX_BYTES / 2);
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

  it("has too many pixels, which its header tells before it is opened", async () => {
    const huge = Buffer.from(png);
    huge.writeUInt32BE(50_000, 16);
    huge.writeUInt32BE(50_000, 20);
    const crc = (await import("node:zlib")).crc32(huge.subarray(12, 29));
    huge.writeUInt32BE(crc, 29);
    expect(await refusal(huge)).toBe("MEDIA_FILE_TOO_MANY_PIXELS");
    expect(SOURCE_MAX_PIXELS).toBeGreaterThan(8160 * 6144); // what a 50-megapixel phone makes
  });

  it("is damaged or cut off", async () => {
    for (const file of [jpeg, png, webp]) {
      expect(await refusal(file.subarray(0, Math.floor(file.length / 2)))).toBe("MEDIA_FILE_DAMAGED");
      expect(await refusal(file.subarray(0, 24))).toBe("MEDIA_FILE_DAMAGED");
    }
  });

  it("arrives while enough others are being prepared, and can be sent again after them", async () => {
    const answers = await Promise.all(Array.from({ length: AT_ONCE + 1 }, () => refusal(jpeg)));
    expect(answers).toEqual([...Array(AT_ONCE).fill(null), "MEDIA_BUSY"]);
    expect(await refusal(jpeg.subarray(0, 24))).toBe("MEDIA_FILE_DAMAGED");
    expect(await Promise.all(Array.from({ length: AT_ONCE }, () => refusal(jpeg)))).toEqual(Array(AT_ONCE).fill(null));
  });
});
