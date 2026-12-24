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
  // The whole block, up to the brace that closes it in the first column.
  const block = /@media \(prefers-reduced-motion: no-preference\) \{\n[\s\S]*?\n\}/u.exec(css)?.[0] ?? "";
  expect([...block.matchAll(/animation:/gu)]).toHaveLength(3);
  expect(css.replace(block, "")).not.toContain("animation:");
});
