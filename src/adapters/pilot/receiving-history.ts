import { z } from "zod";
import { receivingId } from "@/domains/pilot/receiving/review-draft";
import { historyRowSchema, type ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import {
  encodeHistoryCursor, HISTORY_PAGE_RECEIPTS, type HistoryFilter, type HistoryPosition, type HistoryRequest,
} from "@/domains/pilot/receiving/history-page";
import { historySearchPatterns, type SearchWord } from "@/domains/pilot/receiving/history-search";
import { ReceivingAdapterError, type ReceivingDb } from "./receiving-catalog";
import type { PilotScope } from "@/domains/pilot/receiving";

/**
 * Past receipts over `pilot_receipt_history`, on the caller's own client.
 *
 * Two readers share one order, newest first by (received_at, receipt_id):
 *  - `readReceiptPage`: about 50 whole receipts for the screen;
 *  - `receiptLinePages`: every line in a bound, for the download and the assistant.
 * Both page by the last row read, never by an offset, so a receipt saved
 * meanwhile cannot shift a page. A short page is never read as the end (a
 * hosted row cap would then cut the history silently). An empty page may also be
 * row security answering a person whose right was just removed, so the full read
 * asks each time for the last line it already has: only an answer that still
 * shows that line, and nothing after it, is the end.
 */
const VIEW = "pilot_receipt_history";
const LINE_PAGE = 1000;
/** How many pages of lines one long search may read before it is called too long: enough for 20,000 lines. */
const SEARCH_READS = 20;
/** A search the address or the read can't carry. The person is asked to shorten it. */
export const SEARCH_TOO_LONG = "receipt_history_search_too_long";
const columns = "receipt_id,owner_tenant_id,venue_id,source_ref,received_at,corrects_receipt_id,package_id,package_count,package_volume_ml,identity_snapshot,reversed,reversed_at,correction_event_id";
const scoped = { receipt_id: receivingId, owner_tenant_id: receivingId, venue_id: receivingId };
const headSchema = z.object({ ...scoped, received_at: z.string() });
const searchedSchema = headSchema.extend({ package_id: receivingId, source_ref: z.string(),
  identity_snapshot: z.object({ producer_name: z.string(), wine_name: z.string(), vintage_year: z.number().int().nullable() }) });
const correctingSchema = z.object({ ...scoped, corrects_receipt_id: receivingId });
const rowSchema = z.object({ ...scoped,
  source_ref: z.string(), received_at: z.string(), corrects_receipt_id: receivingId.nullable(), package_id: receivingId,
  package_count: z.number().int(), package_volume_ml: z.number().int(), identity_snapshot: z.object({
    producer_name: z.string(), wine_name: z.string(), vintage_kind: z.enum(["year", "non_vintage", "unknown"]), vintage_year: z.number().int().nullable() }),
  reversed: z.boolean(), reversed_at: z.string().nullable(), correction_event_id: receivingId.nullable() });

type Answer = { data: unknown; error: unknown };

/** One answer, parsed, with every row checked against the venue that asked. */
function rowsOf<T extends { owner_tenant_id: string; venue_id: string }>(answer: Answer, schema: z.ZodType<T>, scope: PilotScope): T[] {
  if (answer.error) throw new ReceivingAdapterError("receipt_history_unavailable", { cause: answer.error });
  // No list at all is a failed read. Taken for an empty page, it would end the history early.
  if (!Array.isArray(answer.data)) throw new ReceivingAdapterError("receipt_history_unavailable");
  const rows = z.array(schema).parse(answer.data);
  if (rows.some((row) => row.owner_tenant_id !== scope.businessId || row.venue_id !== scope.venueId)) {
    throw new ReceivingAdapterError("receipt_history_scope_or_duplicate");
  }
  return rows;
}

function toRow(row: z.infer<typeof rowSchema>): ReceiptHistoryRow {
  return historyRowSchema.parse({ receiptId: row.receipt_id, businessId: row.owner_tenant_id, venueId: row.venue_id,
    sourceRef: row.source_ref, receivedAt: row.received_at, correctsReceiptId: row.corrects_receipt_id, packageId: row.package_id,
    packageCount: row.package_count, packageVolumeMl: row.package_volume_ml, producerName: row.identity_snapshot.producer_name,
    wineName: row.identity_snapshot.wine_name, vintageKind: row.identity_snapshot.vintage_kind, vintageYear: row.identity_snapshot.vintage_year,
    reversed: row.reversed, reversedAt: row.reversed_at, correctionEventId: row.correction_event_id });
}

/** A value inside an `or` filter: quoted, so its commas, dots and brackets are text. */
const quoted = (value: string) => `"${value.replace(/["\\]/g, "\\$&")}"`;

/** One word may be in the producer, the wine or the reference; four digits may also be the vintage. */
function wordFilter({ word, pattern: typed }: SearchWord): string {
  const pattern = quoted(typed);
  return [`source_ref.imatch.${pattern}`, `identity_snapshot->>producer_name.imatch.${pattern}`, `identity_snapshot->>wine_name.imatch.${pattern}`,
    ...(/^[0-9]{4}$/.test(word) ? [`identity_snapshot->>vintage_year.eq.${word}`] : [])].join(",");
}

function receiptsAfter({ receivedAt, receiptId }: HistoryPosition): string {
  return `received_at.lt.${quoted(receivedAt)},and(received_at.eq.${quoted(receivedAt)},receipt_id.lt.${receiptId})`;
}

/** The venue's lines inside a filter, newest receipt first, without its search. */
function matching(client: ReceivingDb, scope: PilotScope, filter: HistoryFilter, select: string) {
  let query = client.from(VIEW).select(select).eq("owner_tenant_id", scope.businessId).eq("venue_id", scope.venueId);
  if (filter.receiptId) query = query.eq("receipt_id", filter.receiptId);
  if (filter.packageIds.length) query = query.in("package_id", [...filter.packageIds]);
  if (filter.from) query = query.gte("received_at", filter.from);
  if (filter.before) query = query.lt("received_at", filter.before);
  return query.order("received_at", { ascending: false }).order("receipt_id", { ascending: false });
}

/** The next receipts that match, up to one more than a page so the caller knows whether older ones exist. */
async function readHeads(client: ReceivingDb, scope: PilotScope, filter: HistoryFilter, after: HistoryPosition | null) {
  const heads = new Map<string, HistoryPosition>(), words = historySearchPatterns(filter.search);
  if (!words) throw new ReceivingAdapterError(SEARCH_TOO_LONG);
  if (words.some((word) => word.exact !== null)) return readCheckedHeads(client, scope, filter, words, after);
  for (let position = after; heads.size <= HISTORY_PAGE_RECEIPTS;) {
    let query = matching(client, scope, filter, "receipt_id,owner_tenant_id,venue_id,received_at");
    for (const word of words) query = query.or(wordFilter(word));
    if (position) query = query.or(receiptsAfter(position));
    const found = rowsOf(await query.limit(HISTORY_PAGE_RECEIPTS + 1), headSchema, scope);
    if (!found.length) break;
    // The wines of one receipt share a head. A head already passed means the read did not move on.
    if (found.some((row) => heads.has(row.receipt_id) || row.receipt_id === position?.receiptId)) throw new ReceivingAdapterError("receipt_history_scope_or_duplicate");
    for (const row of found) heads.set(row.receipt_id, { receiptId: row.receipt_id, receivedAt: row.received_at });
    position = [...heads.values()].at(-1)!;
  }
  return [...heads.values()];
}

/**
 * The same for a search too long to spell out in the address. The database gives
 * every line that may match and each is checked here, so this moves on line by
 * line: a receipt's matching wine may come after ones that don't match.
 */
async function readCheckedHeads(client: ReceivingDb, scope: PilotScope, filter: HistoryFilter, words: SearchWord[], after: HistoryPosition | null) {
  const heads = new Map<string, HistoryPosition>(), seen = new Set<string>();
  const checks = words.map(({ word, pattern, exact }) => ({ year: /^[0-9]{4}$/.test(word) ? word : null, text: new RegExp(exact ?? pattern, "iu") }));
  let from = after && receiptsAfter(after);
  for (let reads = 0; heads.size <= HISTORY_PAGE_RECEIPTS; reads += 1) {
    if (reads === SEARCH_READS) throw new ReceivingAdapterError(SEARCH_TOO_LONG);
    let query = matching(client, scope, filter, "receipt_id,owner_tenant_id,venue_id,received_at,package_id,source_ref,identity_snapshot");
    for (const word of words) query = query.or(wordFilter(word));
    if (from) query = query.or(from);
    const found = rowsOf(await query.order("package_id").limit(LINE_PAGE), searchedSchema, scope);
    if (!found.length) break;
    for (const row of found) {
      const key = `${row.receipt_id}:${row.package_id}`;
      if (seen.has(key) || row.receipt_id === after?.receiptId) throw new ReceivingAdapterError("receipt_history_scope_or_duplicate");
      seen.add(key);
      const { producer_name, wine_name, vintage_year } = row.identity_snapshot;
      if (checks.every(({ year, text }) => [row.source_ref, producer_name, wine_name].some((value) => text.test(value)) || year !== null && String(vintage_year) === year)) {
        heads.set(row.receipt_id, { receiptId: row.receipt_id, receivedAt: row.received_at });
      }
    }
    const last = found.at(-1)!;
    from = `${receiptsAfter({ receivedAt: last.received_at, receiptId: last.receipt_id })},`
      + `and(received_at.eq.${quoted(last.received_at)},receipt_id.eq.${last.receipt_id},package_id.gt.${last.package_id})`;
  }
  return [...heads.values()];
}

/** Every row of a small, already bounded set. */
async function readAll<T extends { owner_tenant_id: string; venue_id: string }>(read: (from: number, to: number) => PromiseLike<Answer>,
  schema: z.ZodType<T>, scope: PilotScope): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const page = rowsOf(await read(rows.length, rows.length + LINE_PAGE - 1), schema, scope);
    if (!page.length) return rows;
    rows.push(...page);
  }
}

export type ReceiptPage = { rows: ReceiptHistoryRow[]; replacements: { receiptId: string; replacedBy: string }[]; nextCursor: string | null };

/**
 * One page of whole receipts. Matching receipts are found first and then read by
 * id, so a receipt is never split across pages and a search for one of its wines
 * still shows the others.
 */
export async function readReceiptPage(client: ReceivingDb, scope: PilotScope, { filter, after }: HistoryRequest): Promise<ReceiptPage> {
  const heads = await readHeads(client, scope, filter, after);
  const page = heads.slice(0, HISTORY_PAGE_RECEIPTS), ids = page.map((head) => head.receiptId);
  if (!ids.length) return { rows: [], replacements: [], nextCursor: null };
  const within = (select: string) => client.from(VIEW).select(select).eq("owner_tenant_id", scope.businessId).eq("venue_id", scope.venueId);
  const lines = await readAll((from, to) => within(columns).in("receipt_id", ids).order("receipt_id").order("package_id").range(from, to), rowSchema, scope);
  // After the lines, not beside them: a receipt they show as replaced must come with the receipt that replaced it.
  const correcting = await readAll((from, to) => within("receipt_id,owner_tenant_id,venue_id,corrects_receipt_id").in("corrects_receipt_id", ids)
    .order("receipt_id").order("package_id").range(from, to), correctingSchema, scope);
  const byReceipt = new Map<string, ReceiptHistoryRow[]>(ids.map((id) => [id, []])), seen = new Set<string>();
  for (const line of lines) {
    const key = `${line.receipt_id}:${line.package_id}`, own = byReceipt.get(line.receipt_id);
    if (!own || seen.has(key)) throw new ReceivingAdapterError("receipt_history_scope_or_duplicate");
    seen.add(key); own.push(toRow(line));
  }
  if ([...byReceipt.values()].some((own) => !own.length)) throw new ReceivingAdapterError("receipt_history_incomplete");
  return {
    rows: ids.flatMap((id) => byReceipt.get(id)!),
    replacements: [...new Map(correcting.map((row) => [row.corrects_receipt_id, row.receipt_id]))].map(([receiptId, replacedBy]) => ({ receiptId, replacedBy })),
    nextCursor: heads.length > page.length ? encodeHistoryCursor(scope, page.at(-1)!) : null,
  };
}

/** Which receipts a full read covers: those received since a moment, one receipt, or (with nothing given) all of them. */
export type ReceiptBound = { since: string } | { receiptId: string };

/**
 * Every receipt line in the bound, newest receipt first, a page at a time. A read
 * that cannot finish throws, and so does one whose right is removed on the way.
 * Nothing at all is not proof of an empty history: the caller checks access again.
 */
export async function* receiptLinePages(client: ReceivingDb, scope: PilotScope, bound?: ReceiptBound): AsyncGenerator<ReceiptHistoryRow[], void> {
  const seen = new Set<string>();
  for (let last: z.infer<typeof rowSchema> | null = null; ;) {
    let query = client.from(VIEW).select(columns).eq("owner_tenant_id", scope.businessId).eq("venue_id", scope.venueId);
    if (bound && "since" in bound) query = query.gte("received_at", bound.since);
    if (bound && "receiptId" in bound) query = query.eq("receipt_id", bound.receiptId);
    if (last) query = query.or(`${receiptsAfter({ receivedAt: last.received_at, receiptId: last.receipt_id })},`
      + `and(received_at.eq.${quoted(last.received_at)},receipt_id.eq.${last.receipt_id},package_id.gte.${last.package_id})`);
    const answer = rowsOf(await query.order("received_at", { ascending: false }).order("receipt_id", { ascending: false }).order("package_id")
      .limit(LINE_PAGE), rowSchema, scope);
    // The last line comes first again, in the same answer as whatever follows it. Without it, the history is out of sight, not finished.
    if (last && (answer[0]?.receipt_id !== last.receipt_id || answer[0].package_id !== last.package_id)) throw new ReceivingAdapterError("receipt_history_incomplete");
    const page: z.infer<typeof rowSchema>[] = last ? answer.slice(1) : answer;
    if (!page.length) return;
    for (const row of page) {
      const key = `${row.receipt_id}:${row.package_id}`;
      if (seen.has(key)) throw new ReceivingAdapterError("receipt_history_scope_or_duplicate");
      seen.add(key);
    }
    last = page.at(-1)!;
    yield page.map(toRow);
  }
}

/** The same lines in one list. */
export async function readReceiptHistory(client: ReceivingDb, scope: PilotScope, bound?: ReceiptBound): Promise<ReceiptHistoryRow[]> {
  const rows: ReceiptHistoryRow[] = [];
  for await (const page of receiptLinePages(client, scope, bound)) rows.push(...page);
  return rows;
}
