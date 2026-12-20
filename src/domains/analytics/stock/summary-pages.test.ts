import { describe, expect, it, vi } from "vitest";

import { collectSummary, SUMMARY_PAGE_LIMIT, type SummaryPage } from "./summary-pages";

type Row = { key: string };
const rows = (n: number, from = 0): Row[] => Array.from({ length: n }, (_, i) => ({ key: `k${String(from + i).padStart(5, "0")}` }));

/** A summary of `all` served in keyset pages, every page reporting the same total and fingerprint. */
function served(all: Row[], fingerprint = "f1") {
  return vi.fn(async (after: string | null, limit: number): Promise<SummaryPage<Row>> => {
    const found = all.filter((row) => after === null || row.key > after).slice(0, limit + 1);
    const shown = found.slice(0, limit);
    return { rows: shown, next: found.length > limit ? shown[shown.length - 1].key : null, total: all.length, fingerprint };
  });
}

describe("summary paging", () => {
  it("reads every row once, in key order, across pages", async () => {
    const all = rows(1_234);
    const read = served(all);
    expect(await collectSummary(read)).toEqual(all);
    expect(read.mock.calls.map(([after, limit]) => [after, limit])).toEqual([[null, 500], ["k00499", 500], ["k00999", 500]]);
  });

  it("returns an empty summary from one call, and a summary of exactly one page without a second", async () => {
    expect(await collectSummary(served([]))).toEqual([]);
    const read = served(rows(SUMMARY_PAGE_LIMIT));
    expect(await collectSummary(read)).toHaveLength(SUMMARY_PAGE_LIMIT);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("refuses a page limit above 500 or below 1 before reading", async () => {
    const read = served(rows(3));
    await expect(collectSummary(read, { limit: 501 })).rejects.toThrow("stock_summary_limit_invalid");
    await expect(collectSummary(read, { limit: 0 })).rejects.toThrow("stock_summary_limit_invalid");
    expect(read).not.toHaveBeenCalled();
  });

  it("refuses a summary above the row bound instead of returning part of it", async () => {
    await expect(collectSummary(served(rows(11)), { maxRows: 10, limit: 5 })).rejects.toThrow("stock_projection_too_large");
  });

  it("reads again when stock moved between pages, then reports it inconsistent", async () => {
    const all = rows(12);
    let call = 0;
    const moving = vi.fn(async (after: string | null, limit: number) => ({ ...await served(all)(after, limit), fingerprint: `f${call++}` }));
    await expect(collectSummary(moving, { limit: 5 })).rejects.toThrow("stock_read_inconsistent");
    expect(moving).toHaveBeenCalledTimes(4);
    let settled = 0;
    const once = vi.fn(async (after: string | null, limit: number) => ({ ...await served(all)(after, limit), fingerprint: settled++ === 1 ? "x" : "f" }));
    expect(await collectSummary(once, { limit: 5 })).toEqual(all);
  });

  it("reads again when the total changed between pages", async () => {
    let call = 0;
    const read = async (after: string | null, limit: number) => ({ ...await served(rows(12))(after, limit), total: call++ === 1 ? 13 : 12 });
    expect(await collectSummary(read, { limit: 5 })).toHaveLength(12);
  });

  it.each([
    ["a page larger than the limit", (page: SummaryPage<Row>) => ({ ...page, rows: [...page.rows, { key: "k99999" }] })],
    ["keys that do not rise", (page: SummaryPage<Row>) => ({ ...page, rows: [...page.rows].reverse() })],
    ["a next key that is not the last row", (page: SummaryPage<Row>) => ({ ...page, next: page.next && "k00001" })],
    ["a short page with a next key", (page: SummaryPage<Row>) => ({ ...page, rows: page.rows.slice(1) })],
    ["an end before the total", (page: SummaryPage<Row>) => ({ ...page, next: null })],
    ["a total that is not a count", (page: SummaryPage<Row>) => ({ ...page, total: -1 })],
  ])("refuses %s as a broken cursor", async (_name, bend) => {
    const read = async (after: string | null, limit: number) => bend(await served(rows(12))(after, limit));
    await expect(collectSummary(read, { limit: 5 })).rejects.toThrow("stock_cursor_invalid");
  });

  it("refuses more rows than the total as a broken cursor", async () => {
    const read = async (after: string | null, limit: number) => ({ ...await served(rows(12))(after, limit), total: 4 });
    await expect(collectSummary(read, { limit: 5 })).rejects.toThrow("stock_cursor_invalid");
  });

  it("passes a read failure through unchanged", async () => {
    await expect(collectSummary(async () => { throw new Error("stock_read_unavailable"); })).rejects.toThrow("stock_read_unavailable");
  });
});
