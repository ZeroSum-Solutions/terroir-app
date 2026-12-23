// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import nextConfig from "../../../next.config";

describe("development origin contract", () => {
  it("allows the loopback host used by local Supabase auth callbacks", () => {
    expect(nextConfig.allowedDevOrigins).toContain("127.0.0.1");
  });
});

describe("security headers on every response", () => {
  it.each([
    ["a page", "/pilot"],
    ["the entrance", "/"],
    ["a denied address", "/api/cellar"],
    ["an API answer", "/api/health"],
    ["a CSV export", "/api/pilot/stock/export"],
    ["the photo route", "/api/pilot/collection/photo"],
    ["a static file", "/_next/static/chunks/app.js"],
  ])("covers %s", async (_name, pathname) => {
    const { headers } = await unstable_getResponseFromNextConfig({
      nextConfig, url: `http://127.0.0.1:3100${pathname}`,
    });
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("referrer-policy")).toBe("same-origin");
    expect(headers.get("permissions-policy")).toContain("camera=()");
    const policy = headers.get("content-security-policy") ?? "";
    for (const directive of ["default-src", "object-src", "base-uri", "form-action", "frame-ancestors"]) {
      expect(policy).toContain(`${directive} 'none'`);
    }
  });

  // Next drops a route's own policy when one is already set, so a route may only
  // declare what the shared policy already guarantees.
  it("is at least as strict as every policy an API route declares", () => {
    const root = path.join(process.cwd(), "src/app/api");
    const declared = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\./.test(file))
      .flatMap((file) => readFileSync(path.join(root, file), "utf8").split("\n")
        .filter((line) => /content-security-policy/i.test(line))
        .map((line) => [file, /content-security-policy"?\s*:\s*"([^"]*)"/i.exec(line)?.[1]]));
    expect(declared).toEqual([["pilot/collection/photo/route.ts", "default-src 'none'"]]);
  });

  it("leaves transport security to the proxy, which knows the configured origin", async () => {
    const { headers } = await unstable_getResponseFromNextConfig({ nextConfig, url: "https://app.example/pilot" });
    expect(headers.get("strict-transport-security")).toBeNull();
  });
});
