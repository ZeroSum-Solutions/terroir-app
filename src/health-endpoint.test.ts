// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockHttpsRequest = vi.fn();
vi.mock("node:https", () => ({
  default: {
    request: (...args: unknown[]) => mockHttpsRequest(...args),
  },
}));

const mockHttpRequest = vi.fn();
vi.mock("node:http", () => ({
  default: {
    request: (...args: unknown[]) => mockHttpRequest(...args),
  },
}));

const { GET } = await import("@/app/api/health/route");

type ProbeMode =
  | { kind: "response"; status: number }
  | { kind: "error"; error: Error & { code?: string } }
  | { kind: "timeout" };

function mockProbe(mode: ProbeMode, transport = mockHttpsRequest) {
  transport.mockImplementation(
    (
      _options: unknown,
      onResponse: (response: {
        statusCode: number;
        resume: () => void;
      }) => void,
    ) => {
      const handlers = new Map<string, (...args: unknown[]) => void>();
      const req = {
        on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
          handlers.set(event, handler);
          return req;
        }),
        destroy: vi.fn(),
        end: vi.fn(() => {
          if (mode.kind === "response") {
            onResponse({ statusCode: mode.status, resume: vi.fn() });
          } else if (mode.kind === "error") {
            handlers.get("error")?.(mode.error);
          } else {
            handlers.get("timeout")?.();
          }
        }),
      };
      return req;
    },
  );
}

const readinessReq = () =>
  new Request("http://127.0.0.1:3000/api/health?readiness=1");

describe("GET /api/health", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-21T09:00:00.000Z"));
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    vi.stubEnv("RAILWAY_GIT_COMMIT_SHA", "");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
    vi.stubEnv("TERROIR_RELEASE_SHA", "");
    vi.stubEnv("TERROIR_AGENT_MODEL", "");
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("preserves the HTTP 200 liveness contract without readiness query", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");

    const body = await res.json();
    expect(body).toEqual({
      status: "ok",
      db: "unconfigured",
      timestamp: "2026-12-21T09:00:00.000Z",
    });
  });

  it("returns ok readiness when configured database responds 2xx via bounded HEAD ping", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://candidate.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "srv-secret-do-not-expose");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "a".repeat(40));
    vi.stubEnv("TERROIR_AGENT_MODEL", "guided-demo");
    mockProbe({ kind: "response", status: 200 });

    const res = await GET(readinessReq());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      status: "ok",
      releaseSha: "a".repeat(40),
      assistantMode: "guided-demo",
      database: "configured",
      db: "connected",
      timestamp: "2026-12-21T09:00:00.000Z",
    });
    expect(mockHttpsRequest).toHaveBeenCalledWith(
      expect.objectContaining({ method: "HEAD", timeout: 3000 }),
      expect.any(Function),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reports degraded readiness when database is unconfigured without network I/O", async () => {
    vi.stubEnv("TERROIR_RELEASE_SHA", "b".repeat(40));

    const res = await GET(readinessReq());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "degraded",
      releaseSha: "b".repeat(40),
      assistantMode: "offline",
      database: "unconfigured",
      db: "unconfigured",
      timestamp: "2026-12-21T09:00:00.000Z",
    });
    expect(mockHttpsRequest).not.toHaveBeenCalled();
    expect(mockHttpRequest).not.toHaveBeenCalled();
  });

  it("reports RAILWAY_GIT_COMMIT_SHA as releaseSha on Railway deployments", async () => {
    const railwaySha = "c".repeat(40);
    vi.stubEnv("RAILWAY_GIT_COMMIT_SHA", railwaySha);

    const res = await GET(readinessReq());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "degraded",
      releaseSha: railwaySha,
      assistantMode: "offline",
      database: "unconfigured",
      db: "unconfigured",
      timestamp: "2026-12-21T09:00:00.000Z",
    });
  });

  it("reports degraded readiness on database probe timeout", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://candidate.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "srv-secret-do-not-expose");
    mockProbe({ kind: "timeout" });

    const res = await GET(readinessReq());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "degraded",
      releaseSha: null,
      assistantMode: "offline",
      database: "configured",
      db: "error",
      dbReason: "timeout",
      timestamp: "2026-12-21T09:00:00.000Z",
    });
  });

  it("reports degraded readiness on upstream non-2xx database response", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://candidate.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "srv-secret-do-not-expose");
    mockProbe({ kind: "response", status: 503 });

    const res = await GET(readinessReq());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "degraded",
      releaseSha: null,
      assistantMode: "offline",
      database: "configured",
      db: "error",
      dbReason: "upstream_non_2xx",
      timestamp: "2026-12-21T09:00:00.000Z",
    });
  });

  it.each([
    ["", "offline"],
    ["offline", "offline"],
    ["unknown-model-secret", "offline"],
    ["guided-demo", "guided-demo"],
    ["live", "live"],
  ] as const)(
    "derives assistantMode %s -> %s without echoing raw model string",
    async (configuredModel, expectedMode) => {
      vi.stubEnv("TERROIR_AGENT_MODEL", configuredModel);

      const res = await GET(readinessReq());
      const text = await res.text();
      const body = JSON.parse(text);

      expect(body.assistantMode).toBe(expectedMode);
      if (configuredModel === "unknown-model-secret") {
        expect(text).not.toContain("unknown-model-secret");
      }
    },
  );

  it("never leaks URLs, credentials, tenant IDs, or upstream errors", async () => {
    const secretUrl = "https://secret-tenant.supabase.co";
    const secretKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.supersecret";
    const tenantId = "11111111-2222-4333-8444-555555555555";
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", secretUrl);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", secretKey);
    // Unsafe non-SHA values in release env must be sanitized to null.
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", tenantId);
    vi.stubEnv("TERROIR_RELEASE_SHA", "https://leaked.example/token=abc");
    mockProbe({
      kind: "error",
      error: Object.assign(
        new Error(`connect ${secretUrl} tenant=${tenantId} key=${secretKey}`),
        { code: "ECONNREFUSED" },
      ),
    });

    const res = await GET(readinessReq());
    const text = await res.text();
    const body = JSON.parse(text);

    expect(res.status).toBe(200);
    expect(body).toEqual({
      status: "degraded",
      releaseSha: null,
      assistantMode: "offline",
      database: "configured",
      db: "error",
      dbReason: "probe_failed",
      timestamp: "2026-12-21T09:00:00.000Z",
    });
    for (const forbidden of [
      secretUrl,
      "secret-tenant",
      secretKey,
      tenantId,
      "https://leaked.example",
      "ECONNREFUSED",
    ]) {
      expect(text).not.toContain(forbidden);
    }
  });
});
