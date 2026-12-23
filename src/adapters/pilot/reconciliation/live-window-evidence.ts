import type { CustodyScope } from "@/domains/custody/contract";
import { micros } from "@/domains/pilot/reconciliation/contract";
import { chunked, inTurns, tillNumberLists } from "../pos-window-read";
import type { ReceivingDb } from "../receiving-catalog";
import { instantOf, parseInstant, tillKey } from "./live-window-assemble";
import { countRows, type CountedRead, type ReadQuery } from "./live-window-complete-read";
import { EVENT_COLUMNS, MAX_ROWS_PER_STRETCH, readReferencedEvents, readScopedByValues, readScopedPages, refuseRead } from "./live-window-read-pages";
import {
  eventRowSchema,
  linkRowSchema,
  observationRowSchema,
  ReconciliationReadError,
  type PhysicalEventRow,
  type PosLinkRow,
  type PosObservationRow,
  type RawLiveWindowData,
} from "./live-window-schemas";

const OBSERVATIONS = "pilot_pos_observations";
const OBSERVATION_COLUMNS = "id,owner_tenant_id,venue_id,package_id,source_system,source_event_id,source_revision,quantity_ml,"
  + "financial_status,occurred_at,recorded_at,source_ref,provenance";
const LINKS = "pilot_pos_links";
const LINK_COLUMNS = "id,owner_tenant_id,venue_id,observation_id,physical_event_id,linked_at";

/**
 * How long before its opening count a glass given back in a window may have been sold. An older
 * sale is not read. A refund that finds no sale is then unclear: its gap stays unexplained, and
 * is not offered as a swap of two vintages, because the older sale could be its real cause.
 */
const RETURN_DAYS = 7;
const RETURN_MICROS = BigInt(RETURN_DAYS * 86_400) * BigInt(1_000_000);
const at = (value: string) => micros(parseInstant(value));

/** Two counts that some wine is compared between. */
export type Span = { opening: bigint; closing: bigint };
/** The oldest sale that a void or refund in this window may give back. */
export const returnsFloor = ({ opening }: Span) => opening - RETURN_MICROS;

/**
 * The sales, voids and refunds one window looks at: its own, and for a wine with a void or refund
 * inside, the earlier ones from `floor` on, because one of them may be what was given back.
 */
function lookedAt(observations: readonly PosObservationRow[], { opening, closing }: Span, floor: bigint) {
  const inside = (row: PosObservationRow) => at(row.occurred_at) >= opening && at(row.occurred_at) <= closing;
  const returning = new Set(observations.filter((row) => row.financial_status !== "sale" && inside(row)).map((row) => row.package_id));
  return (row: PosObservationRow) => inside(row)
    || (returning.has(row.package_id) && at(row.occurred_at) >= floor && at(row.occurred_at) <= closing);
}

const between = (from: string, through: string) => (query: ReadQuery) => query.gte("occurred_at", from).lte("occurred_at", through);

/** Sales, voids and refunds from one instant to another, both included. */
export function fetchObservationsBetween(
  client: ReceivingDb, scope: CustodyScope, from: string, through: string, maxRows?: number,
): Promise<PosObservationRow[]> {
  return readScopedPages(client, OBSERVATIONS, OBSERVATION_COLUMNS, "id", observationRowSchema, scope, {
    narrow: between(from, through), maxRows,
  });
}

/** The question how many rows `fetchObservationsBetween` would read now. */
export const countObservationsBetween = (client: ReceivingDb, scope: CustodyScope, from: string, through: string): CountedRead => ({
  client, table: OBSERVATIONS, columns: "id", refuse: refuseRead,
  narrow: (query) => between(from, through)(query.eq("owner_tenant_id", scope.tenantId).eq("venue_id", scope.venueId)),
});

/** Sales, voids and refunds from before the days already read. */
type EarlierSales = { sales: PosObservationRow[]; returnsFrom: string; /** How many of them there are now. */ recount: () => Promise<number> };

/**
 * Sales from before the days already read, only of wines with a void or refund in a window that
 * looks back that far. Too many to read: none, and the days already read are all there is.
 */
async function readReturnableSales(
  client: ReceivingDb, scope: CustodyScope, observations: readonly PosObservationRow[], readFrom: string, spans: readonly Span[],
): Promise<EarlierSales> {
  const none = { sales: [], returnsFrom: readFrom, recount: async () => 0 };
  const from = at(readFrom);
  const reaching = spans.filter((span) => returnsFloor(span) < from);
  if (reaching.length === 0) return none;
  const oldest = reaching.map(returnsFloor).reduce((a, b) => (a < b ? a : b));
  const returned = observations.filter((row) => row.financial_status !== "sale"
    && reaching.some((span) => at(row.occurred_at) >= span.opening && at(row.occurred_at) <= span.closing)).map((row) => row.package_id);
  const returnsFrom = instantOf(oldest);
  const earlier = (query: ReadQuery) => query.gte("occurred_at", returnsFrom).lt("occurred_at", readFrom);
  const recount = async () => (await inTurns(chunked([...new Set(returned)].sort()).map((wines) => async () => [await countRows({
    client, table: OBSERVATIONS, columns: "id", refuse: refuseRead,
    narrow: (query) => earlier(query.eq("owner_tenant_id", scope.tenantId).eq("venue_id", scope.venueId).in("package_id", wines)),
  })]))).reduce((sum, count) => sum + count, 0);
  try {
    const sales = await readScopedByValues(
      client, OBSERVATIONS, OBSERVATION_COLUMNS, observationRowSchema, scope, "package_id", returned, earlier,
    );
    return { sales, returnsFrom, recount };
  } catch (error) {
    if (!(error instanceof ReconciliationReadError) || error.code !== "reconciliation_limit_exceeded") throw error;
    return none;
  }
}

async function readTillVersions(client: ReceivingDb, scope: CustodyScope, sales: readonly PosObservationRow[]) {
  const keys = new Set(sales.map(tillKey));
  const numbers = [...new Set(sales.map((row) => row.source_event_id))].sort();
  const rows = await inTurns(tillNumberLists(numbers).map((list) => () =>
    readScopedPages(client, OBSERVATIONS, OBSERVATION_COLUMNS, "id", observationRowSchema, scope, {
      narrow: (query) => query.filter("source_event_id", "in", list),
    })));
  return rows.filter((row) => keys.has(tillKey(row)));
}

export type EvidenceBase = Pick<RawLiveWindowData, "events" | "observations" | "comps">;
export type RelatedEvidence = Pick<RawLiveWindowData, "events" | "observations" | "links" | "returnsFrom"> & {
  /** Refuses the read when a sale or refund was saved since for the earlier days that refunds look back to. */
  assertEarlierSales: () => Promise<void>;
};

/**
 * Adds to the rows between the oldest and the newest count every record that the compared windows
 * depend on, whatever its date: other versions of the same till record, matches with both their ends, originals of
 * undos and comps, and the undo of each matched pour. Without them a pour taken back would still
 * explain a gap, and a refund could use a sale that was matched or disputed. The days read to
 * find each wine's counts can be many more than the days compared, so only those are asked about.
 */
export async function readRelatedEvidence(
  client: ReceivingDb, scope: CustodyScope, base: EvidenceBase, readFrom: string, spans: readonly Span[],
): Promise<RelatedEvidence> {
  const events = new Map(base.events.map((row) => [row.id, row]));
  const observations = new Map(base.observations.map((row) => [row.id, row]));
  const links = new Map<string, PosLinkRow>();
  let returnsFrom = readFrom;
  let assertEarlierSales = async () => {};
  if (spans.length > 0) {
    const prior = await readReturnableSales(client, scope, base.observations, readFrom, spans);
    returnsFrom = prior.returnsFrom;
    assertEarlierSales = async () => { if (await prior.recount() !== prior.sales.length) throw refuseRead("changed"); };
    for (const row of prior.sales) observations.set(row.id, row);
    const all = [...observations.values()];
    const tests = spans.map((span) => lookedAt(all, span, returnsFloor(span)));
    const needed = new Map(all.filter((row) => tests.some((test) => test(row))).map((row) => [row.id, row]));
    for (const row of await readTillVersions(client, scope, [...needed.values()])) {
      observations.set(row.id, row);
      needed.set(row.id, row);
    }
    const inSpan = (value: string) => spans.some((span) => at(value) >= span.opening && at(value) <= span.closing);
    const first = instantOf(spans.map((span) => span.opening).reduce((a, b) => (a < b ? a : b)));
    const last = instantOf(spans.map((span) => span.closing).reduce((a, b) => (a > b ? a : b)));
    const linksOf = (column: "observation_id" | "physical_event_id", ids: readonly string[]) =>
      readScopedByValues(client, LINKS, LINK_COLUMNS, linkRowSchema, scope, column, ids);
    const found = await Promise.all([
      linksOf("observation_id", [...needed.values()].flatMap((row) => (row.financial_status === "sale" ? [row.id] : []))),
      linksOf("physical_event_id", base.events.flatMap((row) => (row.event_kind === "pour" && inSpan(row.occurred_at) ? [row.id] : []))),
      readScopedPages(client, LINKS, LINK_COLUMNS, "id", linkRowSchema, scope, {
        narrow: (query) => query.gte("linked_at", first).lte("linked_at", last), maxRows: MAX_ROWS_PER_STRETCH,
      }),
    ]);
    for (const row of found.flat()) links.set(row.id, row);
    const missing = [...new Set([...links.values()].map((row) => row.observation_id))].filter((id) => !observations.has(id));
    for (const row of await readScopedByValues(
      client, OBSERVATIONS, OBSERVATION_COLUMNS, observationRowSchema, scope, "id", missing,
    )) observations.set(row.id, row);
    // A matched sale from other days explains a pour only while its own record is undisputed.
    const matched = [...new Set([...links.values()].map((row) => row.observation_id))]
      .flatMap((id) => (needed.has(id) ? [] : observations.get(id) ?? []));
    for (const row of await readTillVersions(client, scope, matched)) observations.set(row.id, row);
  }
  const matchedPours = [...links.values()].map((row) => row.physical_event_id);
  const originals = new Set([
    ...base.events.flatMap((row) => (row.event_kind === "undo" && row.reverses_event_id ? [row.reverses_event_id] : [])),
    ...matchedPours,
    ...base.comps.map((row) => row.pour_event_id),
  ]);
  const [referenced, undos] = await Promise.all([
    readReferencedEvents(client, scope, [...originals].filter((id) => !events.has(id))),
    readScopedByValues(client, "physical_stock_events", EVENT_COLUMNS, eventRowSchema, scope, "reverses_event_id", matchedPours),
  ]);
  for (const row of [...referenced, ...undos]) events.set(row.id, row);
  return { events: [...events.values()], observations: [...observations.values()], links: [...links.values()], returnsFrom, assertEarlierSales };
}

/**
 * One window's rows: those inside it, and the outside records they depend on. A wine with a void
 * or refund inside also brings its earlier sales and returns from `floor` on. A match with an end that was not read is refused, never left out.
 */
export function rowsForWindow(raw: RawLiveWindowData, opening: bigint, cutoff: bigint, floor: bigint) {
  const inside = (value: string) => at(value) >= opening && at(value) <= cutoff;
  const observationById = new Map(raw.observations.map((row) => [row.id, row]));
  const eventById = new Map(raw.events.map((row) => [row.id, row]));

  const compared = lookedAt(raw.observations, { opening, closing: cutoff }, floor);
  const links = raw.links.filter((link) => {
    const sale = observationById.get(link.observation_id);
    const pour = eventById.get(link.physical_event_id);
    if (!sale || !pour) throw new ReconciliationReadError("reconciliation_read_unavailable", "link_end_missing");
    return inside(link.linked_at) || inside(pour.occurred_at) || compared(sale);
  });
  const matchedSales = new Set(links.map((link) => link.observation_id));
  const tills = new Set(raw.observations.filter((row) => compared(row) || matchedSales.has(row.id)).map(tillKey));
  const observations = raw.observations.filter((row) => tills.has(tillKey(row)));

  const comps = raw.comps.filter((row) => inside(row.recorded_at));
  const kept = new Set([
    ...comps.map((row) => row.pour_event_id),
    ...links.map((link) => link.physical_event_id),
  ]);
  for (const row of raw.events) {
    if (!inside(row.occurred_at)) continue;
    kept.add(row.id);
    if (row.event_kind === "undo" && row.reverses_event_id) kept.add(row.reverses_event_id);
  }
  const takesBackKept = (row: PhysicalEventRow) =>
    row.event_kind === "undo" && row.reverses_event_id !== null && kept.has(row.reverses_event_id);
  return { comps, links, observations, events: raw.events.filter((row) => kept.has(row.id) || takesBackKept(row)) };
}
