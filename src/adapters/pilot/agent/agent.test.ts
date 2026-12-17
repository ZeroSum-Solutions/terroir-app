// @vitest-environment node
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  applySetCookies, cookiePairs, createAgentAppClient, LOCAL_APP_ORIGIN, MAX_BODY_BYTES,
  type AgentCredentials,
} from "./app-client";
import { parseCliInput, runAgentCli } from "./cli";
import { MAX_CREDENTIALS_BYTES, readAgentCredentials, redactCredentialsPath } from "./credentials-file";
import { toolResult } from "./mcp-server";
import { findReadCommand, READ_COMMANDS, wineLabel } from "./read-commands";
import { runReadCommand } from "./run-command";

const CREDENTIALS: AgentCredentials = {
  kind: "terroir-agent-viewer", origin: LOCAL_APP_ORIGIN, email: "agent@example.test", password: "synthetic-password",
};
const BUSINESS = "f153a000-0000-4000-8000-000000000001";
const VENUE = "f153a000-0000-4000-8000-000000000002";
const LOC_A = "f153a000-0000-4000-8000-000000000011";
const LOC_B = "f153a000-0000-4000-8000-000000000012";
const LOT_1 = "f153a000-0000-4000-8000-000000000021";
const CURSOR = "F153A000-0000-4000-8000-000000000099";
const identity = { producerName: "Foucault", wineName: "Clos Rougeard", vintageKind: "year", vintageYear: 2019, volumeMl: 750 };
const READ_ONLY_WORKSPACES = {
  contexts: [{
    kind: "business", tenantId: BUSINESS, tenantName: "B", venueId: VENUE, venueName: "V",
    capabilities: { receive: false, correct: false, service: false, count: false, collection: false },
  }],
};

type Call = { url: string; init: RequestInit };
const json = (body: unknown, status = 200, headers?: HeadersInit) =>
  new Response(JSON.stringify(body), { status, headers });

function fakeApp(routes: Record<string, (call: Call) => Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: URL | RequestInfo, init: RequestInit = {}) => {
    const url = String(input);
    const call = { url, init };
    calls.push(call);
    const path = new URL(url).pathname;
    if (path === "/api/pilot/session") {
      return new Response("{}", { status: 200, headers: [["Set-Cookie", "sb-session=abc; Path=/; HttpOnly"]] });
    }
    if (routes[path]) return routes[path](call);
    if (path === "/api/pilot/workspaces") return json(READ_ONLY_WORKSPACES);
    return json({ message: "Not found." }, 404);
  }) as typeof fetch;
  return { calls, client: createAgentAppClient(CREDENTIALS, fetchImpl) };
}

const command = (name: string) => {
  const found = findReadCommand(name);
  if (!found) throw new Error(name);
  return found;
};

describe("read command list", () => {
  it("names each command once and only reads", () => {
    expect(READ_COMMANDS.map((entry) => entry.name)).toEqual(["workspaces_list", "stock_list", "catalog_list"]);
    for (const entry of READ_COMMANDS) expect(entry.request(entry.input.parse({}) as never).path).toMatch(/^\/api\/pilot\//);
  });

  it("formats a wine identity as one label", () => {
    expect(wineLabel(identity)).toBe("Foucault · Clos Rougeard · 2019 · 750 ml");
    expect(wineLabel({ ...identity, vintageKind: "non_vintage", vintageYear: null })).toContain("NV");
  });

  it("refuses half a scope, unknown fields and an oversized limit before touching credentials or network", async () => {
    let factoryCalled = false;
    const factory = () => { factoryCalled = true; return fakeApp({}).client; };
    for (const input of [{ businessId: BUSINESS }, { businessId: BUSINESS, venueId: VENUE, extra: 1 }, { limit: 999 }]) {
      const result = await runReadCommand(command("stock_list"), input, factory);
      expect(result).toMatchObject({ kind: "error", status: 400 });
    }
    expect(factoryCalled).toBe(false);
  });

  it("projects mixed bottle states (excluding closed) and split-location lots accurately", async () => {
    const { client } = fakeApp({
      "/api/pilot/stock": () => json({
        context: { businessName: "B", venueName: "V" },
        lots: [
          { lotId: LOT_1, custodyLocationId: LOC_A, locationLabel: "Cellar A", packageCount: 4, materializedCount: 3, identity },
          { lotId: LOT_1, custodyLocationId: LOC_B, locationLabel: "Bar B", packageCount: 2, materializedCount: 3, identity },
        ],
        bottles: [
          { custodyLocationId: LOC_A, locationLabel: "Cellar A", identity, bottle: { bottleId: "b-1", lotId: LOT_1, status: "sealed", remainingMl: 750, capturedCapacityMl: 750 } },
          { custodyLocationId: LOC_A, locationLabel: "Cellar A", identity, bottle: { bottleId: "b-2", lotId: LOT_1, status: "open", remainingMl: 450, capturedCapacityMl: 750 } },
          { custodyLocationId: LOC_A, locationLabel: "Cellar A", identity, bottle: { bottleId: "b-3", lotId: LOT_1, status: "closed", remainingMl: 0, capturedCapacityMl: 750 } },
          { custodyLocationId: LOC_B, locationLabel: "Bar B", identity, bottle: { bottleId: "b-4", lotId: LOT_1, status: "sealed", remainingMl: 750, capturedCapacityMl: 750 } },
        ],
      }),
    });
    const result = await runReadCommand(command("stock_list"), { businessId: BUSINESS, venueId: VENUE }, client);
    expect(result).toEqual({
      kind: "ok",
      data: {
        businessName: "B",
        venueName: "V",
        lotCount: 2,
        bottleCount: 3,
        sealedBottleCount: 2,
        openBottleCount: 1,
        truncated: false,
        lots: [
          { lotId: LOT_1, locationId: LOC_A, wine: "Foucault · Clos Rougeard · 2019 · 750 ml", place: "Cellar A", sealedPackages: 4, sealedTrackedBottles: 1, untrackedSealedPackages: 3 },
          { lotId: LOT_1, locationId: LOC_B, wine: "Foucault · Clos Rougeard · 2019 · 750 ml", place: "Bar B", sealedPackages: 2, sealedTrackedBottles: 1, untrackedSealedPackages: 1 },
        ],
        bottles: [
          { bottleId: "b-1", lotId: LOT_1, locationId: LOC_A, wine: "Foucault · Clos Rougeard · 2019 · 750 ml", place: "Cellar A", status: "sealed", remainingMl: 750, capacityMl: 750 },
          { bottleId: "b-2", lotId: LOT_1, locationId: LOC_A, wine: "Foucault · Clos Rougeard · 2019 · 750 ml", place: "Cellar A", status: "open", remainingMl: 450, capacityMl: 750 },
          { bottleId: "b-4", lotId: LOT_1, locationId: LOC_B, wine: "Foucault · Clos Rougeard · 2019 · 750 ml", place: "Bar B", status: "sealed", remainingMl: 750, capacityMl: 750 },
        ],
      },
    });
  });

  it("supports catalog_list pagination including uppercase UUID cursors and bounds error messages", async () => {
    const { calls, client } = fakeApp({
      "/api/pilot/catalog": () => json({
        scope: { businessName: "B", venueName: "V" },
        catalog: [{ approvalId: "a-1", ...identity, packageKind: "bottle", countryCode: "FR" }],
        page: { nextCursor: CURSOR },
      }),
    });
    const res = await runReadCommand(command("catalog_list"), { businessId: BUSINESS, venueId: VENUE, limit: 10, cursor: CURSOR }, client);
    expect(res).toEqual({
      kind: "ok",
      data: {
        businessName: "B", venueName: "V",
        wines: [{ approvalId: "a-1", wine: "Foucault · Clos Rougeard · 2019 · 750 ml", packageKind: "bottle", country: "FR" }],
        nextCursor: CURSOR,
      },
    });
    const catalogCall = calls.find((c) => new URL(c.url).pathname === "/api/pilot/catalog");
    expect(new URL(catalogCall!.url).searchParams.get("cursor")).toBe(CURSOR.toLowerCase());
    expect(new URL(catalogCall!.url).searchParams.get("limit")).toBe("10");

    const conflict = fakeApp({
      "/api/pilot/stock": () => json({
        context: { businessName: "B", venueName: "V" },
        lots: [{ lotId: LOT_1, custodyLocationId: LOC_A, locationLabel: "Cellar A", packageCount: 0, materializedCount: 1, identity }],
        bottles: [{ custodyLocationId: LOC_A, locationLabel: "Cellar A", identity, bottle: { bottleId: "b-1", lotId: LOT_1, status: "sealed", remainingMl: 750, capturedCapacityMl: 750 } }],
      }),
    });
    expect(await runReadCommand(command("stock_list"), {}, conflict.client)).toMatchObject({ kind: "error", status: 409 });

    const hugeErr = fakeApp({ "/api/pilot/catalog": () => json({ message: "e".repeat(1000) }, 500) });
    const errRes = await runReadCommand(command("catalog_list"), {}, hugeErr.client);
    expect(errRes.kind).toBe("error");
    if (errRes.kind === "error") expect(errRes.message.length).toBeLessThanOrEqual(300);
  });
});

describe("agent app client", () => {
  it("signs in once, verifies read-only authority, and sends only the session cookie on GET", async () => {
    const { calls, client } = fakeApp({ "/api/pilot/workspaces": () => json(READ_ONLY_WORKSPACES) });
    const result = await runReadCommand(command("workspaces_list"), {}, client);
    expect(result.kind).toBe("ok");
    expect(calls.map((call) => [call.init.method, new URL(call.url).pathname])).toEqual([
      ["POST", "/api/pilot/session"], ["GET", "/api/pilot/workspaces"], ["GET", "/api/pilot/workspaces"],
    ]);
    expect((calls[0].init.headers as Record<string, string>).Origin).toBe(LOCAL_APP_ORIGIN);
    expect((calls[1].init.headers as Record<string, string>).Cookie).toBe("sb-session=abc");
    expect(calls.every((call) => call.init.redirect === "manual")).toBe(true);
  });

  it("refuses credentials that hold any write capability", async () => {
    const { client } = fakeApp({
      "/api/pilot/workspaces": () => json({
        contexts: [{
          kind: "business", tenantId: BUSINESS, tenantName: "B", venueId: VENUE, venueName: "V",
          capabilities: { receive: true, correct: false, service: false, count: false, collection: false },
        }],
      }),
    });
    const result = await runReadCommand(command("stock_list"), {}, client);
    expect(result).toMatchObject({ kind: "error", status: 502, message: expect.stringMatching(/write capabilities/i) });
  });

  it("deduplicates concurrent initial sign-ins and applies rotated Set-Cookie headers on GET", async () => {
    let stockCount = 0;
    const { calls, client } = fakeApp({
      "/api/pilot/stock": () => {
        stockCount += 1;
        return json(
          { context: { businessName: "B", venueName: "V" }, lots: [], bottles: [] },
          200,
          stockCount === 1 ? [["Set-Cookie", "sb-session=rotated; Path=/; HttpOnly"]] : undefined,
        );
      },
    });
    const results = await Promise.all([
      runReadCommand(command("stock_list"), {}, client),
      runReadCommand(command("stock_list"), {}, client),
      runReadCommand(command("stock_list"), {}, client),
    ]);
    expect(results.every((r) => r.kind === "ok")).toBe(true);
    expect(calls.filter((c) => new URL(c.url).pathname === "/api/pilot/session")).toHaveLength(1);
    await runReadCommand(command("stock_list"), {}, client);
    const lastStock = calls.filter((c) => new URL(c.url).pathname === "/api/pilot/stock").at(-1);
    expect((lastStock?.init.headers as Record<string, string>).Cookie).toBe("sb-session=rotated");
  });

  it("refuses a path not on the read list and refuses non-local origins", async () => {
    const { client } = fakeApp({});
    await expect(client.get({ path: "/api/pilot/receiving" as never, params: [] })).rejects.toThrow(/not on the agent read list/);
    expect(() => createAgentAppClient({ ...CREDENTIALS, origin: "https://example.test" as never })).toThrow();
  });

  it("ignores clearing Set-Cookie headers from delayed staggered 401 responses", async () => {
    let sessionNum = 0;
    let firstWave = 0;
    const fetchImpl = (async (input: URL | RequestInfo, init: RequestInit = {}) => {
      const path = new URL(String(input)).pathname;
      if (path === "/api/pilot/session") {
        sessionNum += 1;
        return new Response("{}", { status: 200, headers: [["Set-Cookie", `sb-session=token-${sessionNum}; Path=/; HttpOnly`]] });
      }
      if (path === "/api/pilot/workspaces") return json(READ_ONLY_WORKSPACES);
      if (path === "/api/pilot/stock") {
        const cookie = (init.headers as Record<string, string>)?.Cookie ?? "";
        if (cookie === "sb-session=token-1") {
          const delay = (firstWave++) * 5;
          await new Promise((r) => setTimeout(r, delay));
          return json({ message: "Expired." }, 401, [["Set-Cookie", "sb-session=; Max-Age=0; Path=/"]]);
        }
        return json({ context: { businessName: "B", venueName: "V" }, lots: [], bottles: [] });
      }
      return json({ message: "Not found." }, 404);
    }) as typeof fetch;
    const client = createAgentAppClient(CREDENTIALS, fetchImpl);
    const results = await Promise.all(Array.from({ length: 6 }, () => runReadCommand(command("stock_list"), {}, client)));
    expect(results.every((r) => r.kind === "ok")).toBe(true);
    expect(sessionNum).toBe(2);
  });

  it("signs in again once after a 401", async () => {
    let firstStock = true;
    const { calls, client } = fakeApp({
      "/api/pilot/stock": () => {
        if (firstStock) { firstStock = false; return json({ message: "Sign in required." }, 401); }
        return json({ context: { businessName: "B", venueName: "V" }, lots: [], bottles: [] });
      },
    });
    expect((await runReadCommand(command("stock_list"), {}, client)).kind).toBe("ok");
    expect(calls.filter((call) => call.init.method === "POST")).toHaveLength(2);
  });

  it("does not follow redirects and caps body size", async () => {
    const redirect = fakeApp({ "/api/pilot/stock": () => new Response(null, { status: 307, headers: { Location: "https://example.test" } }) });
    expect(await runReadCommand(command("stock_list"), {}, redirect.client)).toMatchObject({ kind: "error", status: 502 });
    const big = fakeApp({ "/api/pilot/stock": () => new Response("x".repeat(MAX_BODY_BYTES + 1)) });
    expect(await runReadCommand(command("stock_list"), {}, big.client)).toMatchObject({ kind: "error", message: "The app response is too large." });
  });

  it("returns venue choices on 409 context_required", async () => {
    const contexts = [{ businessId: BUSINESS, businessName: "B", venueId: VENUE, venueName: "V" }];
    const { client } = fakeApp({ "/api/pilot/stock": () => json({ code: "pilot_context_required", message: "Select.", contexts }, 409) });
    expect(await runReadCommand(command("stock_list"), {}, client)).toEqual({ kind: "context_required", contexts });
  });
});

describe("cookie and credential handling", () => {
  let dir: string | undefined;
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

  it("parses cookie attributes accurately including negative Max-Age and past Expires", () => {
    const jar = cookiePairs([
      "a=1; Path=/",
      "b=max-age=0-inside-value; HttpOnly",
      "c=3; Path=/",
      "d=4; Path=/",
    ]);
    applySetCookies(jar, [
      "a=1; Max-Age = -1",
      "c=3; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
      "d=; Path=/",
    ]);
    expect([...jar]).toEqual([["b", "max-age=0-inside-value"]]);
  });

  it("enforces exact 0600 mode, rejects symlinks and oversized files, and redacts home paths", () => {
    dir = mkdtempSync(join(tmpdir(), "terroir-agent-"));
    const file = join(dir, "agent.json");
    writeFileSync(file, JSON.stringify(CREDENTIALS));
    chmodSync(file, 0o644);
    expect(() => readAgentCredentials(file)).toThrow(/0600/);
    chmodSync(file, 0o000);
    expect(() => readAgentCredentials(file)).toThrow(/0600|could not be opened/);
    chmodSync(file, 0o600);
    expect(readAgentCredentials(file)).toEqual(CREDENTIALS);

    const link = join(dir, "link.json");
    symlinkSync(file, link);
    expect(() => readAgentCredentials(link)).toThrow(/symlink/);

    const huge = join(dir, "huge.json");
    writeFileSync(huge, " ".repeat(MAX_CREDENTIALS_BYTES + 1));
    chmodSync(huge, 0o600);
    expect(() => readAgentCredentials(huge)).toThrow(/too large/);

    writeFileSync(file, JSON.stringify({ ...CREDENTIALS, extra: true }));
    expect(() => readAgentCredentials(file)).toThrow(/wrong shape/);

    expect(redactCredentialsPath(join(homedir(), ".cache", "terroir-rebuild", "agent-viewer.json")))
      .toBe("~/.cache/terroir-rebuild/agent-viewer.json");
  });
});

describe("CLI argument parsing", () => {
  it("rejects non-decimal --limit values and unexpected extra flags", async () => {
    for (const bad of ["0x10", "1e2", "", "0", "-5", "abc"]) {
      expect(() => parseCliInput([`--limit=${bad}`])).toThrow(/positive base-10 integer/);
    }
    expect(parseCliInput(["--limit", "25"])).toEqual({ limit: 25 });

    const out: string[] = [];
    const err: string[] = [];
    const io = { stdout: (c: string) => out.push(c), stderr: (c: string) => err.push(c) };
    expect(await runAgentCli(["commands", "--bogus"], { io })).toBe(2);
    expect(await runAgentCli(["mcp", "--bogus"], { io })).toBe(2);
    expect(err.length).toBe(2);
  });
});

describe("MCP surface", () => {
  it("marks error results as tool errors", () => {
    expect(toolResult({ kind: "error", status: 403, message: "No." }).isError).toBe(true);
    expect(toolResult({ kind: "ok", data: {} }).isError).toBe(false);
  });

  it("speaks only JSON-RPC on stdout, lists three read-only tools with case-insensitive UUID pattern, and exits cleanly", async () => {
    const root = resolve(__dirname, "../../../..");
    const child = spawn(resolve(root, "node_modules/.bin/tsx"), [resolve(root, "scripts/agent/terroir.ts"), "mcp"], {
      cwd: root, env: { ...process.env, TERROIR_AGENT_CREDENTIALS: "/nonexistent/agent.json" }, stdio: ["pipe", "pipe", "pipe"],
    });
    const exited = new Promise<void>((done) => child.once("exit", () => done()));
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "workspaces_list", arguments: {} } });
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !stdout.includes("\"id\":3")) await new Promise((done) => setTimeout(done, 100));
    child.stdin.end();
    child.kill("SIGTERM");
    await exited;
    const messages = stdout.trim().split("\n").map((line) => JSON.parse(line) as { id?: number; result?: Record<string, unknown> });
    expect(messages.every((message) => (message as { jsonrpc?: string }).jsonrpc === "2.0")).toBe(true);
    const tools = (messages.find((message) => message.id === 2)?.result?.tools ?? []) as {
      name: string; annotations?: { readOnlyHint?: boolean }; inputSchema?: { properties?: { businessId?: { pattern?: string } } };
    }[];
    expect(tools.map((tool) => [tool.name, tool.annotations?.readOnlyHint])).toEqual([
      ["workspaces_list", true], ["stock_list", true], ["catalog_list", true],
    ]);
    expect(tools[1].inputSchema?.properties?.businessId?.pattern).toContain("A-F");
    const call = messages.find((message) => message.id === 3)?.result as { isError?: boolean; structuredContent?: { message?: string } };
    expect(call.isError).toBe(true);
    expect(call.structuredContent?.message).toMatch(/No agent credentials/);
  }, 30_000);
});
