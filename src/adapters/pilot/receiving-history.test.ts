import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { ALL_RECEIPTS, decodeHistoryCursor, HISTORY_PAGE_RECEIPTS, HISTORY_WINES_MAX, type HistoryFilter } from "@/domains/pilot/receiving/history-page";
import { fakePostgrest, historyLine, longHistory, packageId, receiptId, VENUE } from "./postgrest-fake.test-helper";
import { readReceiptHistory, readReceiptPage, receiptLinePages } from "./receiving-history";

const VIEW = "pilot_receipt_history";
const over = (rows: Record<string, unknown>[], options = {}) => fakePostgrest({ [VIEW]: rows }, options);
const ids = (rows: { receiptId: string }[]) => [...new Set(rows.map((row) => row.receiptId))];
const find = (search: string): HistoryFilter => ({ ...ALL_RECEIPTS, search });

async function walk(client: Parameters<typeof readReceiptPage>[0], filter = ALL_RECEIPTS) {
  const pages = []; let after = null;
  do {
    const page = await readReceiptPage(client, VENUE, { filter, after });
    pages.push(page); after = page.nextCursor && decodeHistoryCursor(VENUE, page.nextCursor);
  } while (after);
  return pages;
}

describe("one page of receipts", () => {
  it("walks 6,000 lines to the oldest with no gap, no repeat and no split receipt", async () => {
    const pages = await walk(over(longHistory(6000)).client);
    expect(pages).toHaveLength(40);
    expect(pages.every((page) => ids(page.rows).length === HISTORY_PAGE_RECEIPTS && page.rows.length === HISTORY_PAGE_RECEIPTS * 3)).toBe(true);
    const seen = pages.flatMap((page) => ids(page.rows));
    expect(seen).toEqual(Array.from({ length: 2000 }, (_, index) => receiptId(2000 - index)));
  });

  it("keeps its place among receipts saved in the same moment, and among times that differ by microseconds", async () => {
    const rows = Array.from({ length: 120 }, (_, n) => historyLine(n + 1, 1));
    expect((await walk(over(rows).client)).flatMap((page) => ids(page.rows))).toEqual(Array.from({ length: 120 }, (_, n) => receiptId(120 - n)));
    const close = Array.from({ length: 60 }, (_, n) => historyLine(60 - n, 1, { received_at: `2026-10-11T00:00:00.0001${String(n + 1).padStart(2, "0")}+00:00` }));
    expect((await walk(over(close).client)).flatMap((page) => ids(page.rows))).toEqual(Array.from({ length: 60 }, (_, n) => receiptId(n + 1)));
  });

  it("does not take a shortened answer for the end", async () => {
    const pages = await walk(over(longHistory(600), { rowCap: 7 }).client);
    expect(pages.flatMap((page) => page.rows)).toHaveLength(600);
    expect(ids(pages.flatMap((page) => page.rows))).toHaveLength(200);
  });

  it("does not shift older pages when a receipt arrives between two reads", async () => {
    const rows = longHistory(600), { client } = over(rows);
    const first = await readReceiptPage(client, VENUE, { filter: ALL_RECEIPTS, after: null });
    rows.push(historyLine(900, 1, { received_at: "2026-12-21T09:00:00+00:00" }));
    const second = await readReceiptPage(client, VENUE, { filter: ALL_RECEIPTS, after: decodeHistoryCursor(VENUE, first.nextCursor!) });
    expect(ids(first.rows).at(-1)).toBe(receiptId(151)); expect(ids(second.rows)[0]).toBe(receiptId(150));
  });

  it("finds a receipt by accent-blind words across producer, wine, vintage and invoice, and returns it whole", async () => {
    const snapshot = (producer_name: string, wine_name: string) => ({ identity_snapshot: { producer_name, wine_name, vintage_kind: "year", vintage_year: 2019 } });
    const { client } = over([historyLine(1, 1, { source_ref: "A,1.(x)", ...snapshot("Château Émile", "Cuvée d’Été") }), historyLine(1, 2, { source_ref: "A,1.(x)" }),
      historyLine(2, 3, { source_ref: "B%2\"\\", ...snapshot("Plain", "Wine") })]);
    const hits = async (search: string) => ids((await readReceiptPage(client, VENUE, { filter: find(search), after: null })).rows);
    for (const words of ["chateau emile", "CUVEE d'ete", "Émile 2019", "a,1.(x)", "ete A,1"]) expect(await hits(words)).toEqual([receiptId(1)]);
    for (const words of ["b%2", '2"\\', "plain 2019"]) expect(await hits(words)).toEqual([receiptId(2)]);
    for (const words of [".*", "a.1", "emile plain", "2018"]) expect(await hits(words)).toEqual([]);
    expect((await readReceiptPage(client, VENUE, { filter: find("emile"), after: null })).rows.map((row) => row.packageId)).toEqual([packageId(1), packageId(2)]);
  });

  it("finds names with accents from every alphabet a label uses", async () => {
    const names = ["Kovačić", "Dűlő", "Żywiec", "Γεροβασιλείου", "Йод"];
    const { client } = over(names.map((wine_name, n) => historyLine(n + 1, 1, { identity_snapshot: { producer_name: "P", wine_name, vintage_kind: "unknown", vintage_year: null } })));
    for (const [n, name] of names.entries()) expect(ids((await readReceiptPage(client, VENUE, { filter: find(name), after: null })).rows), name).toEqual([receiptId(n + 1)]);
  });

  it("keeps the longest allowed searches inside one address, through the real client", async () => {
    const asked: string[] = [];
    const client = createClient("http://localhost:1", "synthetic-key", { global: { fetch: async (address) => { asked.push(String(address)); return Response.json([]); } } });
    const after = { receivedAt: "2026-12-20T09:00:00.123456+00:00", receiptId: receiptId(1) };
    for (const search of ["o".repeat(60), "ő".repeat(60), "ώ".repeat(60), "Domaine Exemple Inventé Synthèse-Fictive Les Imaginaires", "\\\\".repeat(15), "ж".repeat(60)]) {
      await readReceiptPage(client, VENUE, { filter: { ...find(search), from: after.receivedAt, before: after.receivedAt, packageIds: Array.from({ length: HISTORY_WINES_MAX }, (_, n) => packageId(n)) }, after });
    }
    expect(asked).toHaveLength(6); for (const address of asked) expect(address.length).toBeLessThan(6_500);
    await expect(readReceiptPage(client, VENUE, { filter: find("a b c d e f g hhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhh"), after: null })).rejects.toThrow("receipt_history_search_too_long");
  });

  const named = (receipt: number, wine: number, producer_name: string, wine_name: string, patch = {}) =>
    historyLine(receipt, wine, { identity_snapshot: { producer_name, wine_name, vintage_kind: "year", vintage_year: 2022 }, ...patch });
  const LONG = "Mas Cabernet Sauvignon Grande Reserve Speciale 2022", REST = "Cabernet Sauvignon Grande Réserve Spéciale";

  it("finds the same receipts by a search too long to spell out, and nothing that only looks alike", async () => {
    const { client } = over([named(1, 1, "Mas", REST), named(2, 1, "Més", REST), named(3, 1, "Màs", REST, { source_ref: "X" }),
      // Each word has to be on one wine: here they are spread over two.
      named(4, 1, "Mas", "Cabernet"), named(4, 2, "Plain", "Sauvignon Grande Réserve Spéciale"),
      historyLine(5, 1, { identity_snapshot: { producer_name: "Mas", wine_name: REST, vintage_kind: "year", vintage_year: 2021 } }), named(6, 1, "Nguyễn", "Chardonnay"), named(7, 1, "Ngảyen", "Chardonnay")]);
    const hits = async (search: string) => ids((await readReceiptPage(client, VENUE, { filter: find(search), after: null })).rows);
    expect(await hits(LONG)).toEqual([receiptId(3), receiptId(1)]); expect(await hits("Mas")).toEqual([5, 4, 3, 1].map(receiptId));
    expect(await hits("Nguyen Chardonnay")).toEqual([receiptId(6)]);
  });

  it("pages through a long search with no gap or repeat, also where an answer ends inside a receipt", async () => {
    // Every receipt has three wines that look alike, and only the last one matches, on two receipts of three.
    const rows = Array.from({ length: 180 }, (_, n) => [named(n + 1, 1, "Més", REST), named(n + 1, 2, "Mós", REST), named(n + 1, 3, n % 3 ? "Mas" : "Mís", REST)]).flat();
    const expected = Array.from({ length: 180 }, (_, n) => 180 - n).filter((n) => (n - 1) % 3).map(receiptId);
    for (const rowCap of [undefined, 50]) {
      const pages = await walk(over(rows, { rowCap }).client, find(LONG));
      expect(pages.map((page) => ids(page.rows).length)).toEqual([50, 50, 20]); expect(pages.flatMap((page) => ids(page.rows))).toEqual(expected);
      expect(pages.every((page) => page.rows.length === ids(page.rows).length * 3)).toBe(true);
    }
  });

  it("asks for a shorter search rather than reading alike names without end, or calling them no match", async () => {
    const { client, calls } = over(Array.from({ length: 30 }, (_, n) => named(n + 1, 1, "Més", REST)), { rowCap: 1 });
    await expect(readReceiptPage(client, VENUE, { filter: find(LONG), after: null })).rejects.toThrow("receipt_history_search_too_long"); expect(calls).toHaveLength(20);
  });

  it("finds one old receipt by its id or its days", async () => {
    const { client } = over(longHistory(6000));
    const one = await readReceiptPage(client, VENUE, { filter: { ...ALL_RECEIPTS, receiptId: receiptId(1) }, after: null });
    expect(one.rows).toHaveLength(3); expect(one.nextCursor).toBeNull();
    const days = await readReceiptPage(client, VENUE, { filter: { ...ALL_RECEIPTS, from: "2026-12-10T00:00:00Z", before: "2026-12-12T00:00:00Z" }, after: null });
    expect(new Set(days.rows.map((row) => row.receivedAt.slice(0, 10)))).toEqual(new Set(["2026-12-10", "2026-12-11"]));
    expect(ids(days.rows)).toHaveLength(10);
  });

  it("lets the database pick the receipts of some wines, and pages through them to the oldest", async () => {
    // Wine 7 is on 120 of 1,120 receipts, always beside wine 8, and the oldest of all has wine 9.
    const rows = [historyLine(1, 9, { received_at: "2020-01-01T00:00:00+00:00" }), ...Array.from({ length: 1120 }, (_, n) => n % 28 < 3 ? [historyLine(n + 2, 7), historyLine(n + 2, 8)] : [historyLine(n + 2, 1)]).flat()];
    for (const rowCap of [undefined, 7]) {
      const { client, calls } = over(rows, { rowCap }), pages = await walk(client, { ...ALL_RECEIPTS, packageIds: [packageId(7), packageId(9)] });
      expect(pages.map((page) => ids(page.rows).length)).toEqual([50, 50, 21]); const seen = pages.flatMap((page) => ids(page.rows)); expect(new Set(seen).size).toBe(121); expect(seen.at(-1)).toBe(receiptId(1));
      // The other wine of a receipt stays with it: a cost is only shown on a receipt known to hold one wine.
      expect(pages[0].rows.slice(0, 2).map((row) => row.packageId)).toEqual([packageId(7), packageId(8)]);
      const heads = calls.filter((call) => !call.filters.some((filter) => /receipt_id\.in/.test(filter)));
      expect(heads.length).toBeGreaterThan(2); for (const { filters } of heads) expect(filters).toEqual(expect.arrayContaining([`owner_tenant_id.eq.${VENUE.businessId}`, `venue_id.eq.${VENUE.venueId}`, `package_id.in.${packageId(7)},${packageId(9)}`]));
    }
    expect((await walk(over(rows).client, { ...ALL_RECEIPTS, packageIds: [packageId(5)] }))[0]).toEqual({ rows: [], replacements: [], nextCursor: null });
  });

  it("names the receipt that replaced one on the page, even when that receipt is on another page", async () => {
    const rows = [...longHistory(600), historyLine(700, 1, { received_at: "2026-12-21T00:00:00+00:00", corrects_receipt_id: receiptId(1) })];
    const page = await readReceiptPage(over(rows).client, VENUE, { filter: { ...ALL_RECEIPTS, receiptId: receiptId(1) }, after: null });
    expect(page.replacements).toEqual([{ receiptId: receiptId(1), replacedBy: receiptId(700) }]);
  });

  it("looks for replacing receipts only after the lines are read, so a line shown as replaced always names its replacement", async () => {
    const { client, calls } = over([historyLine(1, 1)]); await readReceiptPage(client, VENUE, { filter: ALL_RECEIPTS, after: null });
    const at = (filter: RegExp) => calls.flatMap((call, index) => call.filters.some((own) => filter.test(own)) ? [index] : []);
    const lines = at(/^receipt_id\.in/), replacing = at(/^corrects_receipt_id\.in/);
    expect(lines.length).toBeGreaterThan(0); expect(replacing.length).toBeGreaterThan(0); expect(Math.max(...lines)).toBeLessThan(Math.min(...replacing));
  });

  it("asks only for this venue and refuses an answer that holds another one's row", async () => {
    const { client, calls } = over([historyLine(1, 1), historyLine(2, 1, { venue_id: "20000000-0000-4000-8000-000000000099" })]);
    expect(ids((await readReceiptPage(client, VENUE, { filter: ALL_RECEIPTS, after: null })).rows)).toEqual([receiptId(1)]);
    expect(calls.every((call) => call.filters.includes(`owner_tenant_id.eq.${VENUE.businessId}`) && call.filters.includes(`venue_id.eq.${VENUE.venueId}`))).toBe(true);
    const leaking = { from: () => { const query: Record<string, unknown> = {}; for (const name of ["select", "eq", "order", "limit"]) query[name] = () => query;
      query.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [historyLine(1, 1, { venue_id: "20000000-0000-4000-8000-000000000099" })], error: null }).then(resolve); return query; } };
    await expect(readReceiptPage(leaking as never, VENUE, { filter: ALL_RECEIPTS, after: null })).rejects.toThrow("receipt_history_scope_or_duplicate");
    await expect(readReceiptHistory(leaking as never, VENUE)).rejects.toThrow("receipt_history_scope_or_duplicate");
  });
});

describe("every receipt line", () => {
  it("reads all 6,000 lines once, newest first, even under a hosted row cap", async () => {
    for (const rowCap of [undefined, 499]) {
      const rows = await readReceiptHistory(over(longHistory(6000), { rowCap }).client, VENUE);
      expect(rows).toHaveLength(6000); expect(new Set(rows.map((row) => `${row.receiptId}:${row.packageId}`)).size).toBe(6000);
      expect(rows[0].receiptId).toBe(receiptId(2000)); expect(rows.at(-1)!.receiptId).toBe(receiptId(1));
    }
  });

  it("lets the database apply the bound", async () => {
    const { client, calls } = over(longHistory(6000));
    const month = await readReceiptHistory(client, VENUE, { since: "2026-11-20T09:00:00.000Z" });
    expect(month).toHaveLength(31 * 15); expect(calls).toHaveLength(2);
    expect(await readReceiptHistory(client, VENUE, { receiptId: receiptId(7) })).toHaveLength(3);
  });

  it("strips snapshot and cost fields, and fails on a broken, repeated or unanswered read instead of cutting it short", async () => {
    const rich = historyLine(1, 1, { cost_minor: "100000" }); Object.assign(rich.identity_snapshot as object, { cost_minor: "100000", private_payload: "hidden" });
    const { client, calls } = over([rich]);
    expect(JSON.stringify(await readReceiptHistory(client, VENUE))).not.toMatch(/cost|private/); expect(calls[0].columns).not.toContain("cost");
    await expect(readReceiptHistory(over([historyLine(1, 1), historyLine(1, 1)]).client, VENUE)).rejects.toThrow("receipt_history_scope_or_duplicate");
    await expect(readReceiptHistory(over([historyLine(1, 1, { package_count: 1.5 })]).client, VENUE)).rejects.toThrow();
    const pages = receiptLinePages(over(longHistory(3000), { fail: { table: VIEW, call: 3 } }).client, VENUE);
    await pages.next(); await pages.next(); await expect(pages.next()).rejects.toThrow("receipt_history_unavailable");
  });

  it("takes an empty answer for the end only while the last line is still in sight", async () => {
    for (const call of [2, 3, 4]) await expect(readReceiptHistory(over(longHistory(3000), { fail: { table: VIEW, call, answer: "hidden" } }).client, VENUE)).rejects.toThrow("receipt_history_incomplete");
    await expect(readReceiptHistory(over(longHistory(30), { fail: { table: VIEW, call: 2, answer: "hidden" } }).client, VENUE, { since: "2020-01-01T00:00:00Z" })).rejects.toThrow("receipt_history_incomplete");
    expect(await readReceiptHistory(over([]).client, VENUE)).toEqual([]);
  });

  it("does not take an answer with no list for the end of the history", async () => {
    await expect(readReceiptHistory(over(longHistory(3000), { fail: { table: VIEW, call: 2, answer: "nothing" } }).client, VENUE)).rejects.toThrow("receipt_history_unavailable");
    await expect(readReceiptPage(over(longHistory(30), { fail: { table: VIEW, call: 1, answer: "nothing" } }).client, VENUE, { filter: ALL_RECEIPTS, after: null })).rejects.toThrow("receipt_history_unavailable");
    let calls = 0;
    const client = createClient("http://localhost:1", "synthetic-key", { global: { fetch: async () => (calls += 1) === 1 ? Response.json(longHistory(1000)) : new Response("", { status: 404 }) } });
    await expect(readReceiptHistory(client, VENUE)).rejects.toThrow("receipt_history_unavailable"); expect(calls).toBe(2);
  });
});
