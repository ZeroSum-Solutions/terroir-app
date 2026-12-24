import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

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
/* Login, the live cellar and the tour stay light in both themes, but the app's shared parts inside them are coloured by --t-*. */
const app = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
const tokens = (from: string, selector: string) => {
  const at = from.indexOf(`${selector} {`);
  if (at < 0) throw new Error(`no ${selector} block`);
  return Object.fromEntries([...from.slice(at, from.indexOf("}", at)).matchAll(/--t-([a-z-]+):\s*([^;]+);/gu)].map((match) => [match[1], match[2]]));
};
const light = tokens(app, ":root"), field = tokens(css, '[data-look="red-field"]');
const themes = {
  light, "chosen dark": tokens(app, '[data-theme="dark"]'), "system dark": tokens(app, ':root:not([data-theme="light"]):not([data-theme="dark"])'),
};
describe.each(Object.entries(themes))("the app's shared parts on a fixed light field, in %s", (_name, theme) => {
  const here = { ...theme, ...field };
  it.each([
    ["ink", "canvas"], ["ink", "surface"], ["ink", "surface-raised"], ["ink", "btn-glass-bg"], ["ink-soft", "canvas"], ["ink-soft", "surface"], ["grey", "canvas"], ["grey", "surface"],
    ["ink-disabled", "surface"], ["seal-ink", "primary"], ["seal-ink", "primary-hover"], ["risk-ink", "risk-wash"], ["on-risk", "risk-fill"], ["ready-ink", "ready-wash"], ["hold-ink", "hold-wash"], ["on-inverse", "surface-inverse"],
  ])("sets %s text on %s at 4.5:1 or better", (text, ground) => expect(contrast(here[text], here[ground])).toBeGreaterThanOrEqual(4.5));
  it("measures app text against the ground this look paints, and keeps control edges visible", () => {
    for (const text of ["ink", "ink-soft"]) expect(contrast(here[text], colour("field")), text).toBeGreaterThanOrEqual(4.5);
    for (const ground of ["canvas", "surface"]) expect(contrast(here.edge, here[ground]), ground).toBeGreaterThanOrEqual(3);
  });
  it("lets no colour of the theme through", () => {
    expect(Object.keys(theme).length).toBeGreaterThan(20);
    expect(here).toEqual(light);
  });
});
it("shares its red, field and ink with the app's light tokens", () => {
  expect([light.primary, light.canvas, light.ink]).toEqual([colour("red"), colour("field"), colour("ink")]);
});
it("keeps the light field to sign-in, the live cellar and the tour", () => {
  const src = resolve(process.cwd(), "src");
  const screens = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".tsx") && !file.includes(".test."))
    .filter((file) => /<\w+ data-look="red-field"/u.test(readFileSync(resolve(src, file), "utf8")));
  expect(screens.sort()).toEqual(["app/login/auth-ui.tsx", "app/login/page.tsx", "app/pilot/red-field/ask/ask-studio.tsx", "app/pilot/red-field/live-cellar.tsx"]);
});
