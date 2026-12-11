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

  it("sets fact labels at the 14px / 1.4 ledger size, not an off-scale size", () => {
    expect(css).toMatch(/\.facts span\s*\{[^}]*font-size:\s*14px/);
    expect(css).toMatch(/\.facts span\s*\{[^}]*line-height:\s*1\.4/);
  });
});
