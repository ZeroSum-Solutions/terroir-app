// @vitest-environment node
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { cookiePairs, createAgentAppClient, LOCAL_APP_ORIGIN, MAX_BODY_BYTES, type AgentCredentials } from "./app-client";
import { readAgentCredentials } from "./credentials-file";
import { toolResult } from "./mcp-server";
import { findReadCommand, READ_COMMANDS, wineLabel } from "./read-commands";
import { runReadCommand } from "./run-command";

const CREDENTIALS: AgentCredentials = {
  kind: "terroir-agent-viewer", origin: LOCAL_APP_ORIGIN, email: "agent@example.test", password: "synthetic-password",
};
const BUSINESS = "f153a000-0000-4000-8000-000000000001";
const VENUE = "f153a000-0000-4000-8000-000000000002";
const identity = { producerName: "Foucault", wineName: "Clos Rougeard", vintageKind: "year", vintageYear: 2019, volumeMl: 750 };

type Call = { url: string; init: RequestInit };
function fakeApp(routes: Record<string, () => Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: URL | RequestInfo, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const path = new URL(url).pathname;
    if (path === "/api/pilot/session") {
      return new Response("{}", { status: 200, headers: [["Set-Cookie", "sb-session=abc; Path=/; HttpOnly"]] });
    }
    return routes[path]?.() ?? new Response(JSON.stringify({ message: "Not found." }), { status: 404 });
  }) as typeof fetch;
  return { calls, client: createAgentAppClient(CREDENTIALS, fetchImpl) };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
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

  it("refuses half a scope, unknown fields and an oversized limit before any request", async () => {
    const { calls, client } = fakeApp({});
    for (const input of [{ businessId: BUSINESS }, { businessId: BUSINESS, venueId: VENUE, extra: 1 }, { limit: 999 }]) {
      const result = await runReadCommand(command("stock_list"), input, client);
      expect(result.kind).toBe("error");
    }
    expect(calls).toHaveLength(0);
  });
});

describe("agent app client", () => {
  it("signs in with the app origin, then sends only the session cookie on GET", async () => {
    const { calls, client } = fakeApp({ "/api/pilot/workspaces": () => json({ contexts: [] }) });
    const result = await runReadCommand(command("workspaces_list"), {}, client);
    expect(result).toEqual({ kind: "ok", data: { contexts: [] } });
    expect(calls.map((call) => [call.init.method, new URL(call.url).pathname])).toEqual([
      ["POST", "/api/pilot/session"], ["GET", "/api/pilot/workspaces"],
    ]);
    expect((calls[0].init.headers as Record<string, string>).Origin).toBe(LOCAL_APP_ORIGIN);
    expect((calls[1].init.headers as Record<string, string>).Cookie).toBe("sb-session=abc");
    expect(calls.every((call) => call.init.redirect === "manual")).toBe(true);
  });

  it("refuses a path that is not on the read list", async () => {
    const { client } = fakeApp({});
    await expect(client.get({ path: "/api/pilot/receiving" as never, params: [] })).rejects.toThrow(/not on the agent read list/);
  });

  it("refuses a non-local origin in the credentials", () => {
    expect(() => createAgentAppClient({ ...CREDENTIALS, origin: "https://example.test" as never })).toThrow();
  });

  it("signs in again once after a 401", async () => {
    let first = true;
    const { calls, client } = fakeApp({ "/api/pilot/workspaces": () => {
      if (first) { first = false; return json({ message: "Sign in required." }, 401); }
      return json({ contexts: [] });
    } });
    expect((await runReadCommand(command("workspaces_list"), {}, client)).kind).toBe("ok");
    expect(calls.filter((call) => call.init.method === "POST")).toHaveLength(2);
  });

  it("does not follow redirects and caps the body size", async () => {
    const redirect = fakeApp({ "/api/pilot/workspaces": () => new Response(null, { status: 307, headers: { Location: "https://example.test" } }) });
    expect(await runReadCommand(command("workspaces_list"), {}, redirect.client)).toMatchObject({ kind: "error", status: 502 });
    const big = fakeApp({ "/api/pilot/workspaces": () => new Response("x".repeat(MAX_BODY_BYTES + 1)) });
    expect(await runReadCommand(command("workspaces_list"), {}, big.client)).toMatchObject({ kind: "error", message: "The app response is too large." });
  });

  it("returns the venue choices when the app asks for a context", async () => {
    const contexts = [{ businessId: BUSINESS, businessName: "B", venueId: VENUE, venueName: "V" }];
    const { client } = fakeApp({ "/api/pilot/stock": () => json({ code: "pilot_context_required", message: "Select.", contexts }, 409) });
    expect(await runReadCommand(command("stock_list"), {}, client)).toEqual({ kind: "context_required", contexts });
  });

  it("projects stock to labels and bounds the rows", async () => {
    const lot = (index: number) => ({ lotId: `lot-${index}`, locationLabel: "Cellar", packageCount: 6, materializedCount: 2, identity });
    const { client } = fakeApp({ "/api/pilot/stock": () => json({
      context: { businessName: "B", venueName: "V" }, lots: [lot(1), lot(2), lot(3)], bottles: [],
    }) });
    const result = await runReadCommand(command("stock_list"), { businessId: BUSINESS, venueId: VENUE, limit: 2 }, client);
    expect(result).toMatchObject({ kind: "ok", data: { lotCount: 3, truncated: true } });
    if (result.kind !== "ok") throw new Error("expected ok");
    expect(result.data.lots).toEqual([
      { lotId: "lot-1", wine: "Foucault · Clos Rougeard · 2019 · 750 ml", place: "Cellar", packages: 6, trackedBottles: 2 },
      { lotId: "lot-2", wine: "Foucault · Clos Rougeard · 2019 · 750 ml", place: "Cellar", packages: 6, trackedBottles: 2 },
    ]);
  });
});

describe("cookie and credential handling", () => {
  let dir: string | undefined;
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

  it("keeps cookie names and values and drops cleared cookies", () => {
    expect([...cookiePairs(["a=1; Path=/", "b=2; HttpOnly", "a=; Max-Age=0"])]).toEqual([["b", "2"]]);
  });

  it("reads only a private credentials file of the right shape", () => {
    dir = mkdtempSync(join(tmpdir(), "terroir-agent-"));
    const file = join(dir, "agent.json");
    writeFileSync(file, JSON.stringify(CREDENTIALS));
    chmodSync(file, 0o644);
    expect(() => readAgentCredentials(file)).toThrow(/0600/);
    chmodSync(file, 0o600);
    expect(readAgentCredentials(file)).toEqual(CREDENTIALS);
    writeFileSync(file, JSON.stringify({ ...CREDENTIALS, extra: true }));
    expect(() => readAgentCredentials(file)).toThrow(/wrong shape/);
  });
});

describe("MCP surface", () => {
  it("marks error results as tool errors", () => {
    expect(toolResult({ kind: "error", status: 403, message: "No." }).isError).toBe(true);
    expect(toolResult({ kind: "ok", data: {} }).isError).toBe(false);
  });

  it("speaks only JSON-RPC on stdout and lists three read-only tools", async () => {
    const root = resolve(__dirname, "../../../..");
    const child = spawn(resolve(root, "node_modules/.bin/tsx"), [resolve(root, "scripts/agent/terroir.ts"), "mcp"], {
      cwd: root, env: { ...process.env, TERROIR_AGENT_CREDENTIALS: "/nonexistent/agent.json" }, stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "workspaces_list", arguments: {} } });
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !stdout.includes("\"id\":3")) await new Promise((done) => setTimeout(done, 100));
    child.kill("SIGTERM");
    const messages = stdout.trim().split("\n").map((line) => JSON.parse(line) as { id?: number; result?: Record<string, unknown> });
    expect(messages.every((message) => (message as { jsonrpc?: string }).jsonrpc === "2.0")).toBe(true);
    const tools = (messages.find((message) => message.id === 2)?.result?.tools ?? []) as { name: string; annotations?: { readOnlyHint?: boolean } }[];
    expect(tools.map((tool) => [tool.name, tool.annotations?.readOnlyHint])).toEqual([
      ["workspaces_list", true], ["stock_list", true], ["catalog_list", true],
    ]);
    const call = messages.find((message) => message.id === 3)?.result as { isError?: boolean; structuredContent?: { message?: string } };
    expect(call.isError).toBe(true);
    expect(call.structuredContent?.message).toMatch(/No agent credentials/);
  }, 30_000);
});
