import { afterEach, describe, expect, it, vi } from "vitest";
import { deliveryId as id } from "@/domains/pilot/receiving/delivery.fixtures.test-helper";
import { historySearchPatterns } from "@/domains/pilot/receiving/history-search";
import { parseHistoryRequest } from "@/domains/pilot/receiving/history-page";
import { invoiceSearch, loadPastReceipts, PAST_PAGES_MAX } from "./past-receipts";
import { invoiceKey } from "./repeat-invoice";

const scope = { actorUserId: id(90), businessId: id(1), venueId: id(2) };
const receipt = (n: number, sourceRef: string) => ({ receiptId: id(800 + n), businessId: scope.businessId, venueId: scope.venueId, sourceRef, receivedAt: "2025-03-03T10:00:00Z", correctsReceiptId: null,
  packageId: id(401), packageCount: 6, packageVolumeMl: 750, producerName: "Example Estate", wineName: "Wine", vintageKind: "year", vintageYear: 2019, reversed: false, reversedAt: null, correctionEventId: null });
const finds = (search: string, text: string) => historySearchPatterns(search)!.every(({ pattern }) => new RegExp(pattern, "iu").test(text));

/** One receipt a page, newest first, read the way the server reads the address. */
function server(refs: string[], failAt = Infinity) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    asked.push(url);
    if (asked.length === failAt) return Response.json({}, { status: 503 });
    const params = new URL(url, "http://localhost").searchParams, at = Number(params.get("cursor") ?? 0);
    params.delete("cursor");
    const request = parseHistoryRequest(params, scope);
    if ("refused" in request) return Response.json({ message: request.refused }, { status: 400 });
    const all = refs.map((ref, n) => receipt(n, ref)).filter((row) => finds(request.filter.search, row.sourceRef));
    return Response.json({ scope, permissions: { canReceive: true, canCorrect: true, canReplace: true }, rows: all.slice(at, at + 1), replacements: [], nextCursor: at + 1 < all.length ? String(at + 1) : null });
  }));
  return asked;
}
const refsOf = (rows: { sourceRef: string }[] | null) => rows?.map((row) => row.sourceRef);
afterEach(() => vi.unstubAllGlobals());

describe("past receipts for a delivery list", () => {
  it("finds the invoice on an older page, however it was typed, without reading every receipt", async () => {
    const asked = server([...Array.from({ length: 60 }, (_, n) => `PO ${n + 100}`), "inv 7", "Inv7"]);
    expect(refsOf(await loadPastReceipts(scope, ["INV-7", "inv7"]))).toEqual(["inv 7", "Inv7"]);
    expect(asked).toHaveLength(2);
  });
  it("searches with words that every spelling of the same invoice holds", () => {
    for (const spellings of [["INV-7", "inv 7", "Inv7", "ÍNV/7"], ["Réf. 2024-A12", "ref 2024 a 12"], ["Opening stock", "opening  STOCK"]]) {
      expect(new Set(spellings.map(invoiceKey)).size).toBe(1);
      for (const typed of spellings) for (const kept of spellings) expect(finds(invoiceSearch(typed), kept), `${typed} finds ${kept}`).toBe(true);
    }
  });
  it("leaves words out of a long number rather than sending a search the server refuses", async () => {
    const long = "A1 B2 C3 D4 E5 F6 G7 delivery note for the whole of the winter season at the harbour cellar door 2026";
    server(["PO 1", long]);
    expect(refsOf(await loadPastReceipts(scope, [long]))).toEqual([long]);
  });
  it("reads every page when no invoice is given, or its number has no letters or digits to search for", async () => {
    server(["A 1", "B 2", "№"]);
    expect(refsOf(await loadPastReceipts(scope))).toEqual(["A 1", "B 2", "№"]);
    expect(refsOf(await loadPastReceipts(scope, ["—", "A 1"]))).toEqual(["A 1", "B 2", "№"]);
  });
  it("is unreadable, never short, when a later page fails or there are too many pages", async () => {
    server(["A 1", "A 1"], 2);
    expect(await loadPastReceipts(scope, ["A 1"])).toBeNull();
    const asked = server(Array.from({ length: PAST_PAGES_MAX + 1 }, () => "A 1"));
    expect(await loadPastReceipts(scope, ["A 1"])).toBeNull();
    expect(asked).toHaveLength(PAST_PAGES_MAX);
  });
});
