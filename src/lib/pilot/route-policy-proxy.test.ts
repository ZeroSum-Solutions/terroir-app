// @vitest-environment node
import {
  getRedirectUrl,
  unstable_doesMiddlewareMatch,
  unstable_getResponseFromNextConfig,
} from "next/experimental/testing/server";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import nextConfig from "../../../next.config";
import { config, proxy } from "../../proxy";
import { getAppOrigin } from "@/lib/auth/redirects";

describe("candidate proxy containment", () => {
  it("lets proxy deny trailing-slash variants before Next canonicalization", () => {
    expect(nextConfig.skipTrailingSlashRedirect).toBe(true);
  });

  it.each([
    "/pilot",
    "/pilot/receiving",
    "/pilot/design",
    "/api/health",
    "/api/pilot/catalog",
    "/_next/static/chunks/app.js",
    "/icons/icon-192.png",
  ])("passes registered route %s to Next routing", (pathname) => {
    const response = proxy(
      new NextRequest(`http://127.0.0.1:3100${pathname}`),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it.each([
    "/",
    "/api/inventory/save-scan",
    "/api/cellar",
    "/api/search",
    "/api/dev-login",
    "/cellar",
    "/pilot/receiving/confirm",
    "/api/pilot/receiving/commit",
    "/api/pilot/receiving/correction",
    "/api/pilot/receiving/history/",
    "/api/pilot/receiving/export/",
  ])("returns a direct no-store 404 for %s", async (pathname) => {
    const response = proxy(
      new NextRequest(`http://127.0.0.1:3100${pathname}`),
    );

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    await expect(response.text()).resolves.toBe("Not found.");
  });

  it("applies the write-method policy when a Next-Action header is present", async () => {
    const response = proxy(
      new NextRequest("http://127.0.0.1:3100/pilot", {
        method: "POST",
        headers: { "Next-Action": "legacy-action-id" },
      }),
    );

    expect(response.status).toBe(404);
    await expect(response.text()).resolves.toBe("Not found.");
  });

  it("applies the route policy when a middleware-subrequest header is present", async () => {
    const response = proxy(
      new NextRequest("http://127.0.0.1:3100/api/cellar", {
        headers: {
          "x-middleware-subrequest":
            "middleware:middleware:middleware:middleware:middleware",
        },
      }),
    );

    expect(response.status).toBe(404);
  });

  it.each([
    "/",
    "/pilot",
    "/api/health",
    "/api/inventory/save-scan",
    "/api/cellar",
    "/api/search",
    "/api/dev-login",
    "/favicon.ico",
    "/arbitrary.css",
  ])("runs before filesystem routing for %s", (url) => {
    expect(
      unstable_doesMiddlewareMatch({
        config,
        nextConfig,
        url,
      }),
    ).toBe(true);
  });

  it.each([
    ["GET", "/api/pilot/catalog"],
    ["HEAD", "/api/pilot/catalog"],
    ["POST", "/api/pilot/session"],
    ["DELETE", "/api/pilot/session"],
    ["GET", "/api/pilot/receiving/lookup"],
    ["POST", "/api/pilot/receiving"],
  ])("passes registered API method %s %s", (method, pathname) => {
    const request = new NextRequest(`http://127.0.0.1:3100${pathname}`, {
      method, headers: { Origin: getAppOrigin() },
    });
    expect(request.headers.get("origin")).toBe(getAppOrigin());
    const response = proxy(request);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it.each(["/api/pilot/receiving", "/api/pilot/receiving/correction", "/api/pilot/service", "/api/pilot/count", "/api/pilot/session", "/api/pilot/collection", "/api/pilot/collection/photo", "/api/pilot/discovery/advice", "/api/pilot/discovery/recheck", "/api/pilot/discovery/facts"])("rejects cross-origin and missing-origin writes before routing %s", (pathname) => {
    for (const origin of [undefined, "http://localhost:9999", "null", "https://outside.example"]) {
      const response = proxy(new NextRequest(`http://127.0.0.1:3100${pathname}`, {
        method: "POST", headers: { "Content-Type": "text/plain", ...(origin ? { Origin: origin } : {}) }, body: "{}",
      }));
      expect(response.status).toBe(403);
      expect(response.headers.get("x-middleware-next")).toBeNull();
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it.each([
    "/pilot",
    "/api/health",
    "/_next/static/chunks/app.js",
    "/favicon.ico",
  ])("has no higher-priority redirect or rewrite for %s", async (pathname) => {
    const response = await unstable_getResponseFromNextConfig({
      nextConfig,
      url: `http://127.0.0.1:3100${pathname}`,
    });

    expect(response.status).toBe(200);
    expect(getRedirectUrl(response)).toBeNull();
    expect(response.headers.get("x-middleware-rewrite")).toBeNull();
  });

  it.each([
    "/api/inventory/save-scan",
    "/api/cellar",
    "/api/search",
    "/api/dev-login",
  ])("has no higher-priority Next redirect for %s", async (pathname) => {
    const response = await unstable_getResponseFromNextConfig({
      nextConfig,
      url: `http://127.0.0.1:3100${pathname}`,
    });

    expect(response.status).toBe(200);
    expect(getRedirectUrl(response)).toBeNull();
  });

  it("denies the destination of an inherited legacy-page redirect", async () => {
    const response = await unstable_getResponseFromNextConfig({
      nextConfig,
      url: "http://127.0.0.1:3100/scanner",
    });
    const destination = getRedirectUrl(response);

    expect(response.status).toBe(307);
    expect(destination).toBe("http://127.0.0.1:3100/scan");
    expect(
      proxy(new NextRequest(destination ?? "http://127.0.0.1:3100/scan"))
        .status,
    ).toBe(404);
  });

  it.each([
    "src/app/pilot/page.tsx",
    "src/app/pilot/receiving/page.tsx",
    "src/app/pilot/design/page.tsx",
    "src/app/pilot/start/page.tsx",
    "src/app/pilot/service/page.tsx",
    "src/app/pilot/count/page.tsx",
  ])("keeps %s outside the legacy app layout", (relativePath) => {
    const root = process.cwd();
    const pagePath = resolve(root, relativePath);
    const pilotLayoutPath = resolve(root, "src/app/pilot/layout.tsx");
    const source = readFileSync(pagePath, "utf8");

    expect(existsSync(pagePath)).toBe(true);
    const layout = readFileSync(pilotLayoutPath, "utf8");
    expect(layout).not.toContain("@/app/(app)");
    expect(layout).not.toContain("@/lib/auth-context");
    expect(source).not.toContain("@/app/(app)");
    expect(source).not.toContain("@/lib/auth-context");
  });
});
