// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { STANDALONE_PALETTE, STANDALONE_TOKEN_NAMES, THEME_COLORS } from "./theme-colors";

const root = resolve(__dirname, "../../..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

function designToken(name: string): string {
  const frontmatter = read("DESIGN.md").split(/^---$/m)[1] ?? "";
  const match = frontmatter.match(new RegExp(`^\\s+${name}:\\s*"([^"]+)"`, "m"));
  if (!match) throw new Error(`DESIGN.md has no colour token ${name}`);
  return match[1].toLowerCase();
}

function cssCanvas(selector: string): string {
  const css = read("src/app/globals.css");
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`globals.css has no block ${selector}`);
  const match = css.slice(start).match(/--t-canvas:\s*(#[0-9a-fA-F]{6})/);
  if (!match) throw new Error(`globals.css block ${selector} has no --t-canvas`);
  return match[1].toLowerCase();
}

describe("theme colours outside CSS", () => {
  it("match the DESIGN.md canvas tokens and the globals.css canvas in both themes", () => {
    expect(THEME_COLORS.light).toBe(designToken("canvas"));
    expect(THEME_COLORS.dark).toBe(designToken("dark-canvas"));
    expect(THEME_COLORS.light).toBe(cssCanvas(":root {"));
    expect(THEME_COLORS.dark).toBe(cssCanvas('[data-theme="dark"] {'));
    expect(THEME_COLORS.dark).toBe(cssCanvas(':root:not([data-theme="light"]):not([data-theme="dark"]) {'));
  });

  it("keep the standalone palette on the DESIGN.md tokens", () => {
    for (const [key, token] of Object.entries(STANDALONE_TOKEN_NAMES) as [keyof typeof STANDALONE_TOKEN_NAMES, string][]) {
      expect(STANDALONE_PALETTE.light[key], token).toBe(designToken(token));
      expect(STANDALONE_PALETTE.dark[key], `dark-${token}`).toBe(designToken(`dark-${token}`));
    }
  });

  it("leave no hand-typed canvas colour in the files that used to copy it", () => {
    for (const path of ["src/app/layout.tsx", "src/app/manifest.ts", "src/app/global-error.tsx", "src/app/(app)/theme-toggle.tsx", "src/proxy.ts", "src/lib/pilot/not-found-document.ts"]) {
      expect(read(path), path).not.toMatch(/#[0-9a-fA-F]{6}\b/);
      expect(read(path), path).not.toMatch(/#[0-9a-fA-F]{3}\b/);
    }
  });
});
