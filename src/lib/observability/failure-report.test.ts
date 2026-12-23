// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { memorySink, newReference, reportFailure, routeTemplate, safeCode, stderrSink } from "./failure-report";

const EMAIL = "guest@example.test";
const TOKEN = "eyJhbGciOiJIUzI1NiJ9.c2VjcmV0.c2ln";
const COST = "1234.56";
const ID = "3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

function report(error: unknown, extra: Partial<Parameters<typeof reportFailure>[0]> = {}) {
  const sink = memorySink();
  const reference = reportFailure({ route: "/api/pilot/stock", operation: "GET", status: 503, error, ...extra }, sink);
  return { reference, records: sink.records };
}

describe("reportFailure", () => {
  it("writes exactly the allowed fields", () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
    vi.stubEnv("TERROIR_RELEASE_SHA", "abcdef1234567");
    const { reference, records } = report(Object.assign(new TypeError("boom"), { code: "PGRST116" }));
    expect(records).toEqual([{ reference, time: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/), release: "abcdef1234567",
      route: "/api/pilot/stock", operation: "GET", errorName: "TypeError", errorCode: "PGRST116" }]);
  });

  it("leaves an email, a token, a cost and an id out, wherever the error carries them", () => {
    for (const secret of [EMAIL, TOKEN, COST, ID, "SECRETTOKENVALUE", "123456"]) {
      const error = Object.assign(new Error(`failed for ${secret}`, { cause: Object.assign(new Error(secret), { code: `${secret}!` }) }), {
        name: secret, code: `${secret}.`, stack: `Error: ${secret}`, details: secret, body: { secret },
      });
      const { records } = report(error, { route: `/api/pilot/stock/${ID}?email=${EMAIL}&token=${TOKEN}&cost=${COST}`, operation: secret });
      expect(records).toHaveLength(1);
      expect(JSON.stringify(records)).not.toContain(secret);
      expect(records[0]).toMatchObject({ route: "/api/pilot/stock/[id]", operation: "OTHER", errorName: "Error", errorCode: null });
    }
  });

  it("writes nothing for an expected refusal", () => {
    for (const status of [200, 400, 401, 403, 409, 429]) {
      expect(report(new Error("refused"), { status })).toEqual({ reference: null, records: [] });
    }
  });

  it("still returns a reference when the sink or the error itself throws", () => {
    const broken = { write: () => { throw new Error("disk full"); } };
    expect(reportFailure({ route: "/x", operation: "GET", status: 503, error: null }, broken)).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    const hostile = Object.defineProperty(new Error("x"), "code", { get() { throw new Error("no"); } });
    expect(report(hostile).reference).not.toBeNull();
  });

  it("prints one JSON line to stderr", () => {
    const write = vi.spyOn(console, "error").mockImplementation(() => {});
    reportFailure({ route: "/api/pilot/stock", operation: "GET", status: 503, error: "text" }, stderrSink);
    expect(write).toHaveBeenCalledTimes(1);
    const [line] = write.mock.calls[0] as [string];
    expect(line).not.toContain("\n");
    expect(JSON.parse(line)).toMatchObject({ errorName: "UnknownError", errorCode: null });
  });
});

describe("safe fields", () => {
  it("takes the code from the cause of a failed fetch", () => {
    const error = new TypeError("fetch failed", { cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }) });
    expect(report(error).records[0]).toMatchObject({ errorName: "TypeError", errorCode: "ECONNREFUSED" });
  });

  it("accepts known code shapes only", () => {
    for (const code of ["ECONNREFUSED", "UND_ERR_SOCKET", "STOCK_PERMISSION_DENIED", "PGRST301", "PGRSTX00", "42501", "P0001", "HTTP_502"]) {
      expect(safeCode(code)).toBe(code);
    }
    for (const code of ["12500", "99999", "AKIA2EXAMPLE", "guest", "", "HTTP_200", 42501, null]) expect(safeCode(code)).toBeNull();
  });

  it("turns a path into a template", () => {
    expect(routeTemplate("/api/pilot/agent/conversations/[id]/route")).toBe("/api/pilot/agent/conversations/[id]");
    expect(routeTemplate(`/api/pilot/agent/conversations/${ID}?x=1`)).toBe("/api/pilot/agent/conversations/[id]");
    expect(routeTemplate("/api/pilot/receiving/cost-draft")).toBe("/api/pilot/receiving/cost-draft");
  });

  it("makes a new reference each time", () => {
    expect(new Set(Array.from({ length: 200 }, newReference)).size).toBe(200);
  });
});
