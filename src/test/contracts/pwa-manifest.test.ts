// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import manifest from "../../app/manifest";

const PNG_SIGNATURE = "89504e470d0a1a0a";
const file = (src: string) => readFileSync(resolve(process.cwd(), `public${src}`));

describe("PWA manifest contract", () => {
  it("describes the installable Terroir app and its required icons", () => {
    expect(manifest()).toEqual({
      name: "Terroir",
      short_name: "Terroir",
      description: "Wine management for upscale restaurants.",
      id: "/",
      scope: "/",
      start_url: "/",
      display: "standalone",
      background_color: "#e5e5e2",
      theme_color: "#e5e5e2",
      icons: [
        { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
        { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      ],
    });
  });

  it.each(manifest().icons!.map((icon) => [icon.src, icon] as const))("ships %s as a PNG of the size it claims", (src, icon) => {
    const png = file(src);
    expect(png.subarray(0, 8).toString("hex")).toBe(PNG_SIGNATURE);
    expect(png.subarray(12, 16).toString("latin1")).toBe("IHDR");
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(icon.sizes);
    expect(icon.type).toBe("image/png");
  });

  it("keeps the maskable icon opaque with its mark inside the central 80% circle", async () => {
    const { data, info } = await sharp(file("/icons/icon-maskable-512.png")).raw().toBuffer({ resolveWithObject: true });
    expect(info.channels).toBe(3);
    const center = (info.width - 1) / 2;
    let furthest = 0;
    for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
      const at = (y * info.width + x) * info.channels;
      const differs = [0, 1, 2].some((channel) => Math.abs(data[at + channel] - data[channel]) > 8);
      if (differs) furthest = Math.max(furthest, Math.hypot(x - center, y - center));
    }
    expect(furthest).toBeGreaterThan(info.width * 0.25);
    expect(furthest).toBeLessThanOrEqual(info.width * 0.4);
  });
});
