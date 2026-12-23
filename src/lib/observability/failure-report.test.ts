// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { requireSupabasePublicConfig } from "@/lib/supabase/config";
import { safeCode } from "./failure-codes";
import { memorySink, newReference, reportFailure, routeTemplate, stderrSink } from "./failure-report";

const EMAIL = "guest@example.test";
const TOKEN = "eyJhbGciOiJIUzI1NiJ9.c2VjcmV0.c2ln";
const COST = "1234.56";
const ID = "3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b";

/** Values shaped like a code: capitals, underscores, a code prefix, or five digits. */
const LOOKALIKES = ["SECRETTOKENVALUE", "PRIVATE_GUEST_NAME", "EPRIVATEGUEST", "ERR_PRIVATE_GUEST", "UND_ERR_PRIVATE_GUEST",
  "PGRST_PRIVATE", "HTTP_PRIVATE", "STOCK_PRIVATE_GUEST", "123456", "90210",
  "PrivateGuestError", "HVKEY", "20123"];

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
    for (const secret of [EMAIL, TOKEN, COST, ID, ...LOOKALIKES]) {
      const error = Object.assign(new Error(`failed for ${secret}`, { cause: Object.assign(new Error(secret), { code: secret }) }), {
        name: secret, code: secret, stack: `Error: ${secret}`, details: secret, body: { secret },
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
    const { reference, records } = report(hostile);
    expect(records).toEqual([expect.objectContaining({ reference, errorName: "Error", errorCode: null })]);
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

  it("reads a database error returned as a plain object, alone or as a cause", () => {
    const database = { code: "40001", message: "private", details: EMAIL, hint: null };
    expect(report(database).records[0]).toMatchObject({ errorName: "DatabaseError", errorCode: "40001" });
    expect(report(new Error("setup", { cause: database })).records[0]).toMatchObject({ errorName: "Error", errorCode: "40001" });
  });

  it("names a server that was started without its database settings", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    let caught: unknown;
    try { requireSupabasePublicConfig(); } catch (error) { caught = error; }
    expect(report(caught).records[0]).toMatchObject({ errorName: "Error", errorCode: "AUTH_NOT_CONFIGURED" });
  });

  it("gives a timeout, an abort and a schema failure a fixed code", () => {
    const parsed = z.object({ id: z.string() }).safeParse({ id: 1 });
    for (const [error, name, code] of [
      [new DOMException(EMAIL, "TimeoutError"), "TimeoutError", "UPSTREAM_TIMEOUT"],
      [new DOMException(EMAIL, "AbortError"), "AbortError", "UPSTREAM_ABORTED"],
      [parsed.error, "ZodError", "DATA_SHAPE_INVALID"],
    ] as const) expect(report(error).records[0]).toMatchObject({ errorName: name, errorCode: code });
  });

  it("accepts known codes only", () => {
    for (const code of ["ECONNREFUSED", "UND_ERR_SOCKET", "STOCK_PERMISSION_DENIED", "PGRST301", "CATALOG_TOO_LARGE", "PGRSTX00", "42501", "57014", "P0001", "PT409", "HTTP_502"]) {
      expect(safeCode(code)).toBe(code);
    }
    expect(safeCode("reconciliation_read_unavailable")).toBe("RECONCILIATION_READ_UNAVAILABLE");
    for (const code of ["12500", "99999", "AKIA2EXAMPLE", "guest", "", "HTTP_200", 42501, null, ...LOOKALIKES]) expect(safeCode(code)).toBeNull();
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
