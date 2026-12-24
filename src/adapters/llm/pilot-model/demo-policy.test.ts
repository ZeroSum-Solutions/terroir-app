// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runTurn } from "@/domains/agents/conversation";
import { BUSINESS, turnContext, VENUE } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { createReadToolRegistry } from "@/domains/agents/tools";
import { fakePorts } from "@/domains/agents/tools/fixtures.test-helper";
import { DEMO_CAP_MICRO, openDemoLedger } from "./demo-ledger";
import { createDemoFetch, DEMO_MODEL, parseDemoVenues, resolvePrivateDemo, worstCaseMicro } from "./demo-policy";
import { createLivePilotModel } from "./index";
import { makeFallback } from "./pilot-model.test-helper";

const FRESH = JSON.stringify({ version: 1, settledMicro: 0, pending: {} });
const KEY = "stub-key-not-real";
let dir: string;
let ledgerPath: string;
let server: Server;
let requests: { path: string; auth: string | undefined; body: Record<string, unknown> }[];
let reply: { status: number; body: unknown };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "demo-ledger-"));
  ledgerPath = join(dir, "ledger.json");
  writeFileSync(ledgerPath, FRESH);
  requests = [];
  reply = { status: 200, body: { choices: [{ finish_reason: "stop", message: { content: "Hello from the stub." } }], usage: { prompt_tokens: 100, completion_tokens: 10 } } };
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += String(chunk); });
    req.on("end", () => {
      requests.push({ path: req.url ?? "", auth: req.headers.authorization, body: JSON.parse(raw) as Record<string, unknown> });
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterEach(async () => {
  await new Promise<void>((done) => server.close(() => done()));
  rmSync(dir, { recursive: true, force: true });
});

const stubUrl = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const spent = () => JSON.parse(readFileSync(ledgerPath, "utf8")) as { settledMicro: number; pending: Record<string, number> };
const env = (extra: Record<string, string | undefined> = {}) => ({
  TERROIR_PRIVATE_DEMO_MODEL: "deepseek", DEEPSEEK_API_KEY: KEY, TERROIR_DEMO_VENUES: VENUE, TERROIR_DEMO_LEDGER: ledgerPath, ...extra,
});
/** The real hosts pass the real allowlist, then the call is sent to the loopback stub instead. */
const toStub: typeof fetch = (url, init) => fetch(`${stubUrl()}${new URL(String(url)).pathname}`, init);

function ask(live: ReturnType<typeof resolvePrivateDemo>, venueId = VENUE) {
  const model = createLivePilotModel({ config: live?.config ?? null, policyPort: live!.policyPort, fallbackModel: makeFallback().model, fetchImpl: live!.fetchImpl });
  return runTurn({ context: turnContext({ venueId, capabilities: ["can_view_catalog", "can_count", "can_receive"] }), message: "Say hello.", history: [], model,
    tools: createReadToolRegistry(fakePorts({}).ports), writer: { propose: async () => { throw new Error("no write"); } } as never });
}

describe("private demo model, against a loopback stub", () => {
  it("goes live for an allowlisted venue, sends the documented request and settles from usage", async () => {
    const live = resolvePrivateDemo(env(), toStub)!;
    const result = await ask(live);
    expect(JSON.stringify(result)).toContain("Hello from the stub.");
    expect(requests).toHaveLength(1);
    expect(requests[0].path).toBe("/chat/completions");
    expect(requests[0].auth).toBe(`Bearer ${KEY}`);
    expect(requests[0].body).toMatchObject({ model: DEMO_MODEL, max_tokens: 1024, thinking: { type: "disabled" } });
    expect(requests[0].body).not.toHaveProperty("parallel_tool_calls");
    expect(spent()).toEqual({ version: 1, settledMicro: 100 * 30 + 10 * 120, pending: {} });
  });

  it("passes a tool call through in the OpenAI shape", async () => {
    const live = resolvePrivateDemo(env(), toStub)!;
    reply = { status: 200, body: { choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "unknown_tool", arguments: "{}" } }] } }], usage: { prompt_tokens: 5, completion_tokens: 5 } } };
    await ask(live);
    // The stub offers a tool the request did not, so the turn asks once more: every call is settled from its own usage.
    expect(requests.length).toBeGreaterThanOrEqual(1);
    expect(Object.keys(requests[0].body)).toContain("tools");
    expect(spent().settledMicro).toBe(requests.length * (5 * 30 + 5 * 120));
  });

  it.each([
    ["another venue", env(), "11111111-1111-4111-8111-111111111111"],
    ["a missing key", env({ DEEPSEEK_API_KEY: undefined }), VENUE],
    ["a blank key", env({ DEEPSEEK_API_KEY: "  " }), VENUE],
    ["a missing venue list", env({ TERROIR_DEMO_VENUES: undefined }), VENUE],
    ["a venue list with a non-id", env({ TERROIR_DEMO_VENUES: `${VENUE},all` }), VENUE],
    ["a missing ledger path", env({ TERROIR_DEMO_LEDGER: undefined }), VENUE],
    ["a ledger path in the repository", env({ TERROIR_DEMO_LEDGER: join(process.cwd(), "ledger.json") }), VENUE],
    ["no opt-in", env({ TERROIR_PRIVATE_DEMO_MODEL: undefined }), VENUE],
  ])("makes no call for %s", async (_name, vars, venue) => {
    const live = resolvePrivateDemo(vars, toStub);
    if (live) await ask(live, venue);
    expect(requests).toHaveLength(0);
    expect(spent().settledMicro).toBe(0);
  });

  it.each([
    ["a missing ledger", () => rmSync(ledgerPath)],
    ["a damaged ledger", () => writeFileSync(ledgerPath, "{not json")],
    ["a ledger with an extra key", () => writeFileSync(ledgerPath, JSON.stringify({ version: 1, settledMicro: 0, pending: {}, extra: 1 }))],
    ["a negative balance", () => writeFileSync(ledgerPath, JSON.stringify({ version: 1, settledMicro: -1, pending: {} }))],
  ])("makes no call for %s", async (_name, damage) => {
    const live = resolvePrivateDemo(env(), toStub)!;
    damage();
    const result = await ask(live);
    expect(requests).toHaveLength(0);
    expect(result).toBeDefined();
  });

  it("refuses a request whose worst case would pass 1000 cents, and keeps the ledger as it was", async () => {
    const nearly = DEMO_CAP_MICRO - 1000;
    writeFileSync(ledgerPath, JSON.stringify({ version: 1, settledMicro: nearly, pending: {} }));
    const live = resolvePrivateDemo(env(), toStub)!;
    await ask(live);
    expect(requests).toHaveLength(0);
    expect(spent().settledMicro).toBe(nearly);
  });

  it("counts a failed network call at its full reservation", async () => {
    const ledger = openDemoLedger(ledgerPath)!;
    const failing = createDemoFetch({ ledger, hosts: ["127.0.0.1:1"], inner: async () => { throw new Error("down"); } });
    await expect(failing("http://127.0.0.1:1/chat/completions", { method: "POST", body: JSON.stringify({ model: DEMO_MODEL, messages: [] }) })).rejects.toThrow("down");
    expect(spent().settledMicro).toBeGreaterThan(1024 * 120);
  });

  it("keeps the reservation when the reply has no usable usage", async () => {
    reply = { status: 200, body: { choices: [] } };
    const ledger = openDemoLedger(ledgerPath)!;
    const body = JSON.stringify({ model: DEMO_MODEL, messages: [], max_tokens: 5000 });
    await createDemoFetch({ ledger, hosts: [stubUrl().slice(7)] })(`${stubUrl()}/v1/chat/completions`, { method: "POST", body });
    expect(requests[0].body.max_tokens).toBe(1024);
    expect(requests[0].path).toBe("/chat/completions");
    expect(spent().settledMicro).toBeGreaterThanOrEqual(1024 * 120);
  });

  it.each([
    ["a host off the list", "https://api.deepseek.com.example.net/chat/completions"],
    ["a lookalike with credentials", "https://api.deepseek.com@evil.example/chat/completions"],
    ["plain http to the real host", "http://api.deepseek.com/chat/completions"],
    ["another path", "https://api.deepseek.com/user/balance"],
  ])("refuses %s before anything leaves", async (_name, url) => {
    const ledger = openDemoLedger(ledgerPath)!;
    let called = false;
    const guarded = createDemoFetch({ ledger, inner: async () => { called = true; return new Response("{}"); } });
    await expect(guarded(url, { method: "POST", body: JSON.stringify({ model: DEMO_MODEL }) })).rejects.toThrow("demo_host_refused");
    expect(called).toBe(false);
    expect(spent().pending).toEqual({});
  });

  it("refuses another model name", async () => {
    const guarded = createDemoFetch({ ledger: openDemoLedger(ledgerPath)!, inner: async () => new Response("{}") });
    await expect(guarded("https://api.deepseek.com/chat/completions", { method: "POST", body: JSON.stringify({ model: "other" }) })).rejects.toThrow("demo_model_refused");
  });

  it("serialises concurrent reservations under the lock and survives a restart", async () => {
    const first = openDemoLedger(ledgerPath)!;
    const ids = await Promise.all(Array.from({ length: 10 }, () => first.reserve(100_000_000)));
    expect(ids.filter(Boolean)).toHaveLength(10);
    expect(await first.reserve(1)).toBeNull();
    const reopened = openDemoLedger(ledgerPath)!;
    expect(reopened.remainingCents()).toBe(0);
    expect(await reopened.reserve(1)).toBeNull();
  });

  it("refuses a ledger path that is relative or inside the working tree", () => {
    expect(openDemoLedger("ledger.json")).toBeNull();
    expect(openDemoLedger(join(process.cwd(), "x", "ledger.json"))).toBeNull();
  });

  it("parses venues strictly and prices the worst case at the peak rates", () => {
    expect(parseDemoVenues(undefined)).toBeNull();
    expect(parseDemoVenues("")).toBeNull();
    expect([...parseDemoVenues(`${VENUE.toUpperCase()}, ${BUSINESS}`)!]).toEqual([VENUE, BUSINESS]);
    expect(worstCaseMicro(1000, 1024)).toBe(1000 * 30 + 1024 * 120);
  });

  it.each([
    ["zero prompt tokens", { prompt_tokens: 0, completion_tokens: 0 }],
    ["a count past the safe range once priced", { prompt_tokens: Number.MAX_SAFE_INTEGER, completion_tokens: 1 }],
    ["a missing count", { prompt_tokens: 5 }],
  ])("keeps the reservation for usage with %s", async (_name, usage) => {
    reply = { status: 200, body: { choices: [], usage } };
    const ledger = openDemoLedger(ledgerPath)!;
    await createDemoFetch({ ledger, hosts: [stubUrl().slice(7)] })(`${stubUrl()}/chat/completions`, { method: "POST", body: JSON.stringify({ model: DEMO_MODEL, messages: [] }) });
    expect(spent().settledMicro).toBeGreaterThan(1024 * 120);
  });

  it.each([[404, true], [422, true], [401, true], [408, false], [499, false], [429, false], [503, false]])("settles a %s reply at zero only when it is a documented no-generation error (%s)", async (status, free) => {
    reply = { status, body: { error: "x" } };
    await createDemoFetch({ ledger: openDemoLedger(ledgerPath)!, hosts: [stubUrl().slice(7)] })(`${stubUrl()}/chat/completions`, { method: "POST", body: JSON.stringify({ model: DEMO_MODEL, messages: [] }) });
    expect(spent().settledMicro === 0).toBe(free);
  });

  it("sends a POST that refuses redirects and no field the reservation does not price", async () => {
    let sent: RequestInit | undefined;
    const inner: typeof fetch = async (_url, init) => { sent = init; return new Response("{}"); };
    const body = JSON.stringify({ model: DEMO_MODEL, messages: [], n: 4, stream: true, stream_options: { include_usage: true }, max_completion_tokens: 99999, max_tokens: 10 });
    await createDemoFetch({ ledger: openDemoLedger(ledgerPath)!, inner })("https://api.deepseek.com/chat/completions", { method: "GET", redirect: "follow", body });
    expect(sent).toMatchObject({ method: "POST", redirect: "error" });
    expect(JSON.parse(String(sent?.body))).toEqual({ model: DEMO_MODEL, messages: [], max_tokens: 10, thinking: { type: "disabled" } });
  });

  it("reserves nothing for a call that was already aborted", async () => {
    const guarded = createDemoFetch({ ledger: openDemoLedger(ledgerPath)!, inner: async () => new Response("{}") });
    await expect(guarded("https://api.deepseek.com/chat/completions", { method: "POST", body: JSON.stringify({ model: DEMO_MODEL }), signal: AbortSignal.abort() })).rejects.toThrow("demo_aborted");
    expect(spent()).toEqual({ version: 1, settledMicro: 0, pending: {} });
  });
});
