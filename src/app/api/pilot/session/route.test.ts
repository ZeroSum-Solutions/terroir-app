// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetRateLimitForTests } from "@/lib/api/rate-limit";
import { __forgetSignInsForTests } from "@/lib/auth/attempt-rate-limit";

const { createClientMock, persistSessionCookies } = vi.hoisted(() => ({ createClientMock: vi.fn(), persistSessionCookies: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock, createVerifiedSessionClient: async () => ({ client: await createClientMock(), persistSessionCookies }) }));

import { DELETE, POST } from "./route";

const origin = "http://127.0.0.1:3100";
const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;

function request(method: "POST" | "DELETE", body?: unknown, requestOrigin = origin) {
  return new NextRequest(`${origin}/api/pilot/session`, {
    method,
    headers: {
      Origin: requestOrigin,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function authClient(overrides: Record<string, unknown> = {}) {
  return {
    auth: {
      signInWithPassword: vi.fn().mockResolvedValue({
        data: { user: { id: "actor-1" } }, error: null,
      }),
      getUser: vi.fn().mockResolvedValue({
        data: { user: { id: "actor-1" } }, error: null,
      }),
      signOut: vi.fn().mockResolvedValue({ error: null }),
      ...overrides,
    },
  };
}

describe("POST /api/pilot/session", () => {
  beforeEach(() => {
    __resetRateLimitForTests();
    __forgetSignInsForTests();
    createClientMock.mockReset();
    persistSessionCookies.mockReset();
    process.env.NEXT_PUBLIC_APP_URL = origin;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (originalAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
  });

  it("rejects missing and foreign origins before Auth", async () => {
    const missing = new NextRequest(`${origin}/api/pilot/session`, {
      method: "POST",
      body: JSON.stringify({ email: "actor@example.test", password: "secret" }),
    });
    expect((await POST(missing)).status).toBe(403);
    expect((await POST(request("POST", {}, "https://example.test"))).status).toBe(403);
    expect(createClientMock).not.toHaveBeenCalled();
  });

  it.each(["foo://localhost/", "not an origin", "http://staging.example.test"])("answers a plain 403 when the app origin is configured as %s", async (value) => {
    process.env.NEXT_PUBLIC_APP_URL = value;
    for (const sent of ["null", origin, value]) {
      const response = await POST(request("POST", { email: "actor@example.test", password: "secret" }, sent));
      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect(createClientMock).not.toHaveBeenCalled();
  });

  it("answers the same 429 for an email under attack, with or without an account, before Auth", async () => {
    vi.stubEnv("TERROIR_CLIENT_ADDRESS_HEADER", "x-real-ip");
    vi.spyOn(Date, "now").mockReturnValue(100_000);
    const signInWithPassword = vi.fn().mockImplementation(async ({ email }: { email: string }) => email.startsWith("actor")
      ? { data: { user: { id: "actor-1" } }, error: null } : { data: { user: null }, error: { status: 400 } });
    createClientMock.mockResolvedValue(authClient({ signInWithPassword }));
    const refusals: unknown[] = [];
    for (const [index, email] of ["actor@example.test", "nobody@example.test"].entries()) {
      const attempt = (n: number) => {
        const sent = request("POST", { email, password: "secret" });
        sent.headers.set("x-real-ip", `198.51.${index}.${n}`);
        return POST(sent);
      };
      for (let n = 0; n < 10; n++) expect((await attempt(n)).status).toBe(index === 0 ? 200 : 401);
      const refused = await attempt(99);
      refusals.push([refused.status, [...refused.headers], await refused.text()]);
    }
    expect(refusals[0]).toEqual(refusals[1]);
    expect(refusals[0]).toEqual([429, expect.anything(), expect.stringContaining("Too many sign-in attempts")]);
    expect(signInWithPassword).toHaveBeenCalledTimes(20);
  });

  it("remembers where a person signed in, so an attack on their email does not stop them there", async () => {
    vi.stubEnv("TERROIR_CLIENT_ADDRESS_HEADER", "x-real-ip");
    vi.spyOn(Date, "now").mockReturnValue(100_000);
    const signInWithPassword = vi.fn().mockImplementation(async ({ password }: { password: string }) => password === "right"
      ? { data: { user: { id: "actor-1" } }, error: null } : { data: { user: null }, error: { status: 400 } });
    createClientMock.mockResolvedValue(authClient({ signInWithPassword }));
    const attempt = async (address: string, password: string) => {
      const sent = request("POST", { email: "owner@example.test", password });
      sent.headers.set("x-real-ip", address);
      return (await POST(sent)).status;
    };
    expect(await attempt("203.0.113.9", "right")).toBe(200);
    for (let n = 0; n < 9; n++) expect(await attempt(`198.51.100.${n}`, "guess")).toBe(401);
    expect(await attempt("198.51.100.0", "guess")).toBe(429);
    expect(await attempt("203.0.113.10", "right")).toBe(429);
    expect(await attempt("203.0.113.9", "right")).toBe(200);
  });

  it("validates the body without reflecting credentials", async () => {
    const normalized = request("POST", {
      email: "not-an-email",
      password: "visible-only-in-request",
      extra: true,
    });
    expect(new URL(normalized.url).origin).toBe("http://localhost:3100");
    const response = await POST(normalized);
    expect(response.status).toBe(400);
    await expect(response.text()).resolves.not.toContain("visible-only-in-request");
  });

  it("signs in and verifies the same actor", async () => {
    const client = authClient();
    createClientMock.mockResolvedValue(client);
    const response = await POST(request("POST", {
      email: "actor@example.test",
      password: "secret",
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(client.auth.signInWithPassword).toHaveBeenCalledWith({
      email: "actor@example.test",
      password: "secret",
    });
    expect(client.auth.getUser).toHaveBeenCalledOnce();
    expect(persistSessionCookies).toHaveBeenCalledOnce();
    await expect(response.json()).resolves.toEqual({ authenticated: true });
  });

  it("uses a generic denial for invalid credentials or a mismatched actor", async () => {
    const invalid = authClient({
      signInWithPassword: vi.fn().mockResolvedValue({ data: {}, error: {} }),
    });
    createClientMock.mockResolvedValueOnce(invalid);
    const denied = await POST(request("POST", {
      email: "actor@example.test", password: "wrong-secret",
    }));
    expect(denied.status).toBe(401);
    await expect(denied.text()).resolves.not.toContain("wrong-secret");

    const mismatch = authClient({
      getUser: vi.fn().mockResolvedValue({
        data: { user: { id: "different-actor" } }, error: null,
      }),
    });
    createClientMock.mockResolvedValueOnce(mismatch);
    expect((await POST(request("POST", {
      email: "actor@example.test", password: "secret",
    }))).status).toBe(401);
    expect(mismatch.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("preserves 429 when upstream auth throttles sign-in", async () => {
    for (const error of [{ status: 429 }, { code: "over_request_rate_limit" }]) {
      __resetRateLimitForTests();
      createClientMock.mockResolvedValueOnce(authClient({
        signInWithPassword: vi.fn().mockResolvedValue({ data: { user: null }, error }),
      }));
      const response = await POST(request("POST", { email: "actor@example.test", password: "secret" }));
      expect(response.status).toBe(429);
      expect(persistSessionCookies).not.toHaveBeenCalled();
    }
  });

  it("returns 503 when signInWithPassword fails due to upstream or transport unavailability", async () => {
    for (const error of [
      { status: 0 },
      { status: 503 },
      { status: 500 },
      { status: 408 },
      { name: "AuthRetryableFetchError", status: 0 },
      { name: "AuthUnknownError" },
      { code: "request_timeout" },
    ]) {
      __resetRateLimitForTests();
      createClientMock.mockResolvedValueOnce(authClient({
        signInWithPassword: vi.fn().mockResolvedValue({ data: { user: null }, error }),
      }));
      const response = await POST(request("POST", { email: "actor@example.test", password: "secret" }));
      expect(response.status).toBe(503);
      expect(persistSessionCookies).not.toHaveBeenCalled();
    }
  });

  it("does not persist new credentials when verification and remote cleanup both fail", async () => {
    const client = authClient({
      getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: { status: 503 } }),
      signOut: vi.fn().mockResolvedValue({ error: { status: 503 } }),
    });
    createClientMock.mockResolvedValue(client);
    expect((await POST(request("POST", { email: "actor@example.test", password: "secret" }))).status).toBe(503);
    expect(persistSessionCookies).not.toHaveBeenCalled();
  });

  it("does not persist new credentials when identity verification throws", async () => {
    createClientMock.mockResolvedValue(authClient({ getUser: vi.fn().mockRejectedValue(new Error("transport")) }));
    expect((await POST(request("POST", { email: "actor@example.test", password: "secret" }))).status).toBe(503);
    expect(persistSessionCookies).not.toHaveBeenCalled();
  });

  it("returns a generic unavailable response when Auth transport throws", async () => {
    createClientMock.mockRejectedValue(new Error("sensitive provider detail"));
    const response = await POST(request("POST", {
      email: "actor@example.test", password: "secret",
    }));
    expect(response.status).toBe(503);
    await expect(response.text()).resolves.not.toContain("sensitive provider detail");
  });

  it("limits validated sign-in attempts to five per minute before Auth and allows a later retry", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
    const client = authClient();
    createClientMock.mockResolvedValue(client);
    const credentials = { email: "actor@example.test", password: "secret" };
    for (let n = 0; n < 5; n++) expect((await POST(request("POST", credentials))).status).toBe(200);
    const response = await POST(request("POST", credentials));
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(client.auth.signInWithPassword).toHaveBeenCalledTimes(5);
    expect(persistSessionCookies).toHaveBeenCalledTimes(5);
    await expect(response.text()).resolves.not.toContain(credentials.password);
    clock.mockReturnValue(160_000);
    expect((await POST(request("POST", credentials))).status).toBe(200);
    expect(client.auth.signInWithPassword).toHaveBeenCalledTimes(6);
  });

  it("does not consume attempts for invalid bodies or rejected origins", async () => {
    createClientMock.mockResolvedValue(authClient());
    for (let n = 0; n < 6; n++) {
      expect((await POST(request("POST", { email: "invalid", password: "secret" }))).status).toBe(400);
      expect((await POST(request("POST", {}, "https://outside.example"))).status).toBe(403);
    }
    expect((await POST(request("POST", { email: "actor@example.test", password: "secret" }))).status).toBe(200);
  });
});

describe("DELETE /api/pilot/session", () => {
  beforeEach(() => {
    createClientMock.mockReset();
    persistSessionCookies.mockReset();
    process.env.NEXT_PUBLIC_APP_URL = origin;
  });

  afterEach(() => {
    if (originalAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
  });

  it("clears only the local session for a same-origin request", async () => {
    const client = authClient();
    createClientMock.mockResolvedValue(client);
    const response = await DELETE(request("DELETE"));
    expect(response.status).toBe(204);
    expect(client.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("rejects a foreign origin before sign-out", async () => {
    expect((await DELETE(request("DELETE", undefined, "https://example.test"))).status)
      .toBe(403);
    expect(createClientMock).not.toHaveBeenCalled();
  });
});
