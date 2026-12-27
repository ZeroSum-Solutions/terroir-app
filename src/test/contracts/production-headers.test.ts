// @vitest-environment node
//
// What a client finally receives from a production build: Next joins the headers of next.config.ts, the
// proxy and each route handler, and the other suites see only one of the three.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NOT_FOUND_DOCUMENT_CSP } from "@/lib/pilot/not-found-document";
import { NON_PAGE_CSP, OFFLINE_PAGE_CSP, OFFLINE_WORKER_CSP, PERMISSIONS_POLICY } from "@/lib/security/response-headers";
import { PHOTO_BYTES, PHOTO_ID, SESSION_COOKIE, startProductionServer, type ProductionServer } from "./production-server.harness";

let server: ProductionServer | undefined;
beforeAll(async () => { server = await startProductionServer("https://app.example"); }, 180_000);
afterAll(async () => { await server?.close(); });

const get = (pathname: string, headers: Record<string, string> = {}) =>
  fetch(`${server?.origin}${pathname}`, { headers, redirect: "manual" });

function expectSharedHeaders(response: Response, referrer = "same-origin"): void {
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("referrer-policy")).toBe(referrer);
  expect(response.headers.get("permissions-policy")).toBe(PERMISSIONS_POLICY);
  expect(response.headers.get("strict-transport-security")).toBe("max-age=31536000");
}

describe("headers a client receives from a production build", () => {
  it("lets a 200 page run every script it carries and nothing else", async () => {
    const response = await get("/login");
    expect([response.status, response.headers.get("content-type")]).toEqual([200, "text/html; charset=utf-8"]);
    expectSharedHeaders(response);
    const policy = response.headers.get("content-security-policy") ?? "";
    const nonce = /script-src 'self' 'nonce-([^']+)'/.exec(policy)?.[1];
    expect(nonce).toBeTruthy();
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline/);
    const scripts = [...(await response.text()).matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi)];
    expect(scripts.length).toBeGreaterThan(2);
    for (const [, attributes, body] of scripts) {
      const hash = `'sha256-${createHash("sha256").update(body).digest("base64")}'`;
      expect(attributes.includes(`nonce="${nonce}"`) || policy.includes(hash), `blocked: <script${attributes}>${body.slice(0, 80)}`).toBe(true);
    }
  });

  it("gives a denied address the not-found page and its own stricter policy", async () => {
    const response = await get("/cellar", { "Sec-Fetch-Dest": "document" });
    expect([response.status, response.headers.get("content-type")]).toEqual([404, "text/html; charset=utf-8"]);
    expectSharedHeaders(response);
    expect(response.headers.get("content-security-policy")).toBe(NOT_FOUND_DOCUMENT_CSP);
  });

  it.each(["/scanner", "/pour/item"])("denies the old address %s without a redirect", async (pathname) => {
    const response = await get(pathname);
    expect([response.status, response.headers.get("location")]).toEqual([404, null]);
    expectSharedHeaders(response);
    expect(response.headers.get("content-security-policy")).toBe(NON_PAGE_CSP);
  });

  it.each([
    ["/sw.js", "application/javascript; charset=UTF-8", OFFLINE_WORKER_CSP],
    ["/offline.html", "text/html; charset=UTF-8", OFFLINE_PAGE_CSP],
  ])("serves the offline file %s with only the policy it needs", async (pathname, type, policy) => {
    const response = await get(pathname);
    expect([response.status, response.headers.get("content-type")]).toEqual([200, type]);
    expectSharedHeaders(response);
    expect(response.headers.get("content-security-policy")).toBe(policy);
  });

  it("covers an API answer", async () => {
    const response = await get("/api/health");
    expect([response.status, response.headers.get("content-type")]).toEqual([200, "application/json"]);
    expectSharedHeaders(response);
    expect(response.headers.get("content-security-policy")).toBe(NON_PAGE_CSP);
  });

  it("ignores the lane fakes switch, although this server was built and started with it on", async () => {
    expect(await (await get("/api/pilot/wines")).json()).toEqual({ fakes: false, asked: "on" });
  });

  it("covers a CSV export", async () => {
    const response = await get("/api/pilot/receiving/export", { Cookie: SESSION_COOKIE });
    expect([response.status, response.headers.get("content-type")]).toEqual([200, "text/csv; charset=utf-8"]);
    expect(await response.text()).toContain("Example Red");
    expect(response.headers.get("content-disposition")).toContain("attachment");
    expectSharedHeaders(response);
    expect(response.headers.get("content-security-policy")).toBe(NON_PAGE_CSP);
  });

  it("covers a private photo and keeps the route's own headers", async () => {
    const response = await get(`/api/pilot/collection/photo?photoId=${PHOTO_ID}`, { Cookie: SESSION_COOKIE });
    expect([response.status, response.headers.get("content-type")]).toEqual([200, "image/png"]);
    expect(Buffer.from(await response.arrayBuffer()).equals(PHOTO_BYTES)).toBe(true);
    expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expectSharedHeaders(response);
    expect(response.headers.get("content-security-policy")).toBe(NON_PAGE_CSP);
  });

  it("covers a refused write and keeps no-referrer on the closed sign-in routes", async () => {
    const refused = await fetch(`${server?.origin}/api/pilot/collection/photo`, { method: "POST", headers: { Origin: "https://outside.example" } });
    expect(refused.status).toBe(403);
    expectSharedHeaders(refused);
    const link = await get("/auth/confirm");
    expect(link.status).toBe(404);
    expectSharedHeaders(link, "no-referrer");
    for (const pathname of ["/login/reset", "/login/reset/?token_hash=x", "/login/reset/x?token_hash=x"]) {
      const reset = await get(pathname, { "Sec-Fetch-Dest": "document" });
      expect(reset.status, pathname).toBe(pathname === "/login/reset" ? 200 : 404);
      expectSharedHeaders(reset, "no-referrer");
    }
  });
});
