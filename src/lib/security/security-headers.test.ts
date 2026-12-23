// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NOT_FOUND_DOCUMENT_CSP } from "@/lib/pilot/not-found-document";
import { proxy } from "@/proxy";
import { pageContentPolicy, strictTransportSecurity } from "./content-policy";
import { GLOBAL_ERROR_SCRIPT, LAYOUT_SCRIPT } from "./inline-scripts";

const ORIGIN = "http://127.0.0.1:3100";
const csp = (response: Response) => response.headers.get("content-security-policy");
const directive = (policy: string, name: string) =>
  policy.split("; ").find((part) => part.startsWith(`${name} `));

afterEach(() => { vi.unstubAllEnvs(); });

describe("page content policy", () => {
  it("limits scripts to this site, the nonce and the two inline scripts", () => {
    const hashes = [LAYOUT_SCRIPT, GLOBAL_ERROR_SCRIPT]
      .map((script) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`);
    expect(directive(pageContentPolicy("abc", false), "script-src"))
      .toBe(`script-src 'self' 'nonce-abc' ${hashes.join(" ")}`);
  });

  it("closes framing, base, plugins and outside form posts", () => {
    const policy = pageContentPolicy("abc", false);
    for (const part of ["default-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"]) {
      expect(policy.split("; ")).toContain(part);
    }
  });

  it("allows eval and hot reload sockets in development only", () => {
    const development = pageContentPolicy("abc", true);
    expect(development).toContain("'unsafe-eval'");
    expect(directive(development, "connect-src")).toBe("connect-src 'self' ws:");
    vi.stubEnv("NODE_ENV", "production");
    expect(pageContentPolicy("abc")).not.toMatch(/unsafe-eval|ws:/);
  });

  it.each([
    ["src/app/layout.tsx", "LAYOUT_SCRIPT"],
    ["src/app/global-error.tsx", "GLOBAL_ERROR_SCRIPT"],
  ])("%s has no inline script the policy does not know", (file, name) => {
    const source = readFileSync(path.join(process.cwd(), file), "utf8");
    expect(source.match(/<script[^>]*>/gi)).toEqual([`<script dangerouslySetInnerHTML={{ __html: ${name} }} />`]);
  });

  it("turns off Zod's code generation before any bundle runs", async () => {
    const shared = globalThis as { __zod_globalConfig?: object };
    const before = shared.__zod_globalConfig;
    try {
      delete shared.__zod_globalConfig;
      new Function(LAYOUT_SCRIPT)();
      vi.resetModules();
      const { z } = await import("zod");
      expect(z.config().jitless).toBe(true);
      expect(z.object({ a: z.string() }).parse({ a: "b" })).toEqual({ a: "b" });
    } finally {
      shared.__zod_globalConfig = before;
      vi.resetModules();
    }
  });

  it("renders the root layout per request, so the nonce reaches Next's scripts", () => {
    expect(readFileSync(path.join(process.cwd(), "src/app/layout.tsx"), "utf8")).toContain("await connection();");
  });
});

describe("proxy security headers", () => {
  it.each(["/", "/login", "/pilot", "/pilot/today"])("gives page %s a fresh policy and shows the same one to Next", (pathname) => {
    const [first, second] = [0, 1].map(() => proxy(new NextRequest(`${ORIGIN}${pathname}`)));
    expect(csp(first)).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/]{22}=='/);
    expect(first.headers.get("x-middleware-request-content-security-policy")).toBe(csp(first));
    expect(csp(second)).not.toBe(csp(first));
  });

  it("does not let a caller choose the nonce", () => {
    const response = proxy(new NextRequest(`${ORIGIN}/pilot`, {
      headers: { "Content-Security-Policy": "script-src 'nonce-chosen'" },
    }));
    expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(csp(response));
    expect(csp(response)).not.toContain("chosen");
  });

  it("keeps the other request headers when it passes a page on", () => {
    const response = proxy(new NextRequest(`${ORIGIN}/pilot`, { headers: { Cookie: "a=1", RSC: "1" } }));
    expect(response.headers.get("x-middleware-request-cookie")).toBe("a=1");
    expect(response.headers.get("x-middleware-request-rsc")).toBe("1");
  });

  it("keeps the stricter policy of the not-found page", () => {
    const response = proxy(new NextRequest(`${ORIGIN}/cellar`, { headers: { "Sec-Fetch-Dest": "document" } }));
    expect(response.status).toBe(404);
    expect(csp(response)).toBe(NOT_FOUND_DOCUMENT_CSP);
  });

  it.each(["/api/health", "/api/pilot/stock/export", "/api/pilot/collection/photo", "/_next/static/chunks/app.js"])(
    "leaves %s on the shared strict policy from next.config.ts", (pathname) => {
      const response = proxy(new NextRequest(`${ORIGIN}${pathname}`));
      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(csp(response)).toBeNull();
    });
});

describe("transport security", () => {
  it("is sent on every answer for a hosted HTTPS origin, for this host only", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example");
    const answers = [
      proxy(new NextRequest("https://app.example/pilot")),
      proxy(new NextRequest("https://app.example/api/health")),
      proxy(new NextRequest("https://app.example/cellar")),
      proxy(new NextRequest("https://app.example/api/pilot/service", { method: "POST" })),
    ];
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 404, 403]);
    for (const answer of answers) expect(answer.headers.get("strict-transport-security")).toBe("max-age=31536000");
  });

  it.each(["https://app.example.", "https://[::ffff:10.0.0.1]"])("is sent for %s, which is not this machine", (origin) => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
    expect(strictTransportSecurity()).toBe("max-age=31536000");
  });

  it.each([
    "http://localhost:3140", "http://127.0.0.1:3140", "https://localhost", "https://127.0.0.1:3140",
    "https://[::1]:3140", "https://terroir.localhost", "https://localhost.", "https://terroir.localhost.",
    "https://[::ffff:127.0.0.1]", "https://[::ffff:127.8.0.1]:3140", "http://app.example", "not a url", "",
  ])("is not sent for %j", (origin) => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
    expect(strictTransportSecurity()).toBeNull();
    expect(proxy(new NextRequest(`${ORIGIN}/pilot`)).headers.get("strict-transport-security")).toBeNull();
  });
});
