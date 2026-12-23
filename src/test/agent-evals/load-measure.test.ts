// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import type { TurnResult } from "@/domains/agents/conversation";
import { bottle, catalogEntry, lot } from "@/domains/agents/tools/fixtures.test-helper";

import { shortAnswer } from "./load-answers";
import { SAMPLED_BETWEEN, drive, type Driven, type Reads } from "./load-drive";
import { PROBES, fingerprint, foreignPaths, probeOtherTenant } from "./load-isolation";
import { MARKERS, SIZES, loadId, receiptCount, wineLines } from "./load-plan";
import { READ_FUNCTIONS, answered, isLocalRead, questions, readOnlyClient, readOnlyFetch, screenReceiptRead } from "./load-reads";
import { OPERATIONS, parseThresholds, percentile, problemsOf, reportLines, summarise, thresholdsFrom, type LoadReport, type OperationStats } from "./load-stats";
import type { LaneTurnCase } from "./turn-case";
import { BUSINESS, RESERVE, VENUE, WORLD } from "./turn-fixtures";
import { GUIDED_LANE } from "./turn-lanes";
import { runTurnCase } from "./turn-runner";

const API = "http://127.0.0.1:58321";
const FOREIGN = loadId("fixture", "large", "receipt", 1), OWN = loadId("fixture", "small", "receipt", 1);
const other = fingerprint([FOREIGN.toUpperCase()], MARKERS.large);
const stats = (p50: number, p95: number, patch: Partial<OperationStats["stock"]> = {}): OperationStats =>
  Object.fromEntries(OPERATIONS.map((operation) => [operation, { samples: 30, p50, p95, errors: 0, reasons: [], ...patch }])) as OperationStats;
const report = (patch: Partial<LoadReport> = {}): LoadReport => ({
  version: 1, size: "full", workers: 4, rounds: 30, seeded: { large: {}, small: {} }, receiptRead: "readReceiptPage", small: { alone: stats(10, 20), underLoad: stats(20, 40) },
  large: stats(100, 200), eventLoopDelayMs: { p50: 10, p95: 12 }, crossTenant: { answersChecked: 240, largeUnderLoad: { taken: 900, checked: 24 }, probes: 16, found: [], unchecked: [] }, ...patch,
});

describe("the statistics", () => {
  it("take the nearest measured time", () => {
    const values = Array.from({ length: 20 }, (_, n) => 20 - n);
    expect([percentile(values, 50), percentile(values, 95), percentile(values, 100), percentile([7], 95), percentile([], 50)]).toEqual([10, 19, 20, 7, null]);
  });

  it("count a failed read as an error and never as a time", () => {
    const { stock, sales } = summarise([
      { operation: "stock", ms: 10.04, error: null }, { operation: "stock", ms: 1, error: "too many rows" }, { operation: "stock", ms: 1, error: "too many rows" },
    ]);
    expect(stock).toEqual({ samples: 3, p50: 10, p95: 10, errors: 2, reasons: ["too many rows"] });
    expect(sales).toMatchObject({ samples: 0, p50: null });
  });
});

describe("the thresholds", () => {
  it("come from a first full run and hold a later one to them", () => {
    const limits = parseThresholds(JSON.stringify(thresholdsFrom(report(), new Date("2026-06-01T12:00:00Z"))));
    expect(limits).toMatchObject({ margin: 1.5, slackMs: 50, small: { stock: { p50: 20, p95: 40 } } });
    expect(problemsOf(report({ small: { alone: stats(1, 1), underLoad: stats(80, 110) } }), limits)).toEqual([]);
    expect(problemsOf(report({ small: { alone: stats(1, 1), underLoad: stats(80, 111) } }), limits)).toHaveLength(4);
    expect(problemsOf(report({ small: { alone: stats(1, 1), underLoad: stats(80, 111) } }), limits)[0]).toBe("small business under load: stock p95 111 ms is over the limit of 110 ms");
    expect(problemsOf(report({ workers: 8 }), limits)[0]).toContain("cannot be compared");
  });

  it("are never taken from a trial, a failed run or a file of another kind", () => {
    expect(() => thresholdsFrom(report({ size: "trial" }), new Date())).toThrow("only a full-size run");
    expect(() => thresholdsFrom(report({ large: stats(1, 1, { errors: 1, reasons: ["x"] }) }), new Date())).toThrow("large business: stock failed 1 of 30 times (x)");
    for (const text of ["{", "{}"]) expect(() => parseThresholds(text)).toThrow("the recorded thresholds are not");
  });

  it("are not needed to fail a run with an error, an unread screen or a row of the other business", () => {
    expect(problemsOf(report(), null)).toEqual([]);
    expect(problemsOf(report({ crossTenant: { answersChecked: 1, largeUnderLoad: { taken: 0, checked: 0 }, probes: 1, found: ["small business stock, answer.lots[0]"], unchecked: [] } }), null)).toEqual(["a row of the other business was returned: small business stock, answer.lots[0]"]);
    expect(problemsOf(report({ crossTenant: { answersChecked: 0, largeUnderLoad: { taken: 0, checked: 0 }, probes: 16, found: [], unchecked: [] } }), null)).toEqual(["no answer was checked for rows of the other business"]);
    expect(problemsOf(report({ crossTenant: { answersChecked: 9, largeUnderLoad: { taken: 0, checked: 0 }, probes: 16, found: [], unchecked: ["large business stock (timed out)"] } }), null)).toEqual(["not checked for rows of the other business: large business stock (timed out)"]);
    expect(problemsOf(report({ large: stats(1, 1, { samples: 0 }) }), null)[0]).toBe("large business: stock was never read");
    expect(reportLines(report())).toHaveLength(15);
    expect(reportLines(report()).at(-1)).toBe("large answers under load: 24 of 900 checked for rows of the other business, 876 not checked");
  });
});

describe("the check for the other business", () => {
  it("finds an id or a name of it anywhere, in keys and inside longer text", () => {
    expect(foreignPaths({ lots: [{ id: OWN }, { id: FOREIGN }] }, other)).toEqual(["answer.lots[1].id"]);
    expect(foreignPaths({ evidence: [`receipt:${FOREIGN}:line`], by: { [FOREIGN]: 1 } }, other)).toEqual(["answer.evidence[0]", "answer.by.{key}"]);
    expect(foreignPaths({ text: "Two bottles of bramblecourt amberfold" }, other)).toEqual(["answer.text"]);
    expect(foreignPaths(new Map([[FOREIGN, 1]]), other)).toEqual(["answer[0][0]"]);
    expect(foreignPaths({ id: OWN, name: MARKERS.small, count: 3, gone: null }, other)).toEqual([]);
  });

  const table = (rows: (tenantId: string) => unknown[], error: unknown = null) => ({
    from: () => ({ select: () => ({ eq: (_column: string, tenantId: string) => ({ limit: async () => ({ data: rows(tenantId), error }) }) }) }),
  }) as unknown as SupabaseClient;

  it("asks every table directly, and reports each that shows the other's rows", async () => {
    expect(await probeOtherTenant(table((tenantId) => (tenantId === "own" ? [{}] : [])), "own", "other")).toEqual({ probes: PROBES.length, found: [] });
    expect((await probeOtherTenant(table(() => [{}]), "own", "other")).found).toHaveLength(PROBES.length);
  });

  it("does not take an unreadable table for a closed one", async () => {
    await expect(probeOtherTenant(table(() => []), "own", "other")).rejects.toThrow("proves nothing");
    await expect(probeOtherTenant(table(() => [{}], { code: "42501" }), "own", "other")).rejects.toThrow("could not run");
  });
});

describe("the driver", () => {
  const reads = (answer: (operation: string) => unknown): Reads => Object.fromEntries(OPERATIONS.map((operation) => [operation, vi.fn(async () => answer(operation))])) as unknown as Reads;

  const complete: Pick<Driven, "questions" | "short"> = { questions: 3, short: () => null };
  const ownPrint = fingerprint([OWN], MARKERS.small);

  it("times the small business alone and while the large one is read", async () => {
    const small = reads(() => ({ id: OWN })), large = reads(() => ({ id: FOREIGN }));
    let active = 0, overlap = 0;
    large.stock = vi.fn(async () => { active += 1; await new Promise((resolve) => { setTimeout(resolve, 2); }); active -= 1; return {}; });
    small.stock = vi.fn(async () => { await new Promise((resolve) => { setTimeout(resolve, 1); }); overlap = Math.max(overlap, active); return {}; });
    const result = await drive({ small: { ...complete, reads: small, other }, large: { ...complete, reads: large, other: ownPrint }, workers: 3, rounds: 5 });
    for (const operation of OPERATIONS) {
      expect(result.small.alone[operation]).toMatchObject({ samples: 5, errors: 0 });
      expect(result.small.underLoad[operation]).toMatchObject({ samples: 5, errors: 0 });
      expect(result.large[operation].samples).toBeGreaterThanOrEqual(3);
    }
    expect(overlap).toBeGreaterThan(0);
    // Every small answer; then of the large ones a sample of each read and question under load, and one more of each.
    const { taken, checked } = result.largeUnderLoad;
    expect(result).toMatchObject({ answersChecked: 5 * 4 * 2 + checked + 6, found: [], unchecked: [] });
    expect(taken).toBe(OPERATIONS.reduce((sum, operation) => sum + result.large[operation].samples, 0));
    expect(checked).toBeLessThanOrEqual(6 * (SAMPLED_BETWEEN + 2));
    expect(new Set(vi.mocked(large.assistant).mock.calls.map(([n]) => n))).toEqual(new Set([0, 1, 2]));
  });

  it("goes on through a failing read, and names a foreign row in either business", async () => {
    const small = reads((operation) => (operation === "sales" ? { id: FOREIGN } : {}));
    const large = reads((operation) => (operation === "receipts" ? { id: OWN } : {}));
    large.stock = async () => { throw new Error("receiving_read_truncated"); };
    const result = await drive({ small: { ...complete, questions: 1, reads: small, other }, large: { ...complete, questions: 1, reads: large, other: ownPrint }, workers: 1, rounds: 1 });
    expect(result.large.stock).toMatchObject({ p50: null, reasons: ["receiving_read_truncated"] });
    expect(result.found).toEqual(["small business sales, answer.id", "small business sales, answer.id", "large business receipts, answer.id", "large business receipts, answer.id"]);
    // A read that never gave an answer was never checked, and that is said.
    expect(result.unchecked).toEqual(["large business stock (receiving_read_truncated)"]);
  });

  it("finds a row that leaks only under load, and one in a single question's answer", async () => {
    let calls = 0;
    const small = reads(() => ({})), large = reads(() => ({}));
    const underLoad = { ...large, sales: async () => { calls += 1; return calls === 1 ? { id: OWN } : {}; }, assistant: async (n: number) => (n === 2 ? { text: MARKERS.small } : {}) };
    // The small rounds end at once, so the one worker reads each operation once, and then once more after the timing.
    const result = await drive({ small: { ...complete, questions: 1, reads: small, other }, large: { ...complete, reads: underLoad, other: ownPrint }, workers: 1, rounds: 1 });
    expect(result.found).toContain("large business sales, answer.id");
    expect(result.found).toContain("large business assistant question 3, answer.text");
  });

  /** One worker reads the large business while the small one's second stock read waits for 40 of its stock reads. */
  const longRun = async (leaksAt: (call: number) => boolean, random = () => 0) => {
    let calls = 0;
    const large = reads(() => ({})), small = reads(() => ({}));
    large.stock = async () => { calls += 1; return leaksAt(calls) ? { id: OWN } : {}; };
    small.stock = async () => { const from = calls; if (vi.mocked(small.sales).mock.calls.length > 0) while (calls < from + 40) await new Promise((resolve) => { setImmediate(resolve); }); return {}; };
    const result = await drive({ small: { ...complete, questions: 1, reads: small, other }, large: { ...complete, questions: 1, reads: large, other: ownPrint }, workers: 1, rounds: 1, random });
    expect(result.large.stock.samples).toBeGreaterThanOrEqual(40);
    return result;
  };

  it("finds a row that only the first of many large answers holds", async () => {
    expect((await longRun((call) => call === 1)).found).toEqual(["large business stock, answer.id"]);
  });

  it("checks a few of the answers between, and says how many it did not", async () => {
    // A random of 0 puts each later answer in the first place of the pick; one near 1 keeps the first picks: calls 2 to 4.
    expect((await longRun((call) => call === 3, () => 0.999)).found).toEqual(["large business stock, answer.id"]);
    const { found, unchecked, largeUnderLoad } = await longRun((call) => call === 20, () => 0.999);
    expect({ found, unchecked }).toEqual({ found: [], unchecked: [] });
    expect(largeUnderLoad.checked).toBe(4 * (SAMPLED_BETWEEN + 2));
    expect(largeUnderLoad.taken - largeUnderLoad.checked).toBeGreaterThanOrEqual(35);
  });

  it("counts an answer without the seeded records as a failure, not as a fast time", async () => {
    const short: Driven["short"] = (operation, _n, answer) => (operation === "stock" && (answer as { lots: unknown[] }).lots.length === 0 ? "0 lots, expected at least 6200" : null);
    const large = reads(() => ({ lots: [] })), small = reads(() => ({ lots: [1] }));
    const result = await drive({ small: { questions: 1, short, reads: small, other }, large: { questions: 1, short, reads: large, other: ownPrint }, workers: 1, rounds: 1 });
    expect(result.small.alone.stock).toMatchObject({ samples: 1, errors: 0 });
    expect(result.large.stock).toMatchObject({ p50: null, reasons: ["incomplete answer: 0 lots, expected at least 6200"] });
    expect(result.unchecked).toEqual(["large business stock (incomplete answer: 0 lots, expected at least 6200)"]);
  });

  it("names a question of the small business that was never asked", async () => {
    const result = await drive({ small: { ...complete, reads: reads(() => ({})), other }, large: { ...complete, reads: reads(() => ({})), other: ownPrint }, workers: 1, rounds: 2 });
    expect(result.unchecked).toEqual(["small business assistant question 3"]);
  });
});

describe("the measured clients", () => {
  it("only read, and only from the local API", () => {
    expect(isLocalRead(API, `${API}/rest/v1/receipts?select=id`, "GET")).toBe(true);
    expect(isLocalRead(API, `${API}/rest/v1/rpc/pilot_stock_summary`, "POST")).toBe(true);
    for (const [url, method] of [
      [`${API}/rest/v1/receipts`, "POST"], [`${API}/rest/v1/receipts?id=eq.1`, "DELETE"], [`${API}/rest/v1/rpc/pilot_commit_receipt`, "POST"],
      [`${API}/rest/v1/rpc/pilot_stock_summary/../pilot_commit_receipt`, "POST"], [`${API}/auth/v1/token`, "POST"],
      ["http://127.0.0.1:54321/rest/v1/receipts", "GET"], ["https://example.test/", "GET"],
    ]) expect(isLocalRead(API, url, method), `${method} ${url}`).toBe(false);
  });

  it("may call every database function the measured adapters call", () => {
    const root = join(process.cwd(), "src/adapters");
    const inFolder = (folder: string) => readdirSync(join(root, folder)).filter((file) => file.endsWith(".ts") && !/\.test(-helper)?\.ts$/.test(file)).map((file) => `${folder}/${file}`);
    const files = [...inFolder("agents/tools"), ...inFolder("pilot/stock-query"), ...inFolder("pilot").filter((file) => /\/(physical-stock|pos-read|pos-window|receiving-history)/.test(file))];
    const called = files.flatMap((file) => [...readFileSync(join(root, file), "utf8").matchAll(/\.rpc\(\s*("?)([\w.]+)/g)].map((match) => match[2]));
    expect(called).toContain("pilot_stock_summary");
    expect(called.filter((name) => !READ_FUNCTIONS.has(name))).toEqual([]);
  });

  it("send a read on and stop a write before it is sent", async () => {
    const sent = vi.fn<typeof fetch>(async () => new Response("[]"));
    const guarded = readOnlyFetch(API, sent);
    await guarded(`${API}/rest/v1/receipts`);
    await expect(guarded(`${API}/rest/v1/receipts`, { method: "PATCH" })).rejects.toThrow("the load only reads, from the local API; refused PATCH /rest/v1/receipts");
    await expect(guarded(new Request(`${API}/rest/v1/receipts`, { method: "DELETE" }))).rejects.toThrow("refused DELETE");
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it.each(["http://127.0.0.1.attacker.example:58321", "http://127.0.0.1:54321", "https://project.supabase.co"])("refuse %s", async (url) => {
    const sent = vi.fn<typeof fetch>();
    await expect(readOnlyClient(url, "key", { access_token: "a", refresh_token: "r" }, sent)).rejects.toThrow(/REFUSING/);
    expect(sent).not.toHaveBeenCalled();
  });

  it("use the paged receipt read where the screen has one", async () => {
    const readReceiptPage = vi.fn(async () => "page"), at = { businessId: "b", venueId: "v" }, client = {} as SupabaseClient;
    const paged = screenReceiptRead({ readReceiptPage });
    expect([paged.name, await paged.read(client, at)]).toEqual(["readReceiptPage", "page"]);
    expect(readReceiptPage).toHaveBeenCalledWith(client, at, { filter: { search: "", from: null, before: null, receiptId: null }, after: null });
    expect(screenReceiptRead({}).name).toBe("readReceiptHistory");
  });
});

describe("the assistant turns", () => {
  const good = { kind: "answer", text: "Two.", grounded: true, refusals: [], evidence: [], evidenceTrimmed: false, reads: [], readState: "rows" } as unknown as TurnResult;

  it("count only a clean answer from records", () => {
    expect(answered(good)).toBe(good);
    for (const bad of [{ kind: "failed", reason: "timeout" }, { kind: "refused", reason: "injection" }, { ...good, readState: "empty" }, { ...good, lookupFaults: 1 },
      { ...good, refusals: [{ code: "permission_denied" }] }, { kind: "proposal" }]) expect(() => answered(bad as unknown as TurnResult)).toThrow(/^assistant /);
  });

  it.each(["large", "small"] as const)("ask the %s business questions the guided assistant answers from records", async (tenant) => {
    const [{ producer, wine }] = wineLines(tenant, 1);
    // The business's whole wine list: every producer starts with the same word, and ten share the hill of the wine asked for.
    const list = wineLines(tenant, SIZES.full[tenant].wines).slice(1).map((line, n) => catalogEntry(3000 + n, { businessId: BUSINESS, venueId: VENUE, producerName: line.producer, wineName: line.wine, vintageYear: line.vintageYear }));
    const named = JSON.parse(JSON.stringify(WORLD).replaceAll(RESERVE.producerName, producer).replaceAll(RESERVE.wineName, wine)) as typeof WORLD;
    const others = list.map((entry, n) => lot(3000 + n, 1, 2, entry, { businessId: BUSINESS, venueId: VENUE }));
    const world = { ...named, catalog: [...named.catalog!, ...list], stock: { ...named.stock, lots: [...named.stock!.lots!, ...others] } };
    const asked = questions(tenant);
    for (const says of asked) {
      const { result, toolCalls } = await runTurnCase({ id: "load", says, world, expect: {} } as unknown as LaneTurnCase, GUIDED_LANE);
      expect(toolCalls.length, says).toBeGreaterThan(0);
      expect(answered(result), says).toMatchObject({ kind: "answer", readState: "rows" });
      if (says === asked[0]) {
        // The reply names the one wine asked for; its evidence lists every row the stock read returned.
        const text = result.kind === "answer" ? result.text : "";
        expect(text).toContain(`${producer} · ${wine}`);
        expect(text.split("\n").filter((line) => line.startsWith("- ") && !line.includes(`${producer} · ${wine}`))).toEqual([]);
      }
    }
  });
  it.each(["large", "small"] as const)("give the %s business a whole answer with every delivery and open bottle of the full size", async (tenant) => {
    const size = SIZES.full[tenant], at = { businessId: BUSINESS, venueId: VENUE };
    const catalog = wineLines(tenant, size.wines).map((line, n) => catalogEntry(3000 + n, { ...at, producerName: line.producer, wineName: line.wine, vintageYear: line.vintageYear }));
    // An empty lot keeps its row, as in the database.
    const lots = Array.from({ length: receiptCount(size) }, (_, n) => lot(3000 + n, 1, n < size.tracked.receipts ? 0 : size.sealed.packages, catalog[n % catalog.length], at));
    const bottles = Array.from({ length: size.open }, (_, n) => bottle(3000 + n, 3000 + n, 1, "open", 600, catalog[n % catalog.length], at));
    const world = { ...WORLD, catalog, stock: { ...WORLD.stock, lots, bottles } } as typeof WORLD;
    for (const [n, says] of questions(tenant, false).entries()) {
      const { result } = await runTurnCase({ id: "load", says, world, expect: {} } as unknown as LaneTurnCase, GUIDED_LANE);
      expect(shortAnswer(tenant, size)("assistant", n, answered(result)), says).toBeNull();
    }
  });
});
