import { describe, expect, it } from "vitest";
import type { ReceivingDb } from "./receiving-catalog";
import { readAdviceCandidates } from "./wine-advice-read";
import { DiscoverTooLargeError } from "@/domains/pilot/advice/limits";
import { id, scope } from "@/domains/pilot/advice/fixtures.test-helper";

type Row = Record<string, unknown>;
const identity = (n: number, extra: Row = {}) => ({ package_id: id(n), producer_name: "Producer", wine_name: `Wine ${n}`, vintage_kind: "year", vintage_year: 2020, volume_ml: 750, package_kind: "bottle", ...extra });
const lot = (n: number, count: number, wine: Row = identity(5)) => ({ lot_id: id(n), custody_location_id: id(30), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, package_count: count, identity_snapshot: wine });
const open = (n: number) => ({ bottle_id: id(n), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, package_id: id(5), status: "open", remaining_ml: 750, identity_snapshot: identity(5) });

const fact = (n: number, packageId = id(5)) => ({ id: id(n), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, package_id: packageId, source_kind: "owner_label", source_ref: "Label", observed_at: "2026-10-10T12:00:00Z", recorded_at: "2026-10-11T12:00:00Z", rights: "owner-provided", consent: true, facts: { grapes: [], style: "red", sweetness: null, body: null } });

/** Each fresh read of a table gets that table's next state, and later pages of it stay on the same state. The last state repeats. */
function db(states: { lots: Row[][]; bottles?: Row[][]; facts?: Row[] }) {
  const reads: Record<string, number> = {}, asked: string[][] = [];
  const client = { from: (table: string) => {
    let after: string | null = null, only: string[] | null = null;
    const q = {
      select: () => q, eq: () => q, is: () => q, order: () => q, range: () => q,
      in: (_column: string, values: string[]) => { only = values; return q; },
      gt: (column: string, value: string) => { if (column !== "remaining_ml") after = value; return q; },
      or: (filter: string) => { after = filter.split(".gt.")[1].split(",")[0]; return q; },
      then: (resolve: (v: unknown) => unknown) => {
        const key = table === "pilot_stock_lots" ? "lot_id" : table === "pilot_stock_bottles" ? "bottle_id" : "id";
        if (after === null) { reads[table] = (reads[table] ?? 0) + 1; if (only) asked.push(only); }
        const all = table === "pilot_stock_lots" ? states.lots : table === "pilot_stock_bottles" ? states.bottles ?? [[]] : [states.facts ?? []];
        const rows = (all[Math.min(reads[table], all.length) - 1] ?? []).filter(r => (after === null || String(r[key]) > after) && (!only || only.includes(String(r.package_id))));
        return Promise.resolve({ data: rows.slice(0, 1000), error: null }).then(resolve);
      },
    };
    return q;
  } };
  return { client: client as unknown as ReceivingDb, reads, asked };
}

describe("one consistent stock count", () => {
  it("never counts a bottle twice while it is being opened", async () => {
    // The sealed count is read just before the bottle is opened, and the open bottles just after.
    const { client } = db({ lots: [[lot(20, 1)], [lot(20, 0)]], bottles: [[open(21)]] });
    expect(await readAdviceCandidates(client, scope)).toMatchObject([{ sealedPackages: 0, openBottles: 1 }]);
  });
  it("never loses a wine while its last bottle is being opened", async () => {
    const { client } = db({ lots: [[lot(20, 0)]], bottles: [[], [open(21)]] });
    expect(await readAdviceCandidates(client, scope, id(5))).toMatchObject([{ sealedPackages: 0, openBottles: 1 }]);
  });
  it("gives up instead of showing a count that never settles", async () => {
    const { client, reads } = db({ lots: Array.from({ length: 20 }, (_, i) => [lot(20, 20 - i)]) });
    await expect(readAdviceCandidates(client, scope)).rejects.toThrow("advice_stock_changing");
    expect(reads.pilot_stock_lots).toBeLessThanOrEqual(4);
  });
  it("reads twice when nothing moves", async () => {
    const { client, reads } = db({ lots: [[lot(20, 2)]] });
    await readAdviceCandidates(client, scope);
    expect(reads).toMatchObject({ pilot_stock_lots: 2, pilot_stock_bottles: 2 });
  });
});

describe("how much Discover can read", () => {
  it("keeps the stock list when a wine has more than 100 recorded facts, and leaves none out", async () => {
    const { client } = db({ lots: [[lot(20, 2)]], facts: Array.from({ length: 101 }, (_, i) => fact(1000 + i)) });
    expect((await readAdviceCandidates(client, scope))[0].evidence).toHaveLength(101);
  });
  it("reads facts only for wines in stock, so facts about finished wines never use up the limit", async () => {
    const finished = Array.from({ length: 10_001 }, (_, i) => fact(10_000 + i, id(900)));
    const stock = Array.from({ length: 150 }, (_, i) => lot(2000 + i, 1, identity(3000 + i)));
    const { client, asked } = db({ lots: [stock], facts: [...finished, fact(1, id(3000)), fact(2, id(3149))].sort((a, b) => a.id.localeCompare(b.id)) });
    const wines = await readAdviceCandidates(client, scope);
    expect(wines.filter(w => w.evidence.length).map(w => w.packageId)).toEqual([id(3000), id(3149)]);
    expect(asked.map(ids => ids.length)).toEqual([100, 50]);
  });
  it("says so when there are too many wines or facts, instead of failing without a reason", async () => {
    const many = Array.from({ length: 1001 }, (_, i) => lot(2000 + i, 1, identity(5000 + i)));
    await expect(readAdviceCandidates(db({ lots: [many] }).client, scope)).rejects.toBeInstanceOf(DiscoverTooLargeError);
    const facts = Array.from({ length: 10_001 }, (_, i) => fact(10_000 + i));
    await expect(readAdviceCandidates(db({ lots: [[lot(20, 1)]], facts }).client, scope)).rejects.toBeInstanceOf(DiscoverTooLargeError);
  });
});

describe("what the wine is sold in", () => {
  it("tells a can from a bottle, and keeps a record that never said", async () => {
    const { client } = db({ lots: [[lot(20, 4, identity(5)), lot(21, 4, identity(6, { package_kind: "can" })), lot(22, 1, identity(7, { package_kind: undefined }))]] });
    expect((await readAdviceCandidates(client, scope)).map(w => w.packageKind)).toEqual(["bottle", "can", null]);
  });
  it("joins an older record to one that names the container, and refuses two different containers", async () => {
    const mixed = db({ lots: [[lot(20, 1, identity(5, { package_kind: undefined })), lot(21, 2)]] });
    expect(await readAdviceCandidates(mixed.client, scope)).toMatchObject([{ packageKind: "bottle", sealedPackages: 3 }]);
    const wrong = db({ lots: [[lot(20, 1), lot(21, 2, identity(5, { package_kind: "can" }))]] });
    await expect(readAdviceCandidates(wrong.client, scope)).rejects.toThrow("advice_identity_mismatch");
  });
});
