import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const css = readFileSync(join(__dirname, "tab-sections.module.css"), "utf8");
/** The tallest the settings sheet may be below a failed sign-out, in px, worked out from the rule itself. */
function sheet(windowHeight: number, header: number): number {
  const rule = /\.shell-notice\) ~ :global\(\.shell-settings\) \{[^}]*max-block-size: ([^;]+);/u.exec(css)![1];
  const sum = rule.replaceAll("100dvh", `${windowHeight}`).replaceAll("100%", `${header}`).replaceAll("var(--chrome-tabbar-total)", "72")
    .replaceAll("var(--safe-bottom)", "0").replace(/(\d+)px/gu, "$1").replaceAll("calc", "");
  expect(sum).toMatch(/^[\d\s().,+*/maxin-]+$/u);
  return new Function("max", "min", `return ${sum};`)(Math.max, Math.min) as number;
}

it("ends above the tabs on an upright phone", () => {
  for (const [height, header] of [[844, 190], [568, 210]]) expect(header + 8 + sheet(height, header)).toBe(height - 72 - 8);
});

it("keeps room for more than two targets on a phone held sideways, and ends inside the window", () => {
  for (const [height, header] of [[375, 178], [320, 178]]) {
    expect(sheet(height, header)).toBeGreaterThanOrEqual(16 + 2 * 44);
    expect(header + 8 + sheet(height, header)).toBeLessThanOrEqual(height);
  }
});

it("keeps room for two targets in the lowest window", () => {
  for (const [height, header] of [[232, 178], [256, 250]]) expect(sheet(height, header)).toBe(16 + 2 * 44);
});
