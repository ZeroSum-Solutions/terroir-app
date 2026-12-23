import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "lit-rack.css"), "utf8");
/** Only what is inside this media block: from its opening brace to the one that closes it. */
function mediaBlock(query: string): string {
  const start = css.indexOf("{", css.indexOf(`@media ${query}`));
  let depth = 0;
  for (let at = start; at < css.length; at += 1) {
    if (css[at] === "{") depth += 1;
    else if (css[at] === "}" && --depth === 0) return css.slice(start, at + 1);
  }
  throw new Error(`No block for ${query}`);
}
const desktop = mediaBlock("(min-width: 1024px)");

describe("the desktop sidebar", () => {
  it("scrolls when its entries are taller than the window, and never squeezes them over each other", () => {
    expect(desktop).toMatch(/\.lit-rack-rail\s*\{[^}]*max-block-size:\s*100dvh;[^}]*overflow-y:\s*auto/);
    expect(desktop).toMatch(/\.lit-rack-rail > \*\s*\{[^}]*flex-shrink:\s*0/);
  });
});
