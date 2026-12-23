// @vitest-environment node
//
// Session cookies are hidden from page scripts. That is only safe while no
// browser code needs them, so this fails if some is added.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (folder: string) => readdirSync(path.resolve(process.cwd(), folder), { recursive: true, encoding: "utf8" })
  .filter((name) => /\.[cm]?[jt]sx?$/.test(name) && !/\.test\.tsx?$/.test(name))
  .map((name) => ({ name: name.split(path.sep).join("/"), text: readFileSync(path.resolve(process.cwd(), folder, name), "utf8") }));
const files = read("src");
/** Whether a file starts with "use client". Comments may come first; each pass removes one. */
function isClient(text: string): boolean {
  let rest = text.trimStart();
  while (rest.startsWith("//") || rest.startsWith("/*")) {
    const close = rest.startsWith("//") ? "\n" : "*/";
    const end = rest.indexOf(close, 2);
    if (end < 0) return false;
    rest = rest.slice(end + close.length).trimStart();
  }
  return rest.startsWith('"use client"') || rest.startsWith("'use client'");
}
const BROWSER_COOKIES = /createBrowserClient|document\s*\.\s*cookie|(?:window|self|globalThis)\s*\.\s*cookieStore/;
const matching = (pattern: RegExp) => files.filter(({ text }) => pattern.test(text)).map(({ name }) => name).sort();

describe("who can read a session cookie", () => {
  it("has no browser Supabase client and no script access to cookies", () => {
    expect(files.length).toBeGreaterThan(100);
    expect(matching(BROWSER_COOKIES)).toEqual([]);
    // Server modules name Next's own cookie store "cookieStore", so the bare name counts in browser files only.
    const browserFiles = [...files.filter(({ text }) => isClient(text)), ...read("public")];
    expect(browserFiles.some(({ name }) => name === "sw.js")).toBe(true);
    expect(browserFiles.filter(({ text }) => BROWSER_COOKIES.test(text) || /\bcookieStore\b/.test(text)).map(({ name }) => name)).toEqual([]);
  });

  it("recognizes a client file whose directive follows a comment", () => {
    expect(isClient('// note\n/* more */\n"use client";\n')).toBe(true);
    expect(isClient("/* a */ /* b\n */\n\n// c\n'use client'")).toBe(true);
    expect(isClient('const text = "use client";')).toBe(false);
    expect(isClient('// "use client"')).toBe(false);
    expect(isClient('/* never closed "use client"')).toBe(false);
  });

  it("creates cookie-backed Supabase clients in the two server modules only", () => {
    expect(matching(/from\s+["']@supabase\/ssr["']/)).toEqual([
      "lib/supabase/proxy.ts", "lib/supabase/server.ts", "lib/supabase/session-cookies.ts",
    ]);
    expect(files.filter(({ text }) => isClient(text) && /from\s+["']@\/lib\/supabase\/(?:server|proxy)["']/.test(text))
      .map(({ name }) => name)).toEqual([]);
  });
});
