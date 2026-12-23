import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { BrandMark } from "./brand-mark";

const css = readFileSync(join(__dirname, "brand-mark.module.css"), "utf8");

it("is decoration, and says which way it moves", () => {
  expect(renderToStaticMarkup(<BrandMark />)).toContain('data-brand-mark="still" aria-hidden="true"');
  expect(renderToStaticMarkup(<BrandMark state="think" />)).toContain('data-brand-mark="think"');
});
it("moves only when the person has not asked for less motion", () => {
  const start = css.indexOf("@media (prefers-reduced-motion: no-preference)");
  expect(start).toBeGreaterThan(0);
  expect(css.slice(0, start)).not.toContain("animation:");
  expect([...css.matchAll(/animation:/gu)]).toHaveLength(3);
});
