import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "lit-rack.css"), "utf8");
const desktop = css.slice(css.indexOf("@media (min-width: 1024px)"));

describe("the desktop sidebar", () => {
  it("scrolls when its entries are taller than the window, and never squeezes them over each other", () => {
    expect(desktop).toMatch(/\.lit-rack-rail\s*\{[^}]*max-block-size:\s*100dvh;[^}]*overflow-y:\s*auto/);
    expect(desktop).toMatch(/\.lit-rack-rail > \*\s*\{[^}]*flex-shrink:\s*0/);
  });
});
