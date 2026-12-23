// @vitest-environment node
//
// The real @supabase/ssr client and Next's real cookie store over a fake fetch, so
// these are the Set-Cookie headers that a browser would receive.
import { appendMutableCookies, MutableRequestCookiesAdapter } from "next/dist/server/web/spec-extension/adapters/request-cookies";
import { RequestCookies } from "next/dist/server/web/spec-extension/cookies";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetRateLimitForTests } from "@/lib/api/rate-limit";

type Store = ReturnType<typeof MutableRequestCookiesAdapter.wrap>;
const jar = vi.hoisted(() => ({ store: null as unknown }));
vi.mock("next/headers", () => ({ cookies: async () => jar.store }));

import { POST } from "@/app/api/pilot/session/route";
import { createClient } from "./server";

const NAME = "sb-auth-auth-token";
const HTTPS = "https://app.example.test";
const LOOPBACK = "http://127.0.0.1:3140";
const user = (padding = 0) => ({ id: "00000000-0000-4000-8000-000000000001", aud: "authenticated", email: "actor@example.test", user_metadata: { note: "n".repeat(padding) } });
const session = (token: string, expiresIn: number, padding = 0) => ({
  access_token: token, refresh_token: `refresh-${token}`, token_type: "bearer", expires_in: expiresIn,
  expires_at: Math.floor(Date.now() / 1000) + expiresIn, user: user(padding),
});
const encoded = (value: unknown) => `base64-${Buffer.from(JSON.stringify(value)).toString("base64url")}`;

let upstream: ReturnType<typeof vi.fn>;
function useCookies(header = ""): void {
  jar.store = MutableRequestCookiesAdapter.wrap(new RequestCookies(new Headers(header ? { cookie: header } : {})) as never);
}
function setCookies(): string[] {
  const headers = new Headers();
  appendMutableCookies(headers, jar.store as Store);
  return headers.getSetCookie();
}
function answerAuth(next: ReturnType<typeof session>): void {
  upstream.mockImplementation(async (input: RequestInfo | URL) =>
    Response.json(String(input instanceof Request ? input.url : input).includes("/token") ? next : next.user));
}
function signIn(origin: string): Promise<Response> {
  return POST(new NextRequest(`${origin}/api/pilot/session`, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ email: "actor@example.test", password: "synthetic-password" }),
  }));
}
function expectPolicy(cookies: string[], secure: boolean): void {
  expect(cookies.length).toBeGreaterThan(0);
  for (const cookie of cookies) {
    expect(cookie).toMatch(/; HttpOnly/i);
    expect(cookie).toMatch(/; SameSite=lax/i);
    expect(cookie).toMatch(/; Path=\/(;|$)/);
    expect(/; Secure/i.test(cookie)).toBe(secure);
  }
}

describe("session cookies", () => {
  beforeEach(() => {
    __resetRateLimitForTests();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://auth.example.test");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_synthetic");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_AUTH_COOKIE_NAME", "");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", HTTPS);
    upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    useCookies();
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("are hidden from scripts and HTTPS-only when the app origin is HTTPS", async () => {
    answerAuth(session("new", 3600));
    expect((await signIn(HTTPS)).status).toBe(200);
    expect(upstream).toHaveBeenCalled();
    expect(setCookies().some((cookie) => cookie.startsWith(`${NAME}=base64-`))).toBe(true);
    expectPolicy(setCookies(), true);
  });

  it("omit Secure on local http, so sign-in still works there", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", LOOPBACK);
    answerAuth(session("new", 3600));
    expect((await signIn(LOOPBACK)).status).toBe(200);
    expectPolicy(setCookies(), false);
  });

  it("carry the same attributes on every chunk of a long session and under a configured name", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_AUTH_COOKIE_NAME", "terroir-session");
    answerAuth(session("new", 3600, 6000));
    expect((await signIn(HTTPS)).status).toBe(200);
    const names = setCookies().map((cookie) => cookie.split("=")[0]);
    expect(names).toEqual(expect.arrayContaining(["terroir-session.0", "terroir-session.1"]));
    expectPolicy(setCookies(), true);
  });

  it("read a session issued before this policy without asking for a new sign-in", async () => {
    answerAuth(session("old", 3600));
    useCookies(`${NAME}=${encoded(session("old", 3600))}`);
    const { data } = await (await createClient()).auth.getSession();
    expect(data.session?.access_token).toBe("old");
    expect(setCookies()).toEqual([]);
  });

  it("read earlier chunks, then replace them with protected cookies on renewal", async () => {
    const value = encoded(session("old", -60, 6000));
    const chunks = value.match(/.{1,3180}/g) ?? [];
    expect(chunks.length).toBeGreaterThan(2);
    useCookies(chunks.map((chunk, index) => `${NAME}.${index}=${chunk}`).join("; "));
    answerAuth(session("renewed", 3600));
    const { data } = await (await createClient()).auth.getSession();
    expect(data.session?.access_token).toBe("renewed");
    expect(JSON.stringify(upstream.mock.calls)).toContain("refresh-old");
    const written = setCookies();
    expect(written.some((cookie) => cookie.startsWith(`${NAME}=base64-`))).toBe(true);
    for (const index of chunks.keys()) {
      expect(written.find((cookie) => cookie.startsWith(`${NAME}.${index}=;`))).toMatch(/Max-Age=0/i);
    }
    expectPolicy(written, true);
  });

  it("stay HTTPS-only in production when the app origin is unusable", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "not an origin");
    answerAuth(session("renewed", 3600));
    useCookies(`${NAME}=${encoded(session("old", -60))}`);
    await (await createClient()).auth.getSession();
    expectPolicy(setCookies(), true);
  });
});
