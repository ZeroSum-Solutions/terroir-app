/**
 * Makes the manifest icons in public/icons by resizing the brand icon,
 * src/app/icon.png. Nothing is drawn: the maskable icon is the same picture,
 * smaller, on its own background colour so a round crop never cuts the mark.
 * Run: node scripts/generate-pwa-icons.mjs
 */
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "src/app/icon.png");
const output = join(root, "public/icons");
const MASKABLE_SIZE = 512;
const MASKABLE_ART = 420;

await mkdir(output, { recursive: true });

for (const size of [192, 512]) {
  await sharp(source).resize(size, size).png().toFile(join(output, `icon-${size}.png`));
}

// The icon's own background, read halfway down its left edge, inside the rounded corners.
const { data, info } = await sharp(source).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const at = (Math.floor(info.height / 2) * info.width + Math.floor(info.width * 0.04)) * info.channels;
const background = { r: data[at], g: data[at + 1], b: data[at + 2] };
const margin = (MASKABLE_SIZE - MASKABLE_ART) / 2;
const art = await sharp(source).resize(MASKABLE_ART, MASKABLE_ART).flatten({ background }).png().toBuffer();
await sharp(art)
  .extend({ top: margin, bottom: margin, left: margin, right: margin, background })
  .removeAlpha()
  .png()
  .toFile(join(output, "icon-maskable-512.png"));
