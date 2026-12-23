import type { CustodyScope } from "@/domains/custody/contract";
import { micros } from "@/domains/pilot/reconciliation/contract";
import { inTurns, tillNumberLists } from "../pos-window-read";
import type { ReceivingDb } from "../receiving-catalog";
import { parseInstant, tillKey } from "./live-window-assemble";
import { EVENT_COLUMNS, readReferencedEvents, readScopedByValues, readScopedPages } from "./live-window-read-pages";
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
 * How long before the oldest count a returned glass may have been sold. A refund uses the newest
 * sale it can, so sales before this could only explain more of a gap, never change what is explained.
 */
const RETURN_DAYS = 7;
const DAY_MS = 86_400_000;

/** Sales, voids and refunds from one instant to another, both included. */
export function fetchObservationsBetween(
  client: ReceivingDb, scope: CustodyScope, from: string, through: string,
): Promise<PosObservationRow[]> {
  return readScopedPages(client, OBSERVATIONS, OBSERVATION_COLUMNS, "id", observationRowSchema, scope, {
    narrow: (query) => query.gte("occurred_at", from).lte("occurred_at", through),
  });
}

/** Sales from before the counts, only of wines with a void or refund since. Too many to read: none. */
async function readReturnableSales(
  client: ReceivingDb, scope: CustodyScope, observations: readonly PosObservationRow[], readFrom: string,
): Promise<{ sales: PosObservationRow[]; returnsFrom: string }> {
  const returned = observations.filter((row) => row.financial_status !== "sale").map((row) => row.package_id);
  const returnsFrom = parseInstant(new Date(Date.parse(readFrom) - RETURN_DAYS * DAY_MS).toISOString());
  try {
    const sales = await readScopedByValues(
      client, OBSERVATIONS, OBSERVATION_COLUMNS, observationRowSchema, scope, "package_id", returned,
      (query) => query.gte("occurred_at", returnsFrom).lt("occurred_at", readFrom),
    );
    return { sales, returnsFrom };
  } catch (error) {
    if (!(error instanceof ReconciliationReadError) || error.code !== "reconciliation_limit_exceeded") throw error;
    return { sales: [], returnsFrom: readFrom };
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
export type RelatedEvidence = Pick<RawLiveWindowData, "events" | "observations" | "links" | "returnsFrom">;

/**
 * Adds to the rows between the oldest and the newest count every record they depend on, whatever
 * its date: other versions of the same till record, matches with both their ends, originals of
 * undos and comps, and the undo of each matched pour. Without them a pour taken back would still
 * explain a gap, and a refund could use a sale that was matched or disputed.
 */
export async function readRelatedEvidence(
  client: ReceivingDb, scope: CustodyScope, base: EvidenceBase, readFrom: string, through: string, includePos: boolean,
): Promise<RelatedEvidence> {
  const events = new Map(base.events.map((row) => [row.id, row]));
  const observations = new Map(base.observations.map((row) => [row.id, row]));
  const links = new Map<string, PosLinkRow>();
  let returnsFrom = readFrom;
  if (includePos) {
    const prior = await readReturnableSales(client, scope, base.observations, readFrom);
    returnsFrom = prior.returnsFrom;
    for (const row of prior.sales) observations.set(row.id, row);
    for (const row of await readTillVersions(client, scope, [...observations.values()])) observations.set(row.id, row);
    const linksOf = (column: "observation_id" | "physical_event_id", ids: readonly string[]) =>
      readScopedByValues(client, LINKS, LINK_COLUMNS, linkRowSchema, scope, column, ids);
    const found = await Promise.all([
      linksOf("observation_id", [...observations.values()].flatMap((row) => (row.financial_status === "sale" ? [row.id] : []))),
      linksOf("physical_event_id", base.events.flatMap((row) => (row.event_kind === "pour" ? [row.id] : []))),
      readScopedPages(client, LINKS, LINK_COLUMNS, "id", linkRowSchema, scope, {
        narrow: (query) => query.gte("linked_at", readFrom).lte("linked_at", through),
      }),
    ]);
    for (const row of found.flat()) links.set(row.id, row);
    const missing = [...new Set([...links.values()].map((row) => row.observation_id))].filter((id) => !observations.has(id));
    for (const row of await readScopedByValues(
      client, OBSERVATIONS, OBSERVATION_COLUMNS, observationRowSchema, scope, "id", missing,
    )) observations.set(row.id, row);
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
  return { events: [...events.values()], observations: [...observations.values()], links: [...links.values()], returnsFrom };
}

/**
 * One window's rows: those inside it, and the outside records they depend on. A wine with a void
 * or refund inside also brings its earlier sales and returns, because one of them may be what was
 * given back. A match with an end that was not read is refused, never left out.
 */
export function rowsForWindow(raw: RawLiveWindowData, opening: bigint, cutoff: bigint) {
  const at = (value: string) => micros(parseInstant(value));
  const inside = (value: string) => at(value) >= opening && at(value) <= cutoff;
  const observationById = new Map(raw.observations.map((row) => [row.id, row]));
  const eventById = new Map(raw.events.map((row) => [row.id, row]));

  const returning = new Set(raw.observations
    .filter((row) => row.financial_status !== "sale" && inside(row.occurred_at)).map((row) => row.package_id));
  const compared = (row: PosObservationRow) => inside(row.occurred_at)
    || (returning.has(row.package_id) && at(row.occurred_at) <= cutoff);
  const tills = new Set(raw.observations.filter(compared).map(tillKey));

  const links = raw.links.filter((link) => {
    const sale = observationById.get(link.observation_id);
    const pour = eventById.get(link.physical_event_id);
    if (!sale || !pour) throw new ReconciliationReadError("reconciliation_read_unavailable", "link_end_missing");
    return inside(link.linked_at) || inside(pour.occurred_at) || compared(sale);
  });
  const matchedSales = new Set(links.map((link) => link.observation_id));
  const observations = raw.observations.filter((row) => tills.has(tillKey(row)) || matchedSales.has(row.id));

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
