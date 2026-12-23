import { describe, expect, it } from "vitest";
import type { ReceivingDb } from "./receiving-catalog";
import { readAdviceCandidates } from "./wine-advice-read";
import { DiscoverTooLargeError } from "@/domains/pilot/advice/limits";
import { id, scope } from "@/domains/pilot/advice/fixtures.test-helper";

type Row = Record<string, unknown>;
const identity = (n: number, extra: Row = {}) => ({ package_id: id(n), producer_name: "Producer", wine_name: `Wine ${n}`, vintage_kind: "year", vintage_year: 2020, volume_ml: 750, package_kind: "bottle", ...extra });
const lot = (n: number, count: number, wine: Row = identity(5), version = 1) => ({ lot_id: id(n), custody_location_id: id(30), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, package_count: count, posting_version: version, identity_snapshot: wine });
const open = (n: number) => ({ bottle_id: id(n), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, package_id: id(5), status: "open", remaining_ml: 750, identity_snapshot: identity(5) });

const fact = (n: number, packageId = id(5)) => ({ id: id(n), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, package_id: packageId, source_kind: "owner_label", source_ref: "Label", observed_at: "2026-10-10T12:00:00Z", recorded_at: "2026-10-11T12:00:00Z", rights: "owner-provided", consent: true, facts: { grapes: [], style: "red", sweetness: null, body: null } });

/** The ledger keeps a version for each lot's sealed count and for its opened wine, and never drops one. */
const versions = (place: Place): Row[] => [...place.lots.map(l => ({ lot_id: l.lot_id, account_id: id(70), posting_version: l.posting_version })), ...place.volume ? [{ lot_id: id(29), account_id: id(71), posting_version: place.volume }] : []];

/** One read of a table, such as "lots 2" for the second time the sealed counts are read, or "bottles 1 page 2". */
type Hooks = { before?: Record<string, () => unknown>; after?: Record<string, () => unknown> };
/** `lots` keeps a lot with none left, as the ledger does. `volume` counts the changes to how much wine is in the open bottles. */
type Place = { lots: Row[]; bottles?: Row[]; facts?: Row[]; volume?: number };
/** One place with one stock at a time. A hook changes it just before or just after a named read, as another person would. */
function db(place: Place, { before = {}, after: afterwards = {} }: Hooks = {}, pageSize = 1000) {
  const reads: Record<string, number> = {}, rowsRead: Record<string, number> = {}, asked: string[][] = [];
  const client = { from: (table: string) => {
    let after: string | null = null, only: string[] | null = null, page = 1;
    const q = {
      select: () => q, eq: () => q, is: () => q, order: () => q, range: () => q,
      in: (column: string, values: string[]) => { if (column === "package_id") only = values; return q; },
      gt: (column: string, value: string) => { if (column !== "remaining_ml") after = value; return q; },
      or: (filter: string) => { after = filter.split(".gt.")[1].split(",")[0]; return q; },
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => (async () => {
        const key = table === "stock_cellar" || table === "stock_balances" ? "lot_id" : table === "pilot_stock_bottles" ? "bottle_id" : "id", first = after === null;
        if (first) { reads[table] = (reads[table] ?? 0) + 1; if (only) asked.push(only); }
        const name = `${({ stock_cellar: "lots", pilot_stock_bottles: "bottles", stock_balances: "versions" } as Row)[table] ?? table} ${reads[table]}${first ? "" : ` page ${page += 1}`}`;
        await before[name]?.();
        // Like the view, a lot with none left is not there.
        const all = table === "stock_cellar" ? place.lots.filter(l => l.package_count !== 0) : table === "pilot_stock_bottles" ? (place.bottles ?? []).filter(b => b.remaining_ml !== 0) : table === "stock_balances" ? versions(place) : place.facts ?? [];
        const rows = all.filter(r => (after === null || String(r[key]) > after) && (!only || only.includes(String(r.package_id))));
        const data = rows.slice(0, pageSize);
        afterwards[name]?.();
        rowsRead[table] = (rowsRead[table] ?? 0) + data.length;
        return { data, error: null };
      })().then(resolve, reject),
    };
    return q;
  } };
  return { client: client as unknown as ReceivingDb, reads, rowsRead, asked };
}

describe("one consistent stock count", () => {
  const sealed = (count: number, version: number) => [lot(20, count, identity(5), version)];
  const soon = () => new Promise(r => setTimeout(r, 5));
  it("never counts a bottle twice while it is being opened", async () => {
    const place = { lots: sealed(1, 1), bottles: [] as Row[] };
    const { client } = db(place, { after: { "lots 1": () => { place.lots = sealed(0, 2); place.bottles = [open(21)]; } } });
    expect(await readAdviceCandidates(client, scope)).toMatchObject([{ sealedPackages: 0, openBottles: 1 }]);
  });
  it("never loses a wine while its last bottle is being opened", async () => {
    const place = { lots: sealed(1, 1), bottles: [] as Row[] };
    const { client } = db(place, { after: { "bottles 1": () => { place.lots = sealed(0, 2); place.bottles = [open(21)]; } } });
    expect(await readAdviceCandidates(client, scope, id(5))).toMatchObject([{ sealedPackages: 0, openBottles: 1 }]);
  });
  it("sees that a sealed count changed even when it came back to the same number", async () => {
    // The only bottle is opened, then finished, and a count finds one more sealed. There was never more than one.
    const place = { lots: sealed(1, 1), bottles: [] as Row[] };
    const { client } = db(place, { after: {
      "lots 1": () => { place.lots = sealed(0, 2); place.bottles = [open(21)]; },
      "bottles 1": () => { place.lots = sealed(1, 3); place.bottles = []; },
    } });
    expect(await readAdviceCandidates(client, scope)).toMatchObject([{ sealedPackages: 1, openBottles: 0 }]);
  });
  it("never adds a finished bottle to a sealed count that came back meanwhile", async () => {
    // The same three changes, spread so that two reads in a row show one sealed and one open. There was never more than one.
    const place = { lots: sealed(1, 1), bottles: [] as Row[] };
    const { client } = db(place, { before: { "bottles 1": soon, "lots 2": soon }, after: {
      "lots 1": () => { place.lots = sealed(0, 2); place.bottles = [open(21)]; },
      "bottles 2": () => { place.lots = sealed(1, 3); place.bottles = []; },
    } });
    expect(await readAdviceCandidates(client, scope)).toMatchObject([{ sealedPackages: 1, openBottles: 0 }]);
  });
  it("never pairs a sealed count with open bottles from another moment", async () => {
    // Two are sealed. One is opened, then the other, and both are finished: one sealed with none open was never true.
    const place = { lots: sealed(2, 1), bottles: [] as Row[] };
    const { client } = db(place, { before: { "lots 1": soon, "bottles 2": soon }, after: {
      "bottles 1": () => { place.lots = sealed(1, 2); place.bottles = [open(21)]; },
      "lots 2": () => { place.lots = sealed(0, 3); place.bottles = []; },
    } });
    expect(await readAdviceCandidates(client, scope)).toEqual([]);
  });
  it("gives up instead of showing a count that never settles", async () => {
    const place = { lots: sealed(20, 1) }, sell = (n: number) => () => { place.lots = sealed(20 - n, 1 + n); };
    const { client, reads } = db(place, { after: { "lots 1": sell(1), "lots 2": sell(2), "lots 3": sell(3) } });
    await expect(readAdviceCandidates(client, scope)).rejects.toThrow("advice_stock_changing");
    expect(reads.stock_cellar).toBe(3);
  });
  it("reads the stock once, between two reads of its versions, when nothing moves", async () => {
    const { client, reads } = db({ lots: sealed(2, 1) });
    await readAdviceCandidates(client, scope);
    expect(reads).toMatchObject({ stock_balances: 2, stock_cellar: 1, pilot_stock_bottles: 1 });
  });
});

describe("a count that lands between the reads", () => {
  const sealed = (count: number, version: number) => [lot(20, count, identity(5), version)];
  const holding = (n: number, ml: number) => ({ ...open(n), remaining_ml: ml });
  it.each([["the whole list", undefined], ["one wine", id(5)]])("does not miss a bottle that was never away, for %s", async (_name, only) => {
    // One open bottle. A count finds it empty and one more sealed, and that one is then opened. There was always one.
    const place: Place = { lots: sealed(0, 2), bottles: [holding(21, 100)], volume: 1 };
    const { client } = db(place, { after: {
      "lots 1": () => { place.lots = sealed(1, 3); place.bottles = [holding(21, 0)]; place.volume = 2; },
      "bottles 1": () => { place.lots = sealed(0, 4); place.bottles = [holding(21, 0), holding(22, 750)]; place.volume = 3; },
    } });
    expect(await readAdviceCandidates(client, scope, only)).toMatchObject([{ sealedPackages: 0, openBottles: 1 }]);
  });
  it.each([["the whole list", undefined], ["one wine", id(5)]])("does not count two when a count moves the wine between pages, for %s", async (_name, only) => {
    // The first open bottle holds wine and the second is empty. A count swaps them. There was always one with wine left.
    const place: Place = { lots: sealed(0, 2), bottles: [holding(21, 100), holding(22, 0)], volume: 1 };
    const { client } = db(place, { before: { "bottles 1 page 2": () => { place.bottles = [holding(21, 0), holding(22, 100)]; place.volume = 3; } } }, 1);
    expect(await readAdviceCandidates(client, scope, only)).toMatchObject([{ sealedPackages: 0, openBottles: 1 }]);
  });
  it("gives up instead of showing open bottles that never settle", async () => {
    const place: Place = { lots: sealed(1, 1), bottles: [holding(21, 700)], volume: 1 };
    const pour = () => { place.volume! += 1; };
    const { client } = db(place, { after: { "bottles 1": pour, "bottles 2": pour, "bottles 3": pour } });
    await expect(readAdviceCandidates(client, scope)).rejects.toThrow("advice_stock_changing");
  });
});

describe("how much Discover can read", () => {
  it("keeps the stock list when a wine has more than 100 recorded facts, and leaves none out", async () => {
    const { client } = db({ lots: [lot(20, 2)], facts: Array.from({ length: 101 }, (_, i) => fact(1000 + i)) });
    expect((await readAdviceCandidates(client, scope))[0].evidence).toHaveLength(101);
  });
  it("reads facts only for wines in stock, so facts about finished wines never use up the limit", async () => {
    const finished = Array.from({ length: 10_001 }, (_, i) => fact(10_000 + i, id(900)));
    const stock = Array.from({ length: 150 }, (_, i) => lot(2000 + i, 1, identity(3000 + i)));
    const { client, asked } = db({ lots: stock, facts: [...finished, fact(1, id(3000)), fact(2, id(3149))].sort((a, b) => a.id.localeCompare(b.id)) });
    const wines = await readAdviceCandidates(client, scope);
    expect(wines.filter(w => w.evidence.length).map(w => w.packageId)).toEqual([id(3000), id(3149)]);
    expect(asked.map(ids => ids.length)).toEqual([100, 50]);
  });
  it("stops reading facts at the limit all wines share", async () => {
    const stock = Array.from({ length: 1000 }, (_, i) => lot(2000 + i, 1, identity(3000 + i)));
    const { client, rowsRead } = db({ lots: stock, facts: Array.from({ length: 30_000 }, (_, i) => fact(100_000 + i, id(3000 + i % 1000))) });
    await expect(readAdviceCandidates(client, scope)).rejects.toBeInstanceOf(DiscoverTooLargeError);
    expect(rowsRead.pilot_wine_fact_assertions).toBeLessThan(20_001);
  });
  it("says so when there are too many wines or facts, instead of failing without a reason", async () => {
    const many = Array.from({ length: 1001 }, (_, i) => lot(2000 + i, 1, identity(5000 + i)));
    await expect(readAdviceCandidates(db({ lots: many }).client, scope)).rejects.toBeInstanceOf(DiscoverTooLargeError);
    const facts = Array.from({ length: 10_001 }, (_, i) => fact(10_000 + i));
    await expect(readAdviceCandidates(db({ lots: [lot(20, 1)], facts }).client, scope)).rejects.toBeInstanceOf(DiscoverTooLargeError);
  });
});

describe("what the wine is sold in", () => {
  it("tells a can from a bottle, and keeps a record that never said", async () => {
    const { client } = db({ lots: [lot(20, 4, identity(5)), lot(21, 4, identity(6, { package_kind: "can" })), lot(22, 1, identity(7, { package_kind: undefined }))] });
    expect((await readAdviceCandidates(client, scope)).map(w => w.packageKind)).toEqual(["bottle", "can", null]);
  });
  it("joins an older record to one that names the container, and refuses two different containers", async () => {
    const mixed = db({ lots: [lot(20, 1, identity(5, { package_kind: undefined })), lot(21, 2)] });
    expect(await readAdviceCandidates(mixed.client, scope)).toMatchObject([{ packageKind: "bottle", sealedPackages: 3 }]);
    const wrong = db({ lots: [lot(20, 1), lot(21, 2, identity(5, { package_kind: "can" }))] });
    await expect(readAdviceCandidates(wrong.client, scope)).rejects.toThrow("advice_identity_mismatch");
  });
});
