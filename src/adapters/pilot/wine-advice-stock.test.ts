import { describe, expect, it } from "vitest";
import type { ReceivingDb } from "./receiving-catalog";
import { readAdviceCandidates } from "./wine-advice-read";
import { DiscoverAccessError, DiscoverTooLargeError } from "@/domains/pilot/advice/limits";
import { id, scope } from "@/domains/pilot/advice/fixtures.test-helper";

type Row = Record<string, unknown>;
const identity = (n: number, extra: Row = {}) => ({ package_id: id(n), producer_name: "Producer", wine_name: `Wine ${n}`, vintage_kind: "year", vintage_year: 2020, volume_ml: 750, package_kind: "bottle", ...extra });
const lot = (n: number, count: number, wine: Row = identity(5), version = 1) => ({ lot_id: id(n), custody_location_id: id(30), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, package_id: wine.package_id, package_count: count, posting_version: version, identity_snapshot: wine });
const open = (n: number) => ({ bottle_id: id(n), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, package_id: id(5), status: "open", remaining_ml: 750, identity_snapshot: identity(5) });

const fact = (n: number, packageId = id(5)) => ({ id: id(n), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, package_id: packageId, source_kind: "owner_label", source_ref: "Label", observed_at: "2026-10-10T12:00:00Z", recorded_at: "2026-10-11T12:00:00Z", rights: "owner-provided", consent: true, facts: { grapes: [], style: "red", sweetness: null, body: null } });

/** Access to this venue's stock. */
const access = (n: number, more: Row = {}): Row => ({ id: id(n), actor_id: scope.actorId, tenant_id: scope.tenantId, tenant_kind: "business", scope_kind: "venue", venue_id: scope.venueId, can_view_catalog: true, can_manage_collection: false, revoked_at: null, ...more });
const everyVenue = { scope_kind: "business_all", venue_id: null }, own = { tenant_kind: "personal", scope_kind: "personal", venue_id: null, can_view_catalog: false, can_manage_collection: true };
const ended = { revoked_at: "2026-10-12T12:00:00Z" };
/** Grants that open nothing here. A read that counts one of them as access gives a wrong answer. */
const elsewhere: Row[] = [{ actor_id: id(97) }, { tenant_id: id(99) }, { venue_id: id(98) }, { can_view_catalog: false }, { ...everyVenue, can_view_catalog: false }, { ...own, can_manage_collection: false }, ended];
/** What is left of one lot in one account, as the ledger keeps it: also when nothing is left. */
const balance = (lotId: unknown, account: number, kind: string, version: unknown, wine: unknown = id(5), venue: unknown = scope.venueId, tenant: unknown = scope.tenantId): Row =>
  ({ owner_tenant_id: tenant, lot_id: lotId, account_id: id(account), posting_version: version, account: { kind, location: { venue_id: venue } }, lot: { package_id: wine } });

/** One read of a table, such as "lots 2" for the second time the sealed counts are read, or "bottles 1 page 2". */
type Hooks = { before?: Record<string, () => unknown>; after?: Record<string, () => unknown> };
/** `lots` keeps a lot with none left, as the ledger does. `volume` counts the changes to how much wine is in the first lot's open bottles. */
type Place = { lots: Row[]; bottles?: Row[]; facts?: Row[]; volume?: number; /** More balances of the ledger. */ ledger?: () => Row[]; /** The member's access. Without any to this place, every other table looks empty to them. */ grants?: Row[]; /** Reading the grants fails. */ grantsFail?: boolean };
const NAMES: Record<string, string> = { stock_cellar: "lots", pilot_stock_bottles: "bottles", stock_balances: "versions" };
let others = 900_000;
function table(place: Place, name: string): Row[] {
  const grants = place.grants ?? [access(80)];
  // The other grants are new ones at every read, so a read that looks at them sees its access change.
  if (name === "scope_grants") return [...grants, ...elsewhere.map(other => access(others += 1, other))];
  const opens = (g: Row) => g.revoked_at === null && (g.scope_kind === "personal" ? g.can_manage_collection : g.can_view_catalog && (g.scope_kind === "business_all" || g.venue_id === scope.venueId));
  if (!grants.some(opens)) return [];
  if (name === "stock_cellar") return place.lots.filter(l => l.package_count !== 0); // Like the view, a lot with none left is not there.
  if (name === "pilot_stock_bottles") return place.bottles ?? [];
  if (name === "pilot_wine_fact_assertions") return place.facts ?? [];
  if (name !== "stock_balances") throw new Error(`Nothing reads ${name}`);
  return [...place.lots.map(l => balance(l.lot_id, 70, "available_sealed", l.posting_version, l.package_id)),
    ...place.volume ? [balance(place.lots[0].lot_id, 71, "opened_volume", place.volume)] : [], ...place.ledger?.() ?? []];
}
/**
 * One place with one stock at a time. A hook changes it just before or just after a named read, as another person would.
 * It answers as the database does: every filter, join, order and cursor it is sent decides which rows come back.
 */
function db(place: Place, { before = {}, after = {} }: Hooks = {}, pageSize = 1000) {
  const reads: Record<string, number> = {}, rowsRead: Record<string, number> = {}, asked: string[][] = [];
  const client = { from: (name: string) => {
    let columns = "", first = true; const keys: string[] = [], filters: ((row: Row) => boolean)[] = [];
    /** A filter on a joined table drops the row only through inner joins. Without them the row stays, and only the joined part is empty. */
    const where = (column: string, test: (value: unknown) => boolean) => {
      const path = column.split("."), field = path.pop()!, inner = path.every(part => columns.includes(`${part}:`) && new RegExp(`\\b${part}:\\w+!inner`).test(columns));
      filters.push(row => { const holder = path.reduce<Row | undefined>((r, part) => r?.[part] as Row | undefined, row); return !inner || holder !== undefined && test(holder[field]); });
      return q;
    };
    const beyond = (key: string, value: string) => { first = false; return where(key, v => String(v) > value); };
    const q = {
      select: (value: string) => { columns = value; return q; }, range: () => q, order: (key: string) => { keys.push(key); return q; },
      eq: (column: string, value: unknown) => where(column, v => v === value), is: (column: string, value: null) => where(column, v => v === value),
      in: (column: string, values: string[]) => { if (column === "package_id") asked.push(values); return where(column, v => values.includes(String(v))); },
      gt: (column: string, value: string | number) => typeof value === "number" ? where(column, v => Number(v) > value) : beyond(column, value),
      or: (filter: string) => {
        const venue = /^scope_kind\.eq\.business_all,and\(scope_kind\.eq\.venue,venue_id\.eq\.([\w-]+)\)$/.exec(filter)?.[1];
        if (venue) { filters.push(row => row.scope_kind === "business_all" || row.scope_kind === "venue" && row.venue_id === venue); return q; }
        const [, key, value, second, secondValue] = /^(\w+)\.gt\.([\w-]+),and\(\1\.eq\.\2,(\w+)\.gt\.([\w-]+)\)$/.exec(filter)!;
        first = false; filters.push(row => String(row[key]) > value || row[key] === value && String(row[second]) > secondValue); return q;
      },
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => (async () => {
        if (first) reads[name] = (reads[name] ?? 0) + 1; else if (name === "pilot_wine_fact_assertions") asked.pop();
        const read = `${NAMES[name] ?? name} ${reads[name]}${first ? "" : " page 2"}`;
        await before[read]?.();
        const order = (a: Row, b: Row) => { for (const key of keys) if (a[key] !== b[key]) return String(a[key]) < String(b[key]) ? -1 : 1; return 0; };
        const data = table(place, name).filter(row => filters.every(passes => passes(row))).sort(order).slice(0, pageSize);
        after[read]?.();
        if (name === "scope_grants" && place.grantsFail) return { data: null, error: { message: "no answer" } };
        // Rows nobody asked an order for come in any order.
        if (keys.length === 0 && reads[name] % 2) data.reverse();
        rowsRead[name] = (rowsRead[name] ?? 0) + data.length;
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

describe.each([["the whole list", undefined, {}], ["one wine", id(5), {}], ["the count of one wine", id(5), { withFacts: false }]] as const)("access while the stock is read, for %s", (_name, only, how) => {
  const holding = { ...open(21), remaining_ml: 100 };
  /** Three sealed, one open. */
  const stocked = (grants?: Row[]): Place => ({ lots: [lot(20, 3)], bottles: [holding], volume: 1, facts: [fact(60)], grants });
  const read = (place: Place, hooks?: Hooks, pageSize?: number) => readAdviceCandidates(db(place, hooks, pageSize).client, scope, only, how);
  const all = [{ sealedPackages: 3, openBottles: 1 }];
  const leave = (place: Place) => () => { place.grants = [access(80, ended)]; };

  it.each([["this venue", access(80)], ["every venue", access(80, everyVenue)]])("reads it with access to %s", async (_where, grant) => {
    expect(await read(stocked([grant]))).toMatchObject(all);
  });
  it("reads it with two kinds of access at once", async () => {
    expect(await read(stocked([access(81), access(80, everyVenue)]))).toMatchObject(all);
  });
  it("refuses, and shows no empty stock, without access to this venue", async () => {
    await expect(read(stocked([]))).rejects.toBeInstanceOf(DiscoverAccessError);
  });
  it.each(["lots 1", "bottles 1", "bottles 1 page 2", "versions 2", "versions 2 page 2"])("refuses when access ends after %s", async (when) => {
    const place = stocked();
    await expect(read(place, { after: { [when]: leave(place) } }, 1)).rejects.toBeInstanceOf(DiscoverAccessError);
  });
  it("refuses when access was there only for a moment", async () => {
    const place = stocked([]);
    await expect(read(place, { before: { "lots 1": () => { place.grants = [access(81)]; } }, after: { "lots 1": () => { place.grants = []; } } })).rejects.toBeInstanceOf(DiscoverAccessError);
  });
  it("reads again when access was away for a moment", async () => {
    const place = stocked();
    expect(await read(place, { after: { "lots 1": leave(place), "bottles 1": () => { place.grants = [access(80, ended), access(81)]; } } })).toMatchObject(all);
  });
  it("doesn't take grants it can't read for access that ended", async () => {
    await expect(read({ ...stocked(), grantsFail: true })).rejects.toThrow("advice_read_unavailable");
  });
});

describe("access while the recorded facts are read", () => {
  const facts = "pilot_wine_fact_assertions 1";
  it.each(["before", "after"] as const)("refuses when access ends just %s them", async (when) => {
    const place: Place = { lots: [lot(20, 3)], facts: [fact(60)] };
    await expect(readAdviceCandidates(db(place, { [when]: { [facts]: () => { place.grants = [access(80, ended)]; } } }).client, scope)).rejects.toBeInstanceOf(DiscoverAccessError);
  });
  it("shows no wine without its facts when access was away for a moment", async () => {
    const place: Place = { lots: [lot(20, 3)], facts: [fact(60)] };
    const { client } = db(place, { before: { [facts]: () => { place.grants = []; } }, after: { [facts]: () => { place.grants = [access(81)]; } } });
    await expect(readAdviceCandidates(client, scope)).rejects.toThrow("advice_stock_changing");
  });
});

describe("which versions are compared", () => {
  const still: Place = { lots: [lot(20, 1)] };
  // Each of these moves at every read, so one that is compared never settles.
  it.each([
    ["wine already poured", (n: number) => balance(id(20), 72, "consumption", n), scope, undefined],
    ["another venue", (n: number) => balance(id(20), 73, "opened_volume", n, id(5), id(98)), scope, undefined],
    ["a personal collection", (n: number) => balance(id(20), 73, "opened_volume", n, id(5), null), scope, undefined],
    ["another business", (n: number) => balance(id(20), 73, "opened_volume", n, id(5), scope.venueId, id(99)), scope, undefined],
    ["another wine, when one wine is checked", (n: number) => balance(id(24), 71, "opened_volume", n, id(6)), scope, id(5)],
    ["a venue, when a personal collection is read", (n: number) => balance(id(20), 73, "opened_volume", n), { ...scope, venueId: null }, undefined],
  ] as const)("does not wait for %s", async (_name, busy, where, only) => {
    let n = 0;
    const { client } = db({ lots: [{ ...lot(20, 1), venue_id: where.venueId }], ledger: () => [busy(n += 1)], grants: where.venueId === null ? [access(80, own)] : undefined }, {}, 1);
    expect(await readAdviceCandidates(client, where, only)).toMatchObject([{ sealedPackages: 1 }]);
  });
  it("waits for a personal collection's own changes", async () => {
    let n = 0;
    const { client } = db({ lots: [], ledger: () => [balance(id(20), 71, "opened_volume", n += 1, id(5), null)], grants: [access(80, own)] });
    await expect(readAdviceCandidates(client, { ...scope, venueId: null })).rejects.toThrow("advice_stock_changing");
  });
  it("waits for opened bottles that move without the sealed count or the wine left", async () => {
    let n = 0;
    await expect(readAdviceCandidates(db({ ...still, ledger: () => [balance(id(20), 74, "opened_packages", n += 1)] }).client, scope)).rejects.toThrow("advice_stock_changing");
  });
  it("doesn't take access to a venue for access to a personal collection", async () => {
    await expect(readAdviceCandidates(db({ lots: [{ ...lot(20, 1), venue_id: null }], grants: [access(80), access(81, everyVenue)] }).client, { ...scope, venueId: null })).rejects.toBeInstanceOf(DiscoverAccessError);
  });
  it("has a limit of its own for lots that ever held stock, which finished ones use up too", async () => {
    // A known limit: the ledger keeps a balance for good, so a venue with a very long history is told it has too much to read.
    const past = (count: number) => () => Array.from({ length: count }, (_, i) => balance(id(100_000 + i), 70, "available_sealed", 2));
    expect(await readAdviceCandidates(db({ ...still, ledger: past(29_999) }).client, scope)).toMatchObject([{ sealedPackages: 1 }]);
    await expect(readAdviceCandidates(db({ ...still, ledger: past(30_000) }).client, scope)).rejects.toBeInstanceOf(DiscoverTooLargeError);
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
    const large = db({ lots: Array.from({ length: 5000 }, (_, i) => lot(10_000 + i, 1, identity(20_000 + i))), facts: Array.from({ length: 50_000 }, (_, i) => fact(100_000 + i, id(20_000 + i % 5000))) });
    await expect(readAdviceCandidates(large.client, scope)).rejects.toBeInstanceOf(DiscoverTooLargeError);
    expect(large.rowsRead.pilot_wine_fact_assertions).toBeLessThan(20_001);
  });
  it("says so when there are too many wines or facts, instead of failing without a reason", async () => {
    const many = Array.from({ length: 5001 }, (_, i) => lot(2000 + i, 1, identity(10_000 + i)));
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
