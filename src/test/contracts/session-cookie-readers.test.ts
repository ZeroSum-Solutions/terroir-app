// @vitest-environment node
//
// Session cookies are hidden from page scripts. That is only safe while no
// browser code needs them, so this fails if some is added.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SOURCE = path.resolve(process.cwd(), "src");
const files = readdirSync(SOURCE, { recursive: true, encoding: "utf8" })
  .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
  .map((name) => ({ name: name.split(path.sep).join("/"), text: readFileSync(path.join(SOURCE, name), "utf8") }));
const matching = (pattern: RegExp) => files.filter(({ text }) => pattern.test(text)).map(({ name }) => name).sort();

describe("who can read a session cookie", () => {
  it("has no browser Supabase client and no script access to cookies", () => {
    expect(files.length).toBeGreaterThan(100);
    expect(matching(/createBrowserClient|document\s*\.\s*cookie|\bcookieStore\s*\.\s*(?:get|getAll)\s*\(\s*["'`]sb-/)).toEqual([]);
  });

  it("creates cookie-backed Supabase clients in the two server modules only", () => {
    expect(matching(/from\s+["']@supabase\/ssr["']/)).toEqual([
      "lib/supabase/proxy.ts", "lib/supabase/server.ts", "lib/supabase/session-cookies.ts",
    ]);
    expect(matching(/from\s+["']@\/lib\/supabase\/(?:server|proxy)["']/).filter((name) =>
      /^\s*["']use client["']/.test(files.find((file) => file.name === name)?.text ?? ""))).toEqual([]);
  });
});
