import { createHash } from "node:crypto";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import type { StockSnapshot, WineIdentity } from "@/domains/agents/tools/ports";

/**
 * A synthetic venue and a stand-in for the caller's client that answers both
 * stock reads from it: the full read (`pilot_stock_bottles` pages and
 * `stock_balances` pages, the way PostgREST would answer them under the row
 * policies) and the summary (`pilot_stock_summary`, modelled on migration
 * 0174's statement). The unseen-bottle count is answered too. Only the read
 * path differs between the two clients, so the tools' answers can be compared.
 */

export type Snapshot = { wine_id: string; package_id: string; producer_name: string; wine_name: string;
  vintage_kind: "unknown" | "non_vintage" | "year"; vintage_year: number | null; volume_ml: number };
export type Place = { id: string; label: string; active: boolean };
export type Lot = { id: string; identity: Snapshot };
export type Balance = { lotId: string; accountId: string; placeId: string; quantity: number; postingVersion: number; accountActive: boolean };
export type Bottle = { id: string; lotId: string; placeId: string; status: "sealed" | "open" | "closed"; remainingMl: number;
  retired: boolean; stateVersion: number };
export type Venue = { businessId: string; venueId: string; places: Place[]; lots: Lot[]; balances: Balance[]; bottles: Bottle[] };

/** A small seeded generator: the same seed gives the same venue. */
export function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const hex = (n: number) => Array.from({ length: n }, () => "0123456789abcdef"[int(16)]).join("");
  return { next, int, uuid: () => `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}` };
}

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Two wines with one package each and one wine in two bottle sizes. */
export function packages(): Snapshot[] {
  const wine = (n: number, packageN: number, volume: number): Snapshot => ({ wine_id: ID(100 + n), package_id: ID(200 + packageN),
    producer_name: `Producer ${n}`, wine_name: `Cuvee ${n}`, vintage_kind: "year", vintage_year: 2019 + n, volume_ml: volume });
  return [wine(1, 1, 750), wine(2, 2, 750), wine(3, 3, 750), wine(3, 4, 1500)];
}

export type VenueShape = { places?: number; inactivePlace?: boolean; lotsPerPackage?: number; drift?: boolean };

/**
 * Several places (the last one switched off), lots of every package at a few
 * places, sealed, open, closed and retired bottles. With `drift`, a sealed group
 * can outgrow its lot's balance and an open bottle can sit where its lot has
 * none: the two states the stock tools refuse.
 */
export function generateVenue(seed: number, shape: VenueShape = {}): Venue {
  const r = random(seed);
  const placeCount = shape.places ?? 4;
  const places = Array.from({ length: placeCount }, (_, i): Place => ({ id: r.uuid(), label: `Rack ${i + 1}`,
    active: !(shape.inactivePlace ?? true) || i < placeCount - 1 }));
  const venue: Venue = { businessId: ID(1), venueId: ID(2), places, lots: [], balances: [], bottles: [] };
  for (const identity of packages()) {
    for (let n = 0; n < (shape.lotsPerPackage ?? 2); n++) {
      const lot: Lot = { id: r.uuid(), identity };
      venue.lots.push(lot);
      for (const place of places) {
        if (r.next() < 0.4) continue;
        const quantity = r.int(5);
        venue.balances.push({ lotId: lot.id, accountId: r.uuid(), placeId: place.id, quantity, postingVersion: 1 + r.int(9),
          accountActive: r.next() > 0.05 });
        const sealed = shape.drift && r.next() < 0.15 ? quantity + 1 + r.int(2) : r.int(quantity + 1);
        for (let b = 0; b < sealed; b++) venue.bottles.push(bottleOf(r, lot, place.id, "sealed"));
        for (let b = r.int(3); b > 0; b--) venue.bottles.push(bottleOf(r, lot, place.id, "open"));
        for (let b = r.int(2); b > 0; b--) venue.bottles.push(bottleOf(r, lot, place.id, "closed"));
      }
      // An open bottle at a place where this lot has no balance: only with drift.
      if (shape.drift && r.next() < 0.1) venue.bottles.push(bottleOf(r, lot, places[r.int(places.length)].id, "open"));
    }
  }
  return venue;
}

const snapshotOf = (wine: WineIdentity): Snapshot => ({ wine_id: wine.wineId, package_id: wine.packageId,
  producer_name: wine.producerName, wine_name: wine.wineName, vintage_kind: wine.vintageKind, vintage_year: wine.vintageYear,
  volume_ml: wine.volumeMl });

/**
 * The venue behind a tool fixture's snapshot (the eval world): one balance per
 * lot row, one bottle per bottle row, every place active, so both reads start
 * from the same records the evals answer from.
 */
export function venueFromSnapshot(stock: Partial<Pick<StockSnapshot, "lots" | "bottles">>, businessId: string, venueId: string): Venue {
  const snapshot = { lots: stock.lots ?? [], bottles: stock.bottles ?? [] };
  const places = new Map<string, Place>();
  const lots = new Map<string, Lot>();
  for (const row of [...snapshot.lots, ...snapshot.bottles]) {
    places.set(row.locationId, { id: row.locationId, label: row.locationLabel, active: true });
    if (!lots.has(row.lotId)) lots.set(row.lotId, { id: row.lotId, identity: snapshotOf(row.identity) });
  }
  return { businessId, venueId, places: [...places.values()], lots: [...lots.values()],
    balances: snapshot.lots.map((row, n) => ({ lotId: row.lotId, accountId: ID(9000 + n), placeId: row.locationId,
      quantity: row.packageCount, postingVersion: 1, accountActive: true })),
    bottles: snapshot.bottles.map((row) => ({ id: row.bottleId, lotId: row.lotId, placeId: row.locationId, status: row.status,
      remainingMl: row.remainingMl, retired: false, stateVersion: 1 })) };
}

function bottleOf(r: ReturnType<typeof random>, lot: Lot, placeId: string, status: Bottle["status"]): Bottle {
  const capacity = lot.identity.volume_ml;
  const remainingMl = status === "sealed" ? capacity : status === "closed" ? 0 : 1 + r.int(capacity);
  return { id: r.uuid(), lotId: lot.id, placeId, status, remainingMl, retired: r.next() < 0.08, stateVersion: 1 + r.int(5) };
}

const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function context(venue: Venue) {
  const place = new Map(venue.places.map((p) => [p.id, p]));
  const lot = new Map(venue.lots.map((l) => [l.id, l]));
  const active = (placeId: string) => place.get(placeId)?.active === true;
  const bottleRow = (b: Bottle) => {
    const { identity } = lot.get(b.lotId)!;
    return { bottle_id: b.id, owner_tenant_id: venue.businessId, venue_id: venue.venueId, lot_id: b.lotId, wine_id: identity.wine_id,
      package_id: identity.package_id, captured_capacity_ml: identity.volume_ml, remaining_ml: b.remainingMl,
      state_version: b.stateVersion, status: b.status, custody_location_id: b.placeId, location_label: place.get(b.placeId)!.label,
      identity_snapshot: identity };
  };
  const visibleBottles = venue.bottles.filter((b) => !b.retired && active(b.placeId)).sort((a, b) => byKey(a.id, b.id));
  const visibleBalances = venue.balances.filter((b) => b.accountActive && active(b.placeId) && b.quantity >= 0)
    .sort((a, b) => byKey(`${a.lotId}:${a.accountId}`, `${b.lotId}:${b.accountId}`));
  return { place, lot, bottleRow, visibleBottles, visibleBalances };
}

/** The view rows the full reader pages through. */
export function viewRows(venue: Venue) {
  const { bottleRow, visibleBottles } = context(venue);
  return visibleBottles.map(bottleRow);
}

/** `opened_packages` as the ledger keeps it (0154): unretired open and closed bottles of a lot at a place. */
function openedBalances(venue: Venue): Balance[] {
  const opened = new Map<string, Balance>();
  for (const b of venue.bottles) {
    if (b.retired || b.status === "sealed") continue;
    const key = `${b.lotId}:${b.placeId}`;
    const found = opened.get(key);
    if (found) found.quantity += 1;
    else opened.set(key, { lotId: b.lotId, placeId: b.placeId, quantity: 1, postingVersion: 1, accountActive: true,
      // A stable id of its own, apart from the lot's sealed account there.
      accountId: createHash("md5").update(key).digest("hex").replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-4$3-8$4-$5") });
  }
  return [...opened.values()];
}

/** The embedded balance rows the full reader pages through, sealed only or with the opened ones it counts finished bottles from. */
export function balanceRows(venue: Venue, kinds: readonly string[] = ["available_sealed"]) {
  const { place, lot, visibleBalances } = context(venue);
  const opened = kinds.includes("opened_packages") ? context({ ...venue, balances: openedBalances(venue) }).visibleBalances : [];
  const rows = [...visibleBalances.map((b) => ({ ...b, kind: "available_sealed" })), ...opened.map((b) => ({ ...b, kind: "opened_packages" }))]
    .sort((a, b) => byKey(`${a.lotId}:${a.accountId}`, `${b.lotId}:${b.accountId}`));
  return rows.map((b) => {
    const { identity } = lot.get(b.lotId)!;
    const p = place.get(b.placeId)!;
    const owner = venue.businessId;
    return { owner_tenant_id: owner, lot_id: b.lotId, account_id: b.accountId, unit_kind: "package", quantity: b.quantity,
      posting_version: b.postingVersion,
      account: { id: b.accountId, owner_tenant_id: owner, custody_location_id: p.id, kind: b.kind, unit_kind: "package",
        active: true, location: { id: p.id, tenant_id: owner, venue_id: venue.venueId, name: p.label, active: true } },
      lot: { id: b.lotId, owner_tenant_id: owner, package_id: identity.package_id, package_volume_ml: identity.volume_ml,
        disposition: { id: ID(700), owner_tenant_id: owner, receipt_line_id: ID(701),
          line: { id: ID(701), owner_tenant_id: owner, venue_id: venue.venueId, received_package_id: identity.package_id,
            package_volume_ml: identity.volume_ml, identity_snapshot: identity, receipt_id: ID(702),
            receipt: { id: ID(702), owner_tenant_id: owner, venue_id: venue.venueId } } } } };
  });
}

type Entry = { key: string; version: string; payload: Record<string, unknown> };

/** Migration 0174's summary over the venue: balances, open bottles, and sealed and closed bottles grouped. */
export function summaryEntries(venue: Venue): Entry[] {
  const { place, lot, bottleRow, visibleBottles, visibleBalances } = context(venue);
  const entries: Entry[] = visibleBalances.map((b) => {
    const { identity } = lot.get(b.lotId)!;
    return { key: `1:${b.lotId}:${b.accountId}`, version: String(b.postingVersion), payload: { kind: "lot", lot_id: b.lotId,
      account_id: b.accountId, owner_tenant_id: venue.businessId, venue_id: venue.venueId, custody_location_id: b.placeId,
      location_label: place.get(b.placeId)!.label, package_count: b.quantity, package_volume_ml: identity.volume_ml,
      posting_version: String(b.postingVersion), lot_package_id: identity.package_id, line_package_id: identity.package_id,
      line_volume_ml: identity.volume_ml, identity_snapshot: identity } };
  });
  const groups = new Map<string, Bottle[]>();
  for (const b of visibleBottles) {
    if (b.status === "open") {
      entries.push({ key: `2:${b.id}`, version: String(b.stateVersion), payload: { kind: "open", ...bottleRow(b) } });
      continue;
    }
    const key = `3:${b.lotId}:${b.placeId}:${b.status}`;
    groups.set(key, [...(groups.get(key) ?? []), b]);
  }
  for (const [key, members] of groups) {
    const rep = members[0];
    entries.push({ key, version: `${members.length}/${members.reduce((sum, b) => sum + b.stateVersion, 0)}`,
      payload: { kind: "group", bottles: members.length, ...bottleRow(rep) } });
  }
  return entries.sort((a, b) => byKey(a.key, b.key));
}

/** One page as the function returns it. */
export function summaryPage(venue: Venue, after: string | null, limit: number) {
  const entries = summaryEntries(venue);
  const found = entries.filter((e) => after === null || e.key > after).slice(0, limit + 1);
  const shown = found.slice(0, limit);
  return { rows: shown.map((e): Record<string, unknown> & { key: string } => ({ ...e.payload, key: e.key })), next: found.length > limit ? shown[shown.length - 1].key : null,
    total: entries.length, fingerprint: createHash("sha256").update(entries.map((e) => `${e.key}=${e.version}`).join("|")).digest("hex") };
}

/** The live bottles as 0186 answers: every one a person may see, or only "more than the cap". */
export function liveAnswer(venue: Venue, cap: number) {
  const rows = viewRows(venue).filter((row) => row.status !== "closed");
  return rows.length > cap ? { count: cap + 1, rows: [] } : { count: rows.length, rows };
}

/** What the API answers when the database does not have the function, word for word. */
const missing = (fn: string, params: string) => ({ code: "PGRST202", hint: null,
  details: `Searched for the function public.${fn} with parameters ${params} or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache.`,
  message: `Could not find the function public.${fn}(${params}) in the schema cache` });
export const LIVE_BOTTLES_MISSING = missing("pilot_stock_live_bottles", "p_business_id, p_cap, p_venue_id");
export const SUMMARY_MISSING = missing("pilot_stock_summary", "p_after, p_business_id, p_limit, p_venue_id");
/** The answer for whichever stock function was called, on a database with neither. */
export const stockFunctionMissing = (fn: string) => (fn === "pilot_stock_summary" ? SUMMARY_MISSING : LIVE_BOTTLES_MISSING);

export type ClientOptions = {
  /** "missing": the function is not there, so the port falls back to the full read. */
  summary: "missing" | "present";
  /** The live bottle read (0186). "missing", the default: the reader pages the view instead. */
  live?: "missing" | "present";
  /** Called before each summary page or live bottle read, to change the venue between them. */
  beforePage?: (page: number) => void;
};

/** The caller's client over the venue. Records every rpc call. */
export function venueClient(venue: Venue, options: ClientOptions) {
  const rpcCalls: Record<string, unknown>[] = [];
  const answer = (table: string, calls: unknown[][]) => {
    const arg = (method: string, column?: string) => calls.find((c) => c[0] === method && (column === undefined || c[1] === column));
    if (table === "pilot_stock_bottles") {
      const after = arg("gt", "bottle_id")?.[2] as string | undefined;
      const statuses = arg("in", "status")?.[2] as string[] | undefined;
      const status = arg("eq", "status")?.[2] as string | undefined;
      const ids = arg("in", "bottle_id")?.[2] as string[] | undefined;
      return { data: viewRows(venue).filter((row) => (after === undefined || row.bottle_id > after) && (!statuses || statuses.includes(row.status))
        && (status === undefined || row.status === status) && (!ids || ids.includes(row.bottle_id))).slice(0, 1000), error: null };
    }
    if (table === "stock_balances") {
      const cursor = (arg("or")?.[1] as string | undefined)?.match(/^lot_id\.gt\.([0-9a-f-]+),and\(lot_id\.eq\.\1,account_id\.gt\.([0-9a-f-]+)\)$/);
      const after = cursor ? `${cursor[1]}:${cursor[2]}` : undefined;
      return { data: balanceRows(venue, arg("in", "account.kind")?.[2] as string[] | undefined).filter((row) => after === undefined || `${row.lot_id}:${row.account_id}` > after).slice(0, 1000),
        error: null };
    }
    if (table === "pilot_receipt_history") return { data: [], error: null };
    if (table === "scope_grants") return { data: [{ id: venue.venueId }], error: null };
    if (table === "physical_bottles" && arg("in", "lot_id")) {
      // Every lot that ever had a bottle has its first one, retired or not.
      const asked = arg("in", "lot_id")![2] as string[];
      return { data: asked.filter((lotId) => venue.bottles.some((b) => b.lotId === lotId)).map((lot_id) => ({ lot_id })), error: null };
    }
    if (table === "physical_bottles") {
      const wine = arg("eq", "wine_id")?.[2] as string | undefined;
      const seen = String(arg("not", "custody_location_id")?.[3] ?? "()").slice(1, -1).split(",").filter(Boolean);
      const lot = new Map(venue.lots.map((l) => [l.id, l]));
      const count = venue.bottles.filter((b) => !b.retired && b.status !== "closed" && !seen.includes(b.placeId)
        && (wine === undefined || lot.get(b.lotId)!.identity.wine_id === wine)).length;
      return { data: null, count, error: null };
    }
    return { data: null, error: { message: "unexpected table" } };
  };
  let pages = 0;
  const client = {
    from(table: string) {
      const calls: unknown[][] = [];
      const query: Record<string, unknown> = {};
      for (const method of ["select", "eq", "gte", "in", "not", "order", "range", "gt", "or", "is", "limit"]) {
        query[method] = (...args: unknown[]) => { calls.push([method, ...args]); return query; };
      }
      query.then = (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
        Promise.resolve().then(() => answer(table, calls)).then(resolve, reject);
      return query;
    },
    async rpc(fn: string, args: Record<string, unknown>) {
      rpcCalls.push({ fn, ...args });
      if (fn === "pilot_stock_live_bottles") {
        if (options.live !== "present") return { data: null, error: LIVE_BOTTLES_MISSING };
        options.beforePage?.(pages++);
        const inScope = args.p_business_id === venue.businessId && args.p_venue_id === venue.venueId;
        return { data: inScope ? liveAnswer(venue, args.p_cap as number) : { count: 0, rows: [] }, error: null };
      }
      if (fn !== "pilot_stock_summary" || options.summary === "missing") return { data: null, error: SUMMARY_MISSING };
      const limit = args.p_limit as number;
      if (args.p_business_id !== venue.businessId || args.p_venue_id !== venue.venueId) return { data: null, error: { code: "42501" } };
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) return { data: null, error: { code: "22023" } };
      options.beforePage?.(pages++);
      return { data: summaryPage(venue, (args.p_after as string | null) ?? null, limit), error: null };
    },
  };
  return { client: client as unknown as ReceivingDb, rpcCalls };
}
