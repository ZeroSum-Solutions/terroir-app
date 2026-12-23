import { describe, expect, it } from "vitest";
import type { ReceiptHistoryRow } from "./history";
import { dayWords, groupByInvoice, mergeReceiptRows, startOfLocalDay } from "./history-groups";
import { ALL_RECEIPTS, decodeHistoryCursor, encodeHistoryCursor, HISTORY_WINES_MAX, historyRequestParams, parseHistoryRequest } from "./history-page";
import { replacementWarnings } from "./replacement-check";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { businessId: uuid(1), venueId: uuid(2) };
const at = { receivedAt: "2026-10-11T00:00:00.123456+00:00", receiptId: uuid(9) };
const row = (receipt: number, patch: Partial<ReceiptHistoryRow> = {}): ReceiptHistoryRow => ({ receiptId: uuid(receipt), ...scope, sourceRef: "INV", receivedAt: "2026-10-11T12:00:00+00:00",
  correctsReceiptId: null, packageId: uuid(30), packageCount: 6, packageVolumeMl: 750, producerName: "P", wineName: "W", vintageKind: "unknown", vintageYear: null,
  reversed: false, reversedAt: null, correctionEventId: null, ...patch });

describe("page requests", () => {
  it("carries a cursor back unchanged, microseconds included, and only to its own venue", () => {
    const cursor = encodeHistoryCursor(scope, at);
    expect(decodeHistoryCursor(scope, cursor)).toEqual(at);
    expect(decodeHistoryCursor({ ...scope, venueId: uuid(3) }, cursor)).toBeNull(); expect(decodeHistoryCursor({ ...scope, businessId: uuid(3) }, cursor)).toBeNull();
    for (const broken of ["", "x", cursor.slice(1), `${cursor}~1`, encodeHistoryCursor(scope, { ...at, receivedAt: 'x",receipt_id.gt.0' }), encodeHistoryCursor(scope, { ...at, receiptId: "1),(" })]) expect(decodeHistoryCursor(scope, broken)).toBeNull();
  });
  it("reads back what the screen asks for", () => {
    const filter = { search: "Émile 2019", from: "2026-10-01T00:00:00.000Z", before: "2026-10-02T00:00:00.000Z", receiptId: uuid(9), packageIds: [uuid(30), uuid(31)] };
    expect(parseHistoryRequest(historyRequestParams(filter, encodeHistoryCursor(scope, at)), scope)).toEqual({ filter, after: at });
    expect(parseHistoryRequest(new URLSearchParams(), scope)).toEqual({ filter: ALL_RECEIPTS, after: null });
  });
  it("takes a full list of wines, in any case, and refuses one that is empty, broken, repeated or too long", () => {
    const wines = Array.from({ length: HISTORY_WINES_MAX }, (_, n) => `abcdef00-0000-4000-8000-${String(n).padStart(12, "0")}`), read = (query: string) => parseHistoryRequest(new URLSearchParams(query), scope);
    expect(read(`packageIds=${wines.join(",").toUpperCase()}`)).toEqual({ filter: { ...ALL_RECEIPTS, packageIds: wines }, after: null });
    for (const list of ["", ",", "1", `${wines[0]},`, `${wines[0]},x`, `${wines[0]}, ${wines[1]}`, `${wines[0]}),venue_id.neq.(1`, `${wines[0]},${wines[0].toUpperCase()}`, [...wines, uuid(99)].join(","), `${wines[0]}&packageIds=${wines[1]}`]) {
      expect(read(`packageIds=${list}`), list).toEqual({ refused: expect.stringMatching(/\.$/) });
    }
  });
  it("refuses what it can't read, in words", () => {
    for (const query of ["q=a&q=b", "from=today", "receiptId=1", "cursor=!", `q=${"a".repeat(61)}`, "q=a b c d e f g h i", "q=a b c d e f g hhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhh", "from=2026-10-02T00:00:00Z&before=2026-10-01T00:00:00Z"]) {
      expect(parseHistoryRequest(new URLSearchParams(query), scope)).toEqual({ refused: expect.stringMatching(/\.$/) });
    }
  });
});

describe("groups", () => {
  it("groups by invoice and the reader's own day, newest first", () => {
    const rows = mergeReceiptRows([], [row(1), row(2, { receivedAt: "2026-10-11T23:30:00+00:00" }), row(3, { sourceRef: "OTHER", receivedAt: "2026-10-11T18:00:00+00:00" }), row(4, { receivedAt: "2026-10-11T13:00:00+00:00" })]);
    const shape = (zone: string) => groupByInvoice(rows, zone).map((group) => [group.sourceRef, group.day, group.receipts.map((receipt) => receipt.receiptId)]);
    expect(shape("UTC")).toEqual([["INV", "2026-10-11", [uuid(2), uuid(4), uuid(1)]], ["OTHER", "2026-10-11", [uuid(3)]]]);
    expect(shape("Europe/Paris")).toEqual([["INV", "2026-10-12", [uuid(2)]], ["OTHER", "2026-10-11", [uuid(3)]], ["INV", "2026-10-11", [uuid(4), uuid(1)]]]);
    expect(dayWords("2026-10-11", "en-GB")).toBe("Sun, 11 Oct 2026");
  });
  it("replaces a receipt read again, and orders by microsecond then id", () => {
    const old = [row(1), row(1, { packageId: uuid(31) }), row(2)];
    const merged = mergeReceiptRows(old, [row(1, { reversed: true }), row(3, { receivedAt: "2026-10-11T12:00:00.000001+00:00" })]);
    expect(merged.map((line) => [line.receiptId, line.reversed])).toEqual([[uuid(3), false], [uuid(2), false], [uuid(1), true]]);
  });
  it("starts a day on this device's clock, and refuses what is not a day", () => {
    expect(startOfLocalDay("2026-10-31", 1)).toBe(new Date(2026, 10, 1).toISOString()); expect(startOfLocalDay("20261031")).toBeNull();
  });
});

describe("replacement warnings", () => {
  const original = { packageId: uuid(30), packageCount: 6, packageVolumeMl: 750 }, other = { packageId: uuid(31), volumeMl: 750 };
  const check = (patch: Partial<Parameters<typeof replacementWarnings>[0]>) => replacementWarnings({ original, replacement: other, packageCount: "6", costs: [], ...patch });
  it("says nothing about an ordinary replacement, or about costs nobody showed", () => { expect(check({})).toEqual([]); expect(check({ replacement: null, packageCount: "" })).toEqual([]); });
  it("points out no change, another size and a count far from the original", () => {
    expect(check({ replacement: { packageId: uuid(30), volumeMl: 750 } })).toEqual([expect.stringContaining("would not change")]);
    expect(check({ replacement: { ...other, volumeMl: 1500 } })).toEqual([expect.stringContaining("750 ml to 1500 ml")]);
    expect(check({ packageCount: "60" })).toEqual([expect.stringContaining("60 instead of 6")]);
  });
  it("names each visible cost in its own currency and never adds them", () => {
    const [warning] = check({ costs: [{ receiptId: uuid(1), cost: { costMinor: "1250", currency: "EUR", basis: "per_package" } }, { receiptId: uuid(1), cost: { costMinor: "900", currency: "USD", basis: "per_package" } }] });
    expect(warning).toContain("EUR 12.50 per package, USD 9.00 per package"); expect(warning).toContain("without a cost");
  });
});
