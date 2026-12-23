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
/* The app's own components take these colours on the live screen and on sign-in. */
const block = (marker: string) => css.slice(css.indexOf(marker), css.indexOf("}", css.indexOf(marker)));
const token = (from: string, name: string) => new RegExp(`--t-${name}:\\s*(#[0-9a-f]{6})`, "iu").exec(from)?.[1] ?? "";
const shared = block('.lit-rack-shell:has([data-look="red-field"][data-chrome="app"]),');
it.each([["ink", "canvas"], ["ink", "surface"], ["ink-soft", "canvas"], ["ink-soft", "surface"], ["grey", "canvas"], ["grey", "surface"], ["ink-disabled", "surface"]])("sets app %s text on %s at 4.5:1 or better", (text, ground) => {
  expect(contrast(token(shared, text), token(shared, ground))).toBeGreaterThanOrEqual(4.5);
});
it("keeps the sign-in button, its hover and its messages readable, and the field edges visible", () => {
  for (const [text, ground] of [["seal-ink", "primary"], ["seal-ink", "primary-hover"], ["risk-ink", "risk-wash"], ["ready-ink", "ready-wash"], ["hold-ink", "hold-wash"], ["on-inverse", "surface-inverse"]]) expect(contrast(token(shared, text), token(shared, ground)), text).toBeGreaterThanOrEqual(4.5);
  for (const ground of ["canvas", "surface"]) expect(contrast(token(shared, "edge"), token(shared, ground)), ground).toBeGreaterThanOrEqual(3);
  expect(token(shared, "risk-ink")).not.toBe(colour("red"));
});
it("keeps the red total, always display size, at 3:1 on the field", () => {
  expect(contrast(colour("red"), colour("field"))).toBeGreaterThanOrEqual(3);
});
it("sets every colour the app's dark theme changes, so none of it reaches this always-light look", () => {
  const app = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
  const names = (from: string) => [...from.matchAll(/(--t-[a-z-]+):/gu)].map((match) => match[1]);
  const at = app.indexOf("--t-primary: #f3f5f9");
  const dark = names(app.slice(app.lastIndexOf("{", at), app.indexOf("}", at)));
  expect(dark.length).toBeGreaterThan(20);
  expect(dark.filter((name) => !names(shared).includes(name))).toEqual([]);
});
