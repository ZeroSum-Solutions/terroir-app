// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { observePilotFailures, REFERENCE_HEADER, reportUncaught } from "./failure-observer";
import { memorySink, type FailureSink } from "./failure-report";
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
      await (await fetch(upstream.origin + (request.url?.endsWith("/count") ? "/bad" : "/other"))).text();
      return unavailable();
    }, sink);
    for (let round = 0; round < 3; round += 1) {
      await Promise.all(["count", "stock"].map(async (path) => (await fetch(`${origin}/api/pilot/${path}`)).text()));
    }
    expect(sink.records).toHaveLength(6);
    for (const record of sink.records) {
      expect(record.errorCode).toBe(record.route.endsWith("/count") ? "42501" : "HTTP_502");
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

describe("reportUncaught for a page", () => {
  it("uses Next's hash digest as the reference and never another digest", () => {
    const sink = memorySink();
    const page = { routePath: "/pilot/count" };
    reportUncaught(Object.assign(new Error("x"), { digest: "2338461731" }), { method: "GET" }, page, sink);
    reportUncaught(Object.assign(new Error("x"), { digest: "guest@example.test" }), { method: "GET" }, page, sink);
    expect(sink.records[0]).toMatchObject({ reference: "2338461731", route: "/pilot/count" });
    expect(sink.records[1].reference).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
  });
});
