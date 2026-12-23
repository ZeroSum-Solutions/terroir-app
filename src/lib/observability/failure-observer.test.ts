// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { observePilotFailures, REFERENCE_HEADER, reportUncaught } from "./failure-observer";
import { memorySink, type FailureSink } from "./failure-report";
import { noteFailure } from "./note-failure";
import { serve, type Answer } from "./observed-server.test-helper";

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function start(answer: Answer, sink: FailureSink) {
  cleanups.push(observePilotFailures(sink));
  const server = await serve(answer);
  cleanups.push(server.close);
  return server.origin;
}

/** A closed loopback port that fetch does not block by number. */
async function refusedUrl() {
  const server = await serve(() => new Response());
  await server.close();
  return `${server.origin}/rest`;
}

const BODY = { message: "Pilot data is temporarily unavailable." };
const unavailable = () => Response.json(BODY, { status: 503, headers: { "Cache-Control": "no-store" } });

describe("observePilotFailures", () => {
  it("adds a reference to a 503 and records it once, leaving the answer unchanged", async () => {
    const sink = memorySink();
    const origin = await start(unavailable, sink);
    const response = await fetch(`${origin}/api/pilot/stock?email=guest@example.test`);
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(BODY);
    expect(sink.records).toHaveLength(1);
    expect(sink.records[0]).toMatchObject({ reference: response.headers.get(REFERENCE_HEADER), route: "/api/pilot/stock",
      operation: "GET", errorName: "HandledFailureError", errorCode: "HTTP_503" });
  });

  it.each([200, 400, 401, 403, 409, 429])("writes nothing and adds no header for %i", async (status) => {
    const sink = memorySink();
    const origin = await start(() => Response.json(BODY, { status }), sink);
    const response = await fetch(`${origin}/api/pilot/stock`);
    expect(response.headers.has(REFERENCE_HEADER)).toBe(false);
    expect(sink.records).toEqual([]);
  });

  it("ignores addresses outside the pilot API", async () => {
    const sink = memorySink();
    const origin = await start(unavailable, sink);
    for (const path of ["/api/health", "/api/pilots", "/pilot"]) {
      expect((await fetch(origin + path)).headers.has(REFERENCE_HEADER)).toBe(false);
    }
    expect(sink.records).toEqual([]);
  });

  it("does not change the response when the sink throws", async () => {
    const origin = await start(unavailable, { write: () => { throw new Error("disk full"); } });
    const response = await fetch(`${origin}/api/pilot/stock`);
    expect(response.status).toBe(503);
    expect(response.headers.get(REFERENCE_HEADER)).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    expect(await response.json()).toEqual(BODY);
  });

  it("names a refused connection the route swallowed", async () => {
    const sink = memorySink();
    const target = await refusedUrl();
    const origin = await start(async () => {
      try { await fetch(target); } catch { /* as the routes do */ }
      return unavailable();
    }, sink);
    await fetch(`${origin}/api/pilot/stock`);
    expect(sink.records).toMatchObject([{ errorName: "UpstreamError", errorCode: "ECONNREFUSED" }]);
  });

  it("names the database error of the request that met it, across a shared connection", async () => {
    const upstream = await serve((request) => request.url === "/bad"
      ? new Response("private", { status: 403, headers: { "Proxy-Status": "PostgREST; error=42501" } })
      : new Response("busy", { status: 502 }));
    cleanups.push(upstream.close);
    const sink = memorySink();
    const origin = await start(async (request) => {
      await (await fetch(upstream.origin + (request.url?.endsWith("/history") ? "/bad" : "/other"))).text();
      return unavailable();
    }, sink);
    for (let round = 0; round < 3; round += 1) {
      await Promise.all(["receiving/history", "stock"].map(async (path) => (await fetch(`${origin}/api/pilot/${path}`)).text()));
    }
    expect(sink.records).toHaveLength(6);
    for (const record of sink.records) {
      expect(record.errorCode).toBe(record.route.endsWith("/history") ? "42501" : "HTTP_502");
    }
  });

  it("reports an uncaught error once, under the reference the response carries", async () => {
    const sink = memorySink();
    const origin = await start((request) => {
      reportUncaught(new RangeError("guest@example.test"), { method: request.method ?? "" }, { routePath: "/api/pilot/stock/route" }, sink);
      return new Response(null, { status: 500 });
    }, sink);
    const response = await fetch(`${origin}/api/pilot/stock`);
    expect(sink.records).toHaveLength(1);
    expect(sink.records[0]).toMatchObject({ reference: response.headers.get(REFERENCE_HEADER), route: "/api/pilot/stock", errorName: "RangeError" });
  });
});

describe("the cause of a handled failure", () => {
  /** Runs one request whose handler does `work` and then answers 503, and returns its record. */
  async function recorded(work: () => unknown) {
    const sink = memorySink();
    const origin = await start(async () => { await work(); return unavailable(); }, sink);
    expect((await fetch(`${origin}/api/pilot/stock`)).status).toBe(503);
    expect(sink.records).toHaveLength(1);
    return sink.records[0];
  }
  async function upstream(answer: Answer) {
    const server = await serve(answer);
    cleanups.push(server.close);
    return server.origin;
  }
  const conflict = () => new Response("", { status: 409, headers: { "Proxy-Status": "PostgREST; error=40001" } });

  it("is the error the route noted, not a harmless upstream refusal", async () => {
    const origin = await upstream(() => new Response("", { status: 404 }));
    expect(await recorded(async () => { await fetch(origin); noteFailure(new TypeError("schema drift")); }))
      .toMatchObject({ errorName: "TypeError", errorCode: null });
  });

  it("takes the upstream code when the noted error only wraps the failed call", async () => {
    const origin = await upstream(conflict);
    expect(await recorded(async () => { await fetch(origin); noteFailure(new Error("read failed")); }))
      .toMatchObject({ errorName: "Error", errorCode: "40001" });
  });

  it("is a fixed code for a branch with no error, and the last note wins", async () => {
    expect(await recorded(() => { noteFailure(new Error("x")); noteFailure(null, "CATALOG_TOO_LARGE"); }))
      .toMatchObject({ errorName: "HandledFailureError", errorCode: "CATALOG_TOO_LARGE" });
  });

  it("falls back to the upstream failure when the note is empty", async () => {
    const target = await refusedUrl();
    expect(await recorded(async () => { await fetch(target).catch(() => {}); noteFailure(null); }))
      .toMatchObject({ errorName: "UpstreamError", errorCode: "ECONNREFUSED" });
  });

  it("is reached from a separately bundled copy of noteFailure", async () => {
    vi.resetModules();
    const other = await import("./note-failure");
    expect(other.noteFailure).not.toBe(noteFailure);
    expect(await recorded(() => other.noteFailure(new RangeError("x")))).toMatchObject({ errorName: "RangeError" });
  });

  it("forgets an upstream failure that a retry got past", async () => {
    let calls = 0;
    const origin = await upstream(() => (calls += 1) === 1 ? conflict() : new Response("ok"));
    expect(await recorded(async () => { await (await fetch(origin)).text(); await (await fetch(origin)).text(); }))
      .toMatchObject({ errorName: "HandledFailureError", errorCode: "HTTP_503" });
  });

  it("keeps what failed before the note when a clean-up call then works, or fails another way", async () => {
    const origin = await upstream((request) => request.url === "/fail" ? new Response("", { status: 502 })
      : new Response("", { status: request.url === "/ok" ? 200 : 403 }));
    const call = async (path: string) => { await (await fetch(origin + path)).text(); };
    const target = await refusedUrl();
    for (const cleanUp of [() => call("/ok"), () => fetch(target).catch(() => {})]) {
      expect(await recorded(async () => { await call("/fail"); noteFailure(new Error("read failed")); await cleanUp(); }))
        .toMatchObject({ errorName: "Error", errorCode: "HTTP_502" });
    }
    expect(await recorded(async () => { await call("/fail"); noteFailure(null); await call("/ok"); }))
      .toMatchObject({ errorName: "UpstreamError", errorCode: "HTTP_502" });
    expect(await recorded(async () => { noteFailure(new Error("own fault")); await call("/refused"); }))
      .toMatchObject({ errorName: "Error", errorCode: null });
  });

  it("keeps the first memory when the same error is noted again after clean-up", async () => {
    const origin = await upstream((request) => new Response("", { status: request.url === "/ok" ? 200 : 502 }));
    expect(await recorded(async () => {
      const error = new Error("read failed");
      await (await fetch(`${origin}/fail`)).text();
      noteFailure(error);
      await (await fetch(`${origin}/ok`)).text();
      noteFailure(error);
    })).toMatchObject({ errorName: "Error", errorCode: "HTTP_502" });
  });

  it("keeps a refused connection over a refusal and a success that ran beside it", async () => {
    const target = await refusedUrl();
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const origin = await upstream(async (request) => { await held; return new Response("", { status: request.url === "/ok" ? 200 : 404 }); });
    expect(await recorded(async () => {
      const beside = [fetch(`${origin}/ok`), fetch(`${origin}/missing`)];
      await fetch(target).catch(() => {});
      release();
      await Promise.all(beside);
    })).toMatchObject({ errorName: "UpstreamError", errorCode: "ECONNREFUSED" });
  });

  it("names an upstream timeout, noted or not", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    cleanups.push(() => release());
    const origin = await upstream(async () => { await held; return new Response(); });
    const timeOut = () => fetch(origin, { signal: AbortSignal.timeout(50) }).catch((error: unknown) => error);
    expect(await recorded(timeOut)).toMatchObject({ errorName: "UpstreamError", errorCode: "UPSTREAM_TIMEOUT" });
    expect(await recorded(async () => noteFailure(await timeOut()))).toMatchObject({ errorName: "TimeoutError", errorCode: "UPSTREAM_TIMEOUT" });
  });

  it("does nothing outside a watched request", () => {
    expect(() => noteFailure(new Error("x"))).not.toThrow();
  });
});

describe("the watcher", () => {
  it("replaces an earlier one, so a second registration does not report twice", async () => {
    const first = memorySink();
    const second = memorySink();
    cleanups.push(observePilotFailures(first));
    const origin = await start(unavailable, second);
    const response = await fetch(`${origin}/api/pilot/stock`);
    expect(first.records).toEqual([]);
    expect(second.records).toMatchObject([{ reference: response.headers.get(REFERENCE_HEADER) }]);
  });

  it("logs a known route and never an address as typed", async () => {
    const sink = memorySink();
    const origin = await start(unavailable, sink);
    const id = "3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b";
    for (const path of ["agent/conversations/private-guest", `agent/conversations/${id}`, "private-guest"]) await fetch(`${origin}/api/pilot/${path}`);
    expect(sink.records.map((record) => record.route)).toEqual(["/api/pilot/unknown", "/api/pilot/agent/conversations/[id]", "/api/pilot/unknown"]);
  });
});

describe("reportUncaught for a page", () => {
  it("uses Next's hash digest as the reference and never another digest", () => {
    const sink = memorySink();
    const page = { routePath: "/pilot/count" };
    reportUncaught(Object.assign(new Error("x"), { digest: "2338461731" }), { method: "GET" }, page, sink);
    reportUncaught(Object.assign(new Error("x"), { digest: "guest@example.test" }), { method: "GET" }, page, sink);
    expect(sink.records[0]).toMatchObject({ reference: "2338461731", route: "/pilot/count" });
    expect(sink.records[1].reference).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
  });

  it("still records an error whose digest is too large for a hash or throws when read", () => {
    const sink = memorySink();
    const hostile = Object.defineProperty(new Error("x"), "digest", { get() { throw new Error("no"); } });
    for (const error of [Object.assign(new Error("x"), { digest: "9876543210" }), hostile]) {
      reportUncaught(error, { method: "GET" }, { routePath: "/pilot/count" }, sink);
    }
    expect(sink.records).toHaveLength(2);
    for (const record of sink.records) expect(record.reference).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
  });
});
