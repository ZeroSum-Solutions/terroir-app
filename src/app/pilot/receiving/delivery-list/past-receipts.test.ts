import { afterEach, describe, expect, it, vi } from "vitest";
import { id } from "@/domains/custody/fixtures.test-helper";
import { HISTORY_WINES_MAX, type ReceiptHistoryPage } from "@/domains/pilot/receiving/history-page";
import { loadWineReceipts, PAST_PAGES_MAX } from "./past-receipts";
import { answerHistory, type Past } from "./past-receipts.test-helper";

const scope = { actorUserId: id(90), businessId: id(1), venueId: id(2) };
const wine = (n: number) => id(400 + n);
const many = (count: number, packageId = wine(1), sourceRef = "OTHER"): Past[] => Array.from({ length: count }, () => ({ packageId, sourceRef }));
const cursorOf = (url: string) => new URL(url, "http://localhost").searchParams.get("cursor");

/** Serves `past`; `change` may replace the answer to one request, counted from 1. */
function serve(past: Past[], change: (page: ReceiptHistoryPage, call: number) => unknown = (page) => page) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    asked.push(url); const call = asked.length, answer = answerHistory(url, scope, past);
    if (!answer.ok) return answer;
    const changed = change(await answer.json() as ReceiptHistoryPage, call);
    return changed instanceof Response ? changed : Response.json(changed);
  }));
  return asked;
}
/** One new receipt a page, with whatever cursor `next` gives. */
function endless(next: (call: number) => string | null) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    asked.push(url); const call = asked.length, page = await answerHistory(url.replace(/&cursor=.*/, ""), scope, many(1)).json() as ReceiptHistoryPage;
    return Response.json({ ...page, rows: [{ ...page.rows[0], receiptId: id(8000 + call) }], nextCursor: next(call) });
  }));
  return asked;
}
afterEach(() => vi.unstubAllGlobals());

describe("every past receipt of some wines", () => {
  it("reads to the oldest receipt of the wines asked for, and no other wine's pages", async () => {
    const asked = serve([{ packageId: wine(1), sourceRef: "INV-7" }, ...many(500, wine(9)), ...many(120)]);
    const rows = await loadWineReceipts(scope, [wine(1)]);
    expect(rows).toHaveLength(121); expect(rows!.at(-1)!.sourceRef).toBe("INV-7"); expect(asked).toHaveLength(3);
  });
  it("asks in parts when there are more wines than one request takes, naming each wine once", async () => {
    const wines = Array.from({ length: HISTORY_WINES_MAX * 2 + 1 }, (_, n) => wine(n));
    const asked = serve(wines.map((packageId, n) => ({ packageId, sourceRef: `INV-${n}` })));
    const rows = await loadWineReceipts(scope, [...wines, wines[0], wines[5].toUpperCase()]);
    expect(new Set(rows!.map((row) => row.packageId))).toEqual(new Set(wines)); expect(rows).toHaveLength(wines.length); expect(asked).toHaveLength(3);
  });
  it("gives a receipt with wines from two parts once, with all its wines", async () => {
    const wines = Array.from({ length: HISTORY_WINES_MAX + 1 }, (_, n) => wine(n)), last = wines.at(-1)!;
    serve([{ packageId: wines[0], sourceRef: "INV-7" }, { packageId: last, sourceRef: "INV-7" }], (page) => ({ ...page, rows: [wines[0], last].map((packageId) => ({ ...page.rows[0], receiptId: id(8000), packageId })) }));
    expect((await loadWineReceipts(scope, wines))!.map((row) => row.packageId).sort()).toEqual([wines[0], last]);
  });
  it("asks nothing when there is no wine", async () => { const asked = serve(many(3)); expect(await loadWineReceipts(scope, [])).toEqual([]); expect(asked).toEqual([]); });

  it.each<[string, (page: ReceiptHistoryPage, call: number) => unknown]>([
    ["the second page fails", (page, call) => call === 2 ? Response.json({}, { status: 503 }) : page],
    ["access ends before the second page", (page, call) => call === 2 ? Response.json({}, { status: 403 }) : page],
    ["the second page is empty", (page, call) => call === 2 ? { ...page, rows: [], nextCursor: null } : page],
    ["an answer lacks the page fields", ({ scope: own, permissions, rows }) => ({ scope: own, permissions, rows })],
    ["a receipt has none of the wines", (page, call) => call === 3 ? { ...page, rows: page.rows.map((row, n) => n ? row : { ...row, packageId: wine(9) }) } : page],
    ["a page repeats a receipt", (page, call) => call === 3 ? { ...page, rows: [...page.rows, { ...page.rows[0], receiptId: id(8000 + 119) }] } : page],
  ])("is unreadable, never short, when %s", async (_, change) => {
    serve(many(120)); expect(await loadWineReceipts(scope, [wine(1)])).toHaveLength(120);
    serve(many(120), change); expect(await loadWineReceipts(scope, [wine(1)])).toBeNull();
  });
  it("is unreadable when one of several parts fails", async () => {
    const wines = Array.from({ length: HISTORY_WINES_MAX + 1 }, (_, n) => wine(n));
    serve(many(2, wines[0]), (page, call) => call === 2 ? Response.json({}, { status: 503 }) : page); expect(await loadWineReceipts(scope, wines)).toBeNull();
  });
  it("stops at a cursor it was given before", async () => {
    const asked = endless(() => "again"); expect(await loadWineReceipts(scope, [wine(1)])).toBeNull(); expect(asked.map(cursorOf)).toEqual([null, "again"]);
  });
  it("gives up at the page limit, and reads a history that just fits", async () => {
    endless((call) => call < PAST_PAGES_MAX ? `page ${call}` : null); expect(await loadWineReceipts(scope, [wine(1)])).toHaveLength(PAST_PAGES_MAX);
    const asked = endless((call) => `page ${call}`); expect(await loadWineReceipts(scope, [wine(1)])).toBeNull(); expect(asked).toHaveLength(PAST_PAGES_MAX);
  });
});
