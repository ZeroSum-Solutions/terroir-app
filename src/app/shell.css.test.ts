import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "shell.css"), "utf8");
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

describe("the phone bar", () => {
  const phone = mediaBlock("(max-width: 479px)"), narrow = mediaBlock("(max-width: 359px)");
  it("shows Ask as a word and not as a second copy of the home mark", () => {
    expect(phone).toMatch(/\.shell-ask \[data-brand-mark\]\s*\{[^}]*display:\s*none/);
    expect(phone).toMatch(/\.shell-ask-more\s*\{[^}]*clip-path/);
    expect(css).not.toMatch(/\.shell-ask-label\s*\{[^}]*clip-path/);
  });
  it("lets a venue name take two lines, and the sidebar all of them", () => {
    expect(css).toMatch(/\.shell-venue-name\s*\{[^}]*[^-]line-clamp:\s*2/);
    expect(desktop).toMatch(/\.shell-venue-name\s*\{[^}]*[^-]line-clamp:\s*none/);
  });
  it("keeps the tab words at 12px on the narrowest phone", () => {
    expect(narrow).not.toContain("font-size");
  });
});

describe("the desktop sidebar", () => {
  it("scrolls when its entries are taller than the window, and never squeezes them over each other", () => {
    expect(desktop).toMatch(/\.shell-rail\s*\{[^}]*max-block-size:\s*100dvh;[^}]*overflow-y:\s*auto/);
    expect(desktop).toMatch(/\.shell-rail > \*\s*\{[^}]*flex-shrink:\s*0/);
  });
});
