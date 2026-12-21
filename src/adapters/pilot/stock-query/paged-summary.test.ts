// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { encodeStockCursor, StockCursorError } from "@/domains/custody/stock-page";
import { readPagedStockSummary } from "./paged-summary";
import { generateVenue, summaryPage, venueClient } from "./stock-venue.test-helper";

const NOW = new Date("2026-10-16T12:00:00.000Z");
const now = () => NOW;
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BUSINESS_ID = ID(1);
const VENUE_ID = ID(2);
const ACTOR_ID = ID(11);
const SCOPE = { actorId: ACTOR_ID, tenantId: BUSINESS_ID, venueId: VENUE_ID };

type MockSummaryRow = Record<string, unknown> & { key: string };

/** Builds >10,000 summary rows representing >10,000 bottles without O(N^2) fixture overhead. */
function makeLargeSummaryFixture(rowCount: number) {
  const placeA = ID(501);
  const placeB = ID(502);
  const rows: MockSummaryRow[] = [];
  for (let i = 0; i < rowCount; i++) {
    const lotId = ID(100_000 + i);
    const placeId = i % 2 === 0 ? placeA : placeB;
    const isRare = i % 1250 === 6 || i % 1250 === 7;
    const identity = {
      wine_id: ID(200_000 + (i % 50)),
      package_id: ID(300_000 + (i % 50)),
      producer_name: isRare ? "Chateau Margaux" : `Domaine Cellar ${i % 20}`,
      wine_name: isRare ? `Grand Vin ${i}` : `Cuvee ${i % 50}`,
      vintage_kind: "year",
      vintage_year: 2015 + (i % 10),
      volume_ml: 750,
    };
    const bottleId = ID(500_000 + i);
    rows.push({
      key: `3:${lotId}:${placeId}:sealed`,
      kind: "group",
      bottles: 6,
      bottle_id: bottleId,
      owner_tenant_id: BUSINESS_ID,
      venue_id: VENUE_ID,
      lot_id: lotId,
      wine_id: identity.wine_id,
      package_id: identity.package_id,
      captured_capacity_ml: 750,
      remaining_ml: 750,
      state_version: 1,
      status: "sealed",
      custody_location_id: placeId,
      location_label: placeId === placeA ? "Vault A" : "Vault B",
      identity_snapshot: identity,
    });
  }
  rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const fingerprint = createHash("sha256").update(`v1:${rowCount}`).digest("hex");

  const rpcCalls: Record<string, unknown>[] = [];
  const fromCalls = vi.fn();
  const client = {
    from: fromCalls,
    async rpc(fn: string, args: { p_business_id: string; p_venue_id: string; p_after: string | null; p_limit: number }) {
      rpcCalls.push({ fn, ...args });
      if (fn !== "pilot_stock_summary") return { data: null, error: { code: "PGRST202" } };
      // Binary search start index after p_after
      let lo = 0;
      let hi = rows.length;
      if (args.p_after !== null) {
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (rows[mid].key <= args.p_after) lo = mid + 1;
          else hi = mid;
        }
      }
      const slice = rows.slice(lo, lo + args.p_limit);
      const hasMore = lo + args.p_limit < rows.length;
      return {
        data: {
          rows: slice,
          next: hasMore ? slice[slice.length - 1].key : null,
          total: rows.length,
          fingerprint,
        },
        error: null,
      };
    },
  } as unknown as ReceivingDb;

  return { client, rows, fingerprint, rpcCalls, fromCalls, placeA, placeB };
}

describe("readPagedStockSummary", () => {
  it("traverses >10,000 summary rows (>60,000 bottles) with 1 RPC per page, zero full-reader calls, and zero duplicates or omissions", async () => {
    const TOTAL_ROWS = 10_250;
    const { client, rows, rpcCalls, fromCalls } = makeLargeSummaryFixture(TOTAL_ROWS);
    const seenKeys: string[] = [];
    let cursor: string | undefined;
    let pages = 0;

    for (;;) {
      const beforeCalls = rpcCalls.length;
      const page = await readPagedStockSummary(client, SCOPE, { limit: 100, cursor }, now);
      expect(rpcCalls.length - beforeCalls).toBe(1);
      expect(page.staleFingerprint).toBe(false);
      expect(page.totalSummaryRows).toBe(TOTAL_ROWS);
      for (const item of page.items) {
        expect(item.isDisplayRepresentativeOnly).toBe(true);
        seenKeys.push(item.key);
      }
      pages += 1;
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }

    expect(pages).toBe(103);
    expect(rpcCalls).toHaveLength(103);
    expect(fromCalls).not.toHaveBeenCalled();
    expect(seenKeys).toHaveLength(TOTAL_ROWS);
    expect(new Set(seenKeys).size).toBe(TOTAL_ROWS);
    expect(seenKeys).toEqual(rows.map((r) => r.key));
  });

  it("filters by query and placeId across >10,000 rows with 1 RPC call per page and zero omissions", async () => {
    const { client, rows, rpcCalls, fromCalls, placeA } = makeLargeSummaryFixture(10_250);
    const expectedKeys = rows
      .filter((r) => r.custody_location_id === placeA && String((r.identity_snapshot as { producer_name: string }).producer_name).includes("Margaux"))
      .map((r) => r.key);
    expect(expectedKeys.length).toBeGreaterThan(0);

    const foundKeys: string[] = [];
    let cursor: string | undefined;
    for (;;) {
      const before = rpcCalls.length;
      const page = await readPagedStockSummary(client, SCOPE, { limit: 2, cursor, query: "margaux", placeId: placeA }, now);
      expect(rpcCalls.length - before).toBe(1);
      expect(rpcCalls[before].p_limit).toBe(500);
      expect(page.staleFingerprint).toBe(false);
      foundKeys.push(...page.items.map((i) => i.key));
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }

    expect(fromCalls).not.toHaveBeenCalled();
    expect(foundKeys).toEqual(expectedKeys);
  });

  it("projects lot, open, and group rows from 0174 with display-only representative markers", async () => {
    const venue = generateVenue(5);
    const { client, rpcCalls } = venueClient(venue, { summary: "present" });
    const page = await readPagedStockSummary(client, SCOPE, { limit: 100 }, now);
    expect(rpcCalls).toHaveLength(1);
    expect(page.items.length).toBeGreaterThan(0);
    expect(new Set(page.items.map((item) => item.kind))).toEqual(new Set(["lot", "open", "group"]));
    for (const item of page.items) {
      expect(item.isDisplayRepresentativeOnly).toBe(true);
      if (item.kind === "lot") expect(item.representativeBottleId).toBeNull();
      else expect(item.representativeBottleId).toBeTruthy();
    }
  });

  it("detects fingerprint drift across pages and returns clean stale restart state", async () => {
    const venue = generateVenue(7, { lotsPerPackage: 6 });
    const { client } = venueClient(venue, {
      summary: "present",
      beforePage: (n) => {
        if (n === 1) venue.balances[0].postingVersion += 1;
      },
    });
    const first = await readPagedStockSummary(client, SCOPE, { limit: 2 }, now);
    expect(first.staleFingerprint).toBe(false);
    expect(first.nextCursor).toBeTruthy();

    const second = await readPagedStockSummary(client, SCOPE, { limit: 2, cursor: first.nextCursor! }, now);
    expect(second.staleFingerprint).toBe(true);
    expect(second.items).toEqual([]);
    expect(second.nextCursor).toBeNull();
    expect(second.fingerprint).not.toBe(first.fingerprint);
  });

  it("fails closed on cross-scope cursors, missing RPC (never falls back), and foreign rows", async () => {
    const venue = generateVenue(3);
    const { client, rpcCalls } = venueClient(venue, { summary: "present" });
    const foreignCursor = encodeStockCursor({
      businessId: BUSINESS_ID,
      venueId: ID(999),
      lastKey: `2:${ID(77)}`,
      fingerprint: "a".repeat(32),
    });
    await expect(readPagedStockSummary(client, SCOPE, { cursor: foreignCursor }, now)).rejects.toThrow(StockCursorError);
    expect(rpcCalls).toHaveLength(0);

    const missing = venueClient(venue, { summary: "missing" });
    await expect(readPagedStockSummary(missing.client, SCOPE, { limit: 10 }, now)).rejects.toThrow("stock_read_unavailable");

    const poisonedClient = {
      rpc: async () => {
        const raw = summaryPage(venue, null, 5);
        raw.rows[0].venue_id = ID(999);
        return { data: raw, error: null };
      },
    } as unknown as ReceivingDb;
    await expect(readPagedStockSummary(poisonedClient, SCOPE, { limit: 5 }, now)).rejects.toThrow("stock_scope_mismatch");
  });
});
