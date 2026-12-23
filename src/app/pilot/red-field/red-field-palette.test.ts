import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const css = readFileSync(resolve(process.cwd(), "src/app/pilot/red-field/red-field.css"), "utf8");
const colour = (name: string) => {
  const hex = new RegExp(`--rf-${name}:\\s*(#[0-9a-f]{6})`, "iu").exec(css)?.[1];
  if (!hex) throw new Error(`red-field.css has no --rf-${name}`);
  return hex;
};
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};

it.each([
  ["white", "red"], ["ink", "red"], ["ink", "field"], ["ink", "white"], ["ink", "pink"], ["white", "ink"], ["soft", "field"], ["soft", "white"], ["red", "white"],
])("sets %s text on %s at 4.5:1 or better", (text, ground) => {
  expect(contrast(colour(text), colour(ground))).toBeGreaterThanOrEqual(4.5);
});
it("keeps the red total, always display size, at 3:1 on the field", () => {
  expect(contrast(colour("red"), colour("field"))).toBeGreaterThanOrEqual(3);
});
it("shares its red, field and ink with the app's light tokens", () => {
  const app = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
  const token = (name: string) => new RegExp(`--t-${name}:\\s*(#[0-9a-f]{6})`, "iu").exec(app)?.[1];
  expect([token("primary"), token("canvas"), token("ink")]).toEqual([colour("red"), colour("field"), colour("ink")]);
});
