// @vitest-environment node
import {
  getRedirectUrl,
  unstable_doesMiddlewareMatch,
  unstable_getResponseFromNextConfig,
} from "next/experimental/testing/server";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import nextConfig from "../../../next.config";
import { config, proxy } from "../../proxy";
import { getAppOrigin } from "@/lib/auth/redirects";
import { NON_PAGE_CSP } from "@/lib/security/response-headers";
import { classifyPilotRoute } from "./route-policy";

describe("candidate proxy containment", () => {
  it("lets proxy deny trailing-slash variants before Next canonicalization", () => {
    expect(nextConfig.skipTrailingSlashRedirect).toBe(true);
  });

  it.each([
    "/pilot",
    "/pilot/receiving",
    "/pilot/tour",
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
    expect(response.headers.get("content-security-policy")).toBe(NON_PAGE_CSP);
    await expect(response.text()).resolves.toBe("Not found.");
  });

  it("refuses a sandboxed page's write when the app origin is misconfigured", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "foo://localhost/");
    const response = proxy(new NextRequest("http://127.0.0.1:3100/api/pilot/session", { method: "POST", headers: { Origin: "null" } }));
    vi.unstubAllEnvs();
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it.each(["/sw.js", "/offline.html"])("passes reads of the offline file %s and denies writes", async (pathname) => {
    for (const method of ["GET", "HEAD"]) {
      expect(proxy(new NextRequest(`http://127.0.0.1:3100${pathname}`, { method })).headers.get("x-middleware-next")).toBe("1");
    }
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      const response = proxy(new NextRequest(`http://127.0.0.1:3100${pathname}`, { method }));
      expect(response.status).toBe(404);
      expect(response.headers.get("x-middleware-next")).toBeNull();
    }
  });

  it.each(["/sw.js/", "/sw.js.map", "/service-worker.js", "/offline", "/offline.html/"])("denies the near match %s of an offline file", (pathname) => {
    for (const method of ["GET", "HEAD"]) {
      const response = proxy(new NextRequest(`http://127.0.0.1:3100${pathname}`, { method }));
      expect(response.status).toBe(404);
      expect(response.headers.get("x-middleware-next")).toBeNull();
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it.each(["/", "/login", "/login/forgot", "/login/reset"])("passes the entrance %s as a document and denies router transport to it", async (pathname) => {
    expect(proxy(new NextRequest(`http://127.0.0.1:3100${pathname}`)).headers.get("x-middleware-next")).toBe("1");
    for (const name of ["Next-Action", "RSC", "Next-Router-State-Tree", "Next-Router-Prefetch", "Next-Router-Segment-Prefetch", "Next-Url", "Next-HMR-Refresh"]) {
      const response = proxy(new NextRequest(`http://127.0.0.1:3100${pathname}`, { headers: { [name]: "1" } }));
      expect(response.status).toBe(404);
      expect(response.headers.get("x-middleware-next")).toBeNull();
      await expect(response.text()).resolves.toBe("Not found.");
    }
  });

  it("admits only the exact password reset pages and methods", () => {
    const all = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
    for (const [path, kind, allowed] of [
      ["/login/forgot", "candidate-page", ["GET"]], ["/login/reset", "candidate-page", ["GET"]],
      ["/api/pilot/session/recovery", "candidate-api", ["POST"]],
      ["/api/pilot/session/recovery/password", "candidate-api", ["POST"]],
    ] as const) {
      for (const method of all) expect(classifyPilotRoute(path, method), `${method} ${path}`).toBe(allowed.some((one) => one === method) ? kind : "denied");
      for (const variant of [`${path}/`, `${path}/other`, path.toUpperCase()]) for (const method of all) expect(classifyPilotRoute(variant, method)).toBe("denied");
    }
  });

  it("gives a browser navigation the same branded 404 for every denied address", async () => {
    const bodies = new Set<string>();
    for (const pathname of ["/cellar", "/insights", "/no-such-page", "/pilot/receiving/confirm", "/pilot/cellar%2Fsecret", "/login/", "/api-docs"]) {
      const response = proxy(new NextRequest(`http://127.0.0.1:3100${pathname}`, { headers: { "Sec-Fetch-Dest": "document" } }));
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(response.headers.get("x-middleware-next")).toBeNull();
      const body = await response.text();
      expect(body).not.toContain(pathname);
      expect(body).toContain('href="/"');
      bodies.add(body);
    }
    expect(bodies.size).toBe(1);
  });

  it.each([
    ["GET", "/api/cellar", { "Sec-Fetch-Dest": "document" }],
    ["GET", "/API/cellar", { "Sec-Fetch-Dest": "document" }],
    ["GET", "/_next/image", { "Sec-Fetch-Dest": "document" }],
    ["POST", "/cellar", { "Sec-Fetch-Dest": "document" }],
    ["HEAD", "/cellar", { "Sec-Fetch-Dest": "document" }],
    ["GET", "/cellar", { "Sec-Fetch-Dest": "empty" }],
    ["GET", "/cellar", { "Sec-Fetch-Dest": "script" }],
    ["GET", "/cellar", { "Sec-Fetch-Dest": "document", RSC: "1" }],
    ["GET", "/login", { "Sec-Fetch-Dest": "document", "Next-Router-Prefetch": "1" }],
  ] as const)("keeps the exact plain denial for %s %s %j", async (method, pathname, headers) => {
    const response = proxy(new NextRequest(`http://127.0.0.1:3100${pathname}`, { method, headers }));
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(response.headers.get("content-security-policy")).toBe(NON_PAGE_CSP);
    if (method !== "HEAD") await expect(response.text()).resolves.toBe("Not found.");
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
    ["GET", "/api/pilot/purchasing"],
    ["GET", "/api/pilot/brief"],
    ["GET", "/api/pilot/stock/open-age"],
    ["GET", "/api/pilot/stock/operation"],
    ["GET", "/api/pilot/agent/conversations"],
    ["POST", "/api/pilot/receiving/match"],
    ["GET", "/api/pilot/account"],
    ["POST", "/api/pilot/account/password"],
    // No cookie is sent: a signed-out visitor reaches the handler, which decides what to answer.
    ["GET", "/api/pilot/wines"],
    ["POST", "/api/pilot/age"],
    ["POST", "/api/pilot/people"],
  ])("passes registered API method %s %s", (method, pathname) => {
    const request = new NextRequest(`http://127.0.0.1:3100${pathname}`, {
      method, headers: { Origin: getAppOrigin() },
    });
    expect(request.headers.get("origin")).toBe(getAppOrigin());
    const response = proxy(request);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it.each(["/api/pilot/receiving", "/api/pilot/receiving/match", "/api/pilot/receiving/correction", "/api/pilot/service", "/api/pilot/count", "/api/pilot/session", "/api/pilot/session/recovery", "/api/pilot/session/recovery/password", "/api/pilot/collection", "/api/pilot/collection/photo", "/api/pilot/discovery/advice", "/api/pilot/discovery/recheck", "/api/pilot/discovery/facts", "/api/pilot/setup", "/api/pilot/setup/venues", "/api/pilot/setup/wines", "/api/pilot/setup/cellar-import", "/api/pilot/setup/venue-settings", "/api/pilot/team", "/api/pilot/team/revoke", "/api/pilot/account/password",
    "/api/pilot/age", "/api/pilot/bottles", "/api/pilot/clubs", "/api/pilot/clubs/events", "/api/pilot/feed", "/api/pilot/inbox", "/api/pilot/label",
    "/api/pilot/learn", "/api/pilot/market", "/api/pilot/media", "/api/pilot/people", "/api/pilot/producers", "/api/pilot/reviews",
    "/api/pilot/safety", "/api/pilot/storage", "/api/pilot/story", "/api/pilot/wines",
  ])("rejects cross-origin and missing-origin writes before routing %s", (pathname) => {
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
    ["/api/pilot/purchasing", "GET"],
    ["/api/pilot/brief", "GET"],
    ["/api/pilot/stock/open-age", "GET"],
    ["/api/pilot/stock/operation", "GET"],
    ["/api/pilot/agent/conversations", "GET"],
    ["/api/pilot/receiving/match", "POST"],
    ["/api/pilot/account", "GET"],
    ["/api/pilot/account/password", "POST"],
  ])("answers 404 for every method on %s except %s", (pathname, allowed) => {
    for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].filter((name) => name !== allowed)) {
      const response = proxy(new NextRequest(`http://127.0.0.1:3100${pathname}`, { method, headers: { Origin: getAppOrigin() } }));
      expect(response.status, method).toBe(404);
      expect(response.headers.get("x-middleware-next")).toBeNull();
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

  it("denies an old page address itself, with no redirect in front", async () => {
    const url = "http://127.0.0.1:3100/scanner";
    const response = await unstable_getResponseFromNextConfig({ nextConfig, url });

    expect(getRedirectUrl(response)).toBeNull();
    expect(proxy(new NextRequest(url)).status).toBe(404);
  });

  it.each([
    "src/app/pilot/page.tsx",
    "src/app/pilot/receiving/page.tsx",
    "src/app/pilot/tour/page.tsx",
    "src/app/pilot/cellar/page.tsx",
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
