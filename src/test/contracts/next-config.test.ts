// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { proxy } from "@/proxy";
import nextConfig from "../../../next.config";

afterEach(() => { vi.unstubAllEnvs(); });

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

  // Next drops a route's own header when one is already set, so a route may only declare
  // what next.config.ts already sends for its address.
  it("is at least as strict as every policy a route declares", () => {
    const root = path.join(process.cwd(), "src/app");
    const declared = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => /^(api|auth)\/.*\.tsx?$|(^|\/)route\.tsx?$/.test(file) && !/\.test\.|\.test-helper\./.test(file))
      .flatMap((file) => readFileSync(path.join(root, file), "utf8").split("\n")
        .filter((line) => /content-security-policy|referrer-policy|permissions-policy/i.test(line))
        .map((line) => `${file} ${line.match(/"(?:content-security|referrer|permissions)-policy"?\s*:\s*"[^"]*"/i)?.[0]}`))
      .sort();
    expect(declared).toEqual([
      'api/dev-login/route.ts "Referrer-Policy": "no-referrer"',
      `api/pilot/collection/photo/route.ts "Content-Security-Policy": "default-src 'none'"`,
      'auth/callback/route.ts "Referrer-Policy": "no-referrer"',
      'auth/confirm/route.ts "Referrer-Policy": "no-referrer"',
      'auth/signout/route.ts "Referrer-Policy": "no-referrer"',
    ]);
  });

  it.each(["/auth/confirm", "/auth/callback", "/auth/signout", "/api/dev-login"])(
    "keeps the stricter no-referrer of the sign-in route %s", async (pathname) => {
      const { headers } = await unstable_getResponseFromNextConfig({ nextConfig, url: `http://127.0.0.1:3100${pathname}` });
      expect(headers.get("referrer-policy")).toBe("no-referrer");
      expect(headers.get("x-content-type-options")).toBe("nosniff");
      expect(headers.get("content-security-policy")).toContain("default-src 'none'");
    });

  // Next answers a redirect from its config before it adds any header, so there are none.
  it("has no config redirect, so an old address gets the proxy's denial", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example");
    expect(nextConfig.redirects).toBeUndefined();
    for (const old of ["/scanner", "/dashboard", "/wine-list", "/pour", "/availability", "/reconcile"]) {
      for (const pathname of [old, `${old}/item`]) {
        const url = `https://app.example${pathname}`;
        const config = await unstable_getResponseFromNextConfig({ nextConfig, url });
        expect([config.status, config.headers.get("location")]).toEqual([200, null]);
        const denied = proxy(new NextRequest(url));
        expect(denied.status).toBe(404);
        expect(denied.headers.get("strict-transport-security")).toBe("max-age=31536000");
      }
    }
  });

  it("leaves transport security to the proxy, which knows the configured origin", async () => {
    const { headers } = await unstable_getResponseFromNextConfig({ nextConfig, url: "https://app.example/pilot" });
    expect(headers.get("strict-transport-security")).toBeNull();
  });
});
