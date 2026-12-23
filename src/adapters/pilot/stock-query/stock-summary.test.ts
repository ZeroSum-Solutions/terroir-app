import { describe, expect, it } from "vitest";

import { readPhysicalStock } from "@/adapters/pilot/physical-stock";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { readStockSummary } from "./stock-summary";
import { generateVenue, LIVE_BOTTLES_MISSING, SUMMARY_MISSING, summaryPage, venueClient, type Venue } from "./stock-venue.test-helper";

const NOW = new Date("2026-06-15T12:00:00.000Z");
const now = () => NOW;
const venue = generateVenue(3);
const scope = { actorId: "00000000-0000-4000-8000-000000000011", tenantId: venue.businessId, venueId: venue.venueId };

/** A client whose summary pages come from `page`, after the real model's page for the same call. */
function bent(source: Venue, page: (data: ReturnType<typeof summaryPage>, call: number) => unknown, error?: (call: number) => unknown) {
  let call = 0;
  return { rpc: async (_fn: string, args: { p_after: string | null; p_limit: number }) => {
    const n = call++;
    const failure = error?.(n);
    if (failure) return { data: null, error: failure };
    return { data: page(summaryPage(source, args.p_after, args.p_limit), n), error: null };
  } } as unknown as ReceivingDb;
}

describe("stock summary reader", () => {
  it("reads the caller's business and venue in pages of 500, and returns the full reader's lots", async () => {
    const { client, rpcCalls } = venueClient(venue, { summary: "present" });
    const read = await readStockSummary(client, scope, now);
    expect(rpcCalls).toEqual([{ fn: "pilot_stock_summary", p_business_id: venue.businessId, p_venue_id: venue.venueId, p_after: null, p_limit: 500 }]);
    const full = await readPhysicalStock(venueClient(venue, { summary: "missing" }).client, scope, now);
    expect(read!.lots).toEqual(full.lots);
    expect(read!.observation).toEqual({ startedAt: NOW.toISOString(), completedAt: NOW.toISOString(), consistency: "multiquery" });
    const open = (rows: typeof full.bottles) => rows.filter((row) => row.bottle.status === "open");
    expect(open(read!.bottles)).toEqual(open(full.bottles));
    expect(new Set(read!.bottles.map((row) => row.custodyLocationId))).toEqual(new Set(full.bottles.map((row) => row.custodyLocationId)));
  });

  it("returns null when the function is missing, so the caller keeps the full read", async () => {
    const sql = { code: "42883", message: "function public.pilot_stock_summary(p_business_id => uuid, p_venue_id => uuid, p_after => text, p_limit => integer) does not exist" };
    for (const error of [SUMMARY_MISSING, sql]) {
      expect(await readStockSummary(bent(venue, (data) => data, () => error), scope, now)).toBeNull();
    }
  });

  it.each([
    ["a function missing inside it", { code: "42883", message: "function scope_internal.scope_visible(uuid, uuid) does not exist" }],
    ["another function missing from the API", LIVE_BOTTLES_MISSING],
    ["the function under other arguments", { ...SUMMARY_MISSING, hint: "Perhaps you meant to call the function public.pilot_stock_summary(p_business_id, p_venue_id)" }],
    ["a missing-function code with no words", { code: "PGRST202" }],
    ["a refused permission", { code: "42501", message: "permission denied for function pilot_stock_summary" }],
  ])("reports %s as unavailable", async (_name, error) => {
    await expect(readStockSummary(bent(venue, (data) => data, () => error), scope, now)).rejects.toThrow("stock_read_unavailable");
  });

  it("reports every other failure as unavailable, a missing function after the first page included", async () => {
    await expect(readStockSummary(bent(venue, (data) => data, () => ({ code: "57014" })), scope, now)).rejects.toThrow("stock_read_unavailable");
    await expect(readStockSummary(bent(venue, (data) => data, () => ({ code: "22023" })), scope, now)).rejects.toThrow("stock_read_unavailable");
    const big = generateVenue(7, { places: 2, inactivePlace: false, lotsPerPackage: 40 });
    await expect(readStockSummary(bent(big, (data) => data, (n) => (n === 1 ? SUMMARY_MISSING : null)), scope, now))
      .rejects.toThrow("stock_read_unavailable");
  });

  it("refuses a page that does not parse", async () => {
    for (const bend of [() => null, (data: object) => ({ ...data, extra: 1 }), (data: object) => ({ ...data, rows: [{ kind: "lot" }] }),
      (data: object) => ({ ...data, total: 1.5 })]) {
      await expect(readStockSummary(bent(venue, bend), scope, now)).rejects.toThrow("stock_read_unavailable");
    }
  });

  it("refuses a row from another venue or business", async () => {
    const foreign = (field: string) => (data: ReturnType<typeof summaryPage>) =>
      ({ ...data, rows: data.rows.map((row, i) => (i === 0 ? { ...row, [field]: "00000000-0000-4000-8000-000000000902" } : row)) });
    await expect(readStockSummary(bent(venue, foreign("venue_id")), scope, now)).rejects.toThrow("stock_scope_mismatch");
    await expect(readStockSummary(bent(venue, foreign("owner_tenant_id")), scope, now)).rejects.toThrow("stock_scope_mismatch");
  });

  it("refuses a balance whose lot and receipt line disagree, as the full reader does", async () => {
    const lineDiffers = (data: ReturnType<typeof summaryPage>) =>
      ({ ...data, rows: data.rows.map((row) => (row.kind === "lot" ? { ...row, line_volume_ml: 1 } : row)) });
    await expect(readStockSummary(bent(venue, lineDiffers), scope, now)).rejects.toThrow("stock_scope_mismatch");
  });

  it("refuses a row whose key names another bottle or group", async () => {
    const swapped = (kind: string) => (data: ReturnType<typeof summaryPage>) => {
      const at = data.rows.findIndex((row) => row.kind === kind);
      return { ...data, rows: data.rows.map((row, i) => (i === at ? { ...row, status: row.status === "sealed" ? "closed" : "sealed",
        remaining_ml: row.status === "sealed" ? 0 : row.captured_capacity_ml } : row)) };
    };
    await expect(readStockSummary(bent(venue, swapped("group")), scope, now)).rejects.toThrow("stock_cursor_invalid");
    await expect(readStockSummary(bent(venue, swapped("open")), scope, now)).rejects.toThrow("stock_cursor_invalid");
  });

  it("refuses a summary larger than 10,000 rows without reading past the first page", async () => {
    const client = bent(venue, (data) => ({ ...data, total: 10_001 }));
    await expect(readStockSummary(client, scope, now)).rejects.toThrow("stock_projection_too_large");
  });
});
