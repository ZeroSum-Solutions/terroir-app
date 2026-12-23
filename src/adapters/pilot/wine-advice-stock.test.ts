import { describe, expect, it } from "vitest";
import type { ReceivingDb } from "./receiving-catalog";
import { readAdviceCandidates } from "./wine-advice-read";
import { id, scope } from "@/domains/pilot/advice/fixtures.test-helper";

type Row = Record<string, unknown>;
const identity = (n: number, extra: Row = {}) => ({ package_id: id(n), producer_name: "Producer", wine_name: `Wine ${n}`, vintage_kind: "year", vintage_year: 2020, volume_ml: 750, package_kind: "bottle", ...extra });
const lot = (n: number, count: number, wine: Row = identity(5)) => ({ lot_id: id(n), custody_location_id: id(30), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, package_count: count, identity_snapshot: wine });
const open = (n: number) => ({ bottle_id: id(n), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, package_id: id(5), status: "open", remaining_ml: 750, identity_snapshot: identity(5) });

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
