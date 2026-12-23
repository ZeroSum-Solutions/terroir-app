import { z } from "zod";
import type { ReceivingDb } from "./receiving-catalog";
import { countRows, readComplete, type ReadQuery, type ReadRefusal } from "./reconciliation/live-window-complete-read";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import { posObservationSchema, type PosPeriod } from "@/domains/pilot/pos/contract";
import { POS_OVERLAP_HOURS } from "@/domains/pilot/pos/period";
import { posSourceFamily } from "@/domains/pilot/pos/mapping-source-family";

export const POS_WINDOW_DAYS = 45;
/** Fewer days are read, and said, when a very busy venue has more rows than one read may return. */
const NARROWER_DAYS = [POS_WINDOW_DAYS, 14, 4, 1];
const WINDOW_ROWS = 5_000;
const TOTAL_ROWS = 10_000;
const CHUNK_IDS = 100;
const CHUNK_TEXT = 4_000;
const PARALLEL = 6;
const DAY_MS = 86_400_000;
/** Sales and pours can be saved while they are read. This many tries to see the days stand still. */
const WINDOW_TRIES = 3;

const observationRow = z.object({
  id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, package_id: custodyId,
  source_system: posObservationSchema.shape.sourceSystem, source_event_id: z.string(), source_revision: z.string(),
  quantity_ml: z.number(), financial_status: posObservationSchema.shape.financialStatus,
  occurred_at: z.string(), recorded_at: z.string(), source_ref: z.string(), provenance: posObservationSchema.shape.provenance,
});
const linkRow = z.object({ id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, observation_id: custodyId, physical_event_id: custodyId, linked_at: z.string() });
const eventRow = z.object({
  id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, bottle_id: custodyId.nullable(), lot_id: custodyId,
  event_kind: z.string(), before_state: z.unknown(), after_state: z.unknown(), occurred_at: z.string(), reverses_event_id: custodyId.nullable(),
});
const compRow = z.object({ id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, pour_event_id: custodyId });
export type PosObservationRow = z.infer<typeof observationRow>;
export type PosLinkRow = z.infer<typeof linkRow>;
export type PosEventRow = z.infer<typeof eventRow>;

const OBSERVATIONS = { table: "pilot_pos_observations", columns: "id,owner_tenant_id,venue_id,package_id,source_system,source_event_id,source_revision,quantity_ml,financial_status,occurred_at,recorded_at,source_ref,provenance", row: observationRow };
const LINKS = { table: "pilot_pos_links", columns: "id,owner_tenant_id,venue_id,observation_id,physical_event_id,linked_at", row: linkRow };
const EVENTS = { table: "physical_stock_events", columns: "id,owner_tenant_id,venue_id,bottle_id,lot_id,event_kind,before_state,after_state,occurred_at,reverses_event_id", row: eventRow };
const COMPS = { table: "pilot_pour_comps", columns: "id,owner_tenant_id,venue_id,pour_event_id", row: compRow };

type Base = { id: string; owner_tenant_id: string; venue_id: string };
type Source<T extends Base> = { table: string; columns: string; row: z.ZodType<T> };

/** More rows than one read may return. Trying again can't help. */
export class PosWindowTooLarge extends Error {}
/** Records dated before the read began kept being saved during it. Trying again usually finds them still. */
export class PosWindowChanged extends Error {}
/** Found after the days were read, so the days can be read again here. */
class DaysChanged extends PosWindowChanged {}

const REFUSALS: Record<ReadRefusal, () => Error> = {
  unavailable: () => new Error("pos_read_unavailable"),
  too_many: () => new PosWindowTooLarge("pos_read_unavailable"),
  cursor: () => new Error("pos_cursor_invalid"),
  changed: () => new PosWindowChanged("pos_read_unavailable"),
};

const ofVenue = (scope: CustodyScope, narrow: (query: ReadQuery) => ReadQuery) => (query: ReadQuery) =>
  narrow(query.eq("owner_tenant_id", scope.tenantId).eq("venue_id", scope.venueId));

/** Every matching row of the venue, or an error. Rows saved during the read are counted in. */
function readRows<T extends Base>(client: ReceivingDb, scope: CustodyScope, source: Source<T>, narrow: (query: ReadQuery) => ReadQuery, limit: number): Promise<T[]> {
  return readComplete({
    client, table: source.table, columns: source.columns, key: "id", keyOf: row => row.id, maxRows: limit,
    refuse: reason => REFUSALS[reason](),
    narrow: ofVenue(scope, narrow),
    parse: value => {
      const row = source.row.parse(value);
      if (row.owner_tenant_id !== scope.tenantId || row.venue_id !== scope.venueId) throw new Error("pos_scope_mismatch");
      return row;
    },
  });
}

export function chunked(values: readonly string[], size = CHUNK_IDS): string[][] {
  return Array.from({ length: Math.ceil(values.length / size) }, (_, n) => values.slice(n * size, (n + 1) * size));
}
export async function inTurns<T>(jobs: readonly (() => Promise<T[]>)[]): Promise<T[]> {
  const results: T[] = [];
  for (let n = 0; n < jobs.length; n += PARALLEL) for (const rows of await Promise.all(jobs.slice(n, n + PARALLEL).map(job => job()))) results.push(...rows);
  return results;
}
function readByIds<T extends Base>(client: ReceivingDb, scope: CustodyScope, source: Source<T>, column: string, ids: readonly string[]) {
  return inTurns(chunked(ids).map(chunk => () => readRows(client, scope, source, query => query.in(column, chunk), TOTAL_ROWS)));
}

/** A till number may hold a quote, comma or bracket, so every value is quoted and escaped. */
const quoted = (value: string) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
export function tillNumberLists(numbers: readonly string[]): string[] {
  const lists: string[][] = [];
  let size = 0;
  for (const value of numbers.map(quoted)) {
    const length = encodeURIComponent(value).length + 3;
    if (!lists.length || size + length > CHUNK_TEXT) { lists.push([]); size = 0; }
    lists[lists.length - 1].push(value);
    size += length;
  }
  return lists.map(list => `(${list.join(",")})`);
}
const tillKey = (row: PosObservationRow) => JSON.stringify([posSourceFamily(row.source_system), row.source_event_id]);

async function readWindow(client: ReceivingDb, scope: CustodyScope, until: string | null, now: Date, days: number) {
  const to = until ? new Date(until) : now;
  const from = new Date(to.getTime() - days * DAY_MS).toISOString();
  const within = (query: ReadQuery) => query.gte("occurred_at", from).lt("occurred_at", to.toISOString());
  const served = (dates: (query: ReadQuery) => ReadQuery) => (query: ReadQuery) => dates(query).in("event_kind", ["pour", "undo"]);
  const readDates = (dates: (query: ReadQuery) => ReadQuery) => Promise.all([
    readRows(client, scope, OBSERVATIONS, dates, WINDOW_ROWS),
    readRows(client, scope, EVENTS, served(dates), WINDOW_ROWS),
  ]);
  const [observations, events] = await readDates(within);
  /** Rows are only ever added, so the same number of them later proves that none was saved in between. */
  const assertUnchanged = async () => {
    const count = (table: string, narrow: (query: ReadQuery) => ReadQuery) =>
      countRows({ client, table, columns: "id", refuse: reason => REFUSALS[reason](), narrow: ofVenue(scope, narrow) });
    const [sales, pours] = await Promise.all([count(OBSERVATIONS.table, within), count(EVENTS.table, served(within))]);
    if (sales !== observations.length || pours !== events.length) throw new DaysChanged("pos_read_unavailable");
  };
  // The latest window also takes what is dated after the read began: service goes on, and this computer's
  // clock can be slow. Those rows are not counted again when the days are, or a busy venue could never open its
  // newest sales. Only more than one page of them, from a very slow clock, is counted as it is read. A glass rung up in these moments can so show before its pour; the next read has both.
  // A fast clock only means that rows saved in that many seconds are counted again, and the days read again.
  const [lateSales, lateEvents] = until ? [[], []] : await readDates(query => query.gte("occurred_at", to.toISOString()));
  const period: PosPeriod = { from, to: to.toISOString(), latest: !until, shortened: days !== POS_WINDOW_DAYS };
  return { observations: [...observations, ...lateSales], events: [...events, ...lateEvents], period, assertUnchanged };
}

/**
 * Sales and pours in a window, plus every older or newer record they depend on: other versions of
 * the same till number, matches, matched sales and pours, undos, and glasses given away. Without those, a matched or
 * undone record at the edge of the window would look open.
 */
async function readDays(client: ReceivingDb, scope: CustodyScope, until: string | null, now: Date, days: number) {
  const window = await readWindow(client, scope, until, now, days);
  const observations = new Map<string, PosObservationRow>(), pours = new Map<string, PosEventRow>(), links = new Map<string, PosLinkRow>();
  const undone = new Set<string>(), comped = new Set<string>(), askedTills = new Set<string>();
  let newSales = window.observations;
  let newPours = window.events.filter(event => event.event_kind === "pour");
  for (const event of window.events) if (event.event_kind === "undo" && event.reverses_event_id) undone.add(event.reverses_event_id);
  const inWindow = new Set(newPours.map(pour => pour.id));
  // An undo can reverse something other than a pour; only pours belong here.
  newPours = [...newPours, ...(await readByIds(client, scope, EVENTS, "id", [...undone].filter(id => !inWindow.has(id)))).filter(event => event.event_kind === "pour")];

  while (newSales.length || newPours.length) {
    for (const sale of newSales) observations.set(sale.id, sale);
    for (const pour of newPours) pours.set(pour.id, pour);
    const pourIds = newPours.map(pour => pour.id);
    const tills = new Set(newSales.map(tillKey).filter(key => !askedTills.has(key)));
    for (const key of tills) askedTills.add(key);
    const numbers = [...new Set(newSales.filter(sale => tills.has(tillKey(sale))).map(sale => sale.source_event_id))];
    const [versions, undos, pourLinks, comps] = await Promise.all([
      inTurns(tillNumberLists(numbers).map(list => () => readRows(client, scope, OBSERVATIONS, query => query.filter("source_event_id", "in", list), TOTAL_ROWS))),
      readByIds(client, scope, EVENTS, "reverses_event_id", pourIds),
      readByIds(client, scope, LINKS, "physical_event_id", pourIds),
      readByIds(client, scope, COMPS, "pour_event_id", pourIds),
    ]);
    for (const undo of undos) if (undo.event_kind === "undo" && undo.reverses_event_id) undone.add(undo.reverses_event_id);
    for (const comp of comps) {
      if (comped.has(comp.pour_event_id)) throw new Error("pos_comp_invalid");
      comped.add(comp.pour_event_id);
    }
    const newVersions = versions.filter(sale => tills.has(tillKey(sale)) && !observations.has(sale.id));
    for (const sale of newVersions) observations.set(sale.id, sale);
    const saleLinks = await readByIds(client, scope, LINKS, "observation_id", [...newSales, ...newVersions].map(sale => sale.id));
    for (const link of [...pourLinks, ...saleLinks]) links.set(link.id, link);

    const missingSales = [...new Set([...links.values()].map(link => link.observation_id))].filter(id => !observations.has(id));
    const missingPours = [...new Set([...links.values()].map(link => link.physical_event_id))].filter(id => !pours.has(id));
    [newSales, newPours] = await Promise.all([
      readByIds(client, scope, OBSERVATIONS, "id", missingSales),
      readByIds(client, scope, EVENTS, "id", missingPours),
    ]);
    // A match whose sale or pour cannot be read is refused, never dropped.
    if (newSales.length !== missingSales.length || newPours.length !== missingPours.length || newPours.some(event => event.event_kind !== "pour")) throw new Error("pos_link_invalid");
    if (observations.size + newSales.length > TOTAL_ROWS || pours.size + newPours.length > TOTAL_ROWS || links.size > TOTAL_ROWS) throw new PosWindowTooLarge("pos_read_unavailable");
  }
  // A sale and its pour, or a pour and its undo, may be saved on either side of the first read.
  await window.assertUnchanged();
  return { period: window.period, observations: [...observations.values()], pours: [...pours.values()], links: [...links.values()], undone, comped };
}

async function readSteadyDays(...days: Parameters<typeof readDays>) {
  for (let tries = 1; ; tries += 1) {
    try { return await readDays(...days); } catch (error) { if (!(error instanceof DaysChanged) || tries === WINDOW_TRIES) throw error; }
  }
}

/** The most days that fit in one read, counting the related records as well as the days' own. */
export async function readPosWindow(client: ReceivingDb, scope: CustodyScope, until: string | null, now: Date) {
  for (const days of NARROWER_DAYS) {
    try { return await readSteadyDays(client, scope, until, now, days); } catch (error) { if (!(error instanceof PosWindowTooLarge)) throw error; }
  }
  // The hours repeated from the newer dates may be what makes one day too much, and then no older day could ever be reached.
  if (until) {
    const cutOff = new Date(Date.parse(until) - POS_OVERLAP_HOURS * 3_600_000).toISOString();
    try {
      const read = await readSteadyDays(client, scope, cutOff, now, 1);
      return { ...read, period: { ...read.period, noOverlap: true as const } };
    } catch (error) { if (!(error instanceof PosWindowTooLarge)) throw error; }
  }
  throw new PosWindowTooLarge("pos_read_too_large");
}
