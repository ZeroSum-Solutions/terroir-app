import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "pilot-flow.module.css"), "utf8");

describe("pilot flow stylesheet", () => {
  it("keeps disclosure summaries at 44px with the token focus ring", () => {
    expect(css).toMatch(/\.flow summary\s*\{[^}]*min-height:\s*44px/);
    expect(css).toMatch(/\.flow summary:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--t-focus\)/);
  });

  it("drops gauge motion under reduced motion", () => {
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.gaugeFill\s*\{\s*transition:\s*none/);
  });

  it("outlines the chosen bottle with something forced colours keep", () => {
    expect(css).toMatch(/\.selected\s*\{[^}]*outline:\s*2px solid var\(--t-mark\)/);
    // One `none` in a list of shadows makes the browser drop the whole declaration, and --t-shadow-card is `none`.
    expect(css).not.toMatch(/,\s*var\(--t-shadow-card\)/);
  });
});
