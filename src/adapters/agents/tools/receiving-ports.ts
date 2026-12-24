import { z } from "zod";

import { ToolRefusal, type CatalogEntryRow, type CatalogReadPort, type ReceiptCostPort, type ReceiptLineRow, type ReceivingReadPort, type ToolScope } from "@/domains/agents/tools";
import { receiptsWithCorrections, type ReceiptCorrections } from "@/domains/pilot/receiving/receipt-corrections";
import type { ApprovedCatalogRow } from "@/domains/pilot/receiving";
import { readApprovedCatalog, ReceivingAdapterError, type ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { readReceiptCorrections } from "@/adapters/pilot/receipt-corrections";
import { readReceiptHistory } from "@/adapters/pilot/receiving-history";
import { safeErrorCode, safeErrorName } from "@/lib/observability/failure-report";
import { pilotScope } from "./stock-ports";

/** Who corrected what, by receipt, without email addresses. A failed read leaves the receipts readable and is said on each. */
function correctionsOf(ids: readonly string[], read: ReceiptCorrections | null): Map<string, ReceiptLineRow["correction"]> {
  const notes = new Map(read?.corrections.map((item) => [item.receiptId, item])), carried = new Map(read?.carried.map((item) => [item.receiptId, item.countedPackages]));
  return new Map(ids.map((id) => {
    const note = notes.get(id);
    return [id, read === null ? "unread" : { carriedPackages: carried.get(id) ?? null, note: note ? {
      reason: note.reason, by: note.self ? "you" : note.role, countedPackages: note.countedPackages, countKept: note.countKept } : null }];
  }));
}

/** Receipts over `readReceiptHistory`. The tools name the window or the one receipt they need, and the database applies it. */
export function createReceivingReadPort(client: ReceivingDb, now: () => Date): ReceivingReadPort {
  return {
    async readReceiptLines(scope, bound) {
      const rows = await readReceiptHistory(client, pilotScope(scope), bound);
      const read = await readReceiptCorrections(client, pilotScope(scope), rows).catch((error: unknown) => {
        // A delivery was corrected between the reads: its rows are out of date, so the whole read fails and can be asked again.
        if (error instanceof ReceivingAdapterError && error.message === "receipt_corrections_incomplete") throw error;
        console.error("[agents/receiving] correction read failed", { name: safeErrorName(error), code: safeErrorCode(error) });
        return null;
      });
      const corrections = correctionsOf(receiptsWithCorrections(rows), read);
      return {
        observedAt: now().toISOString(),
        rows: rows.map((row) => ({
          businessId: row.businessId, venueId: row.venueId, receiptId: row.receiptId, packageId: row.packageId,
          sourceRef: row.sourceRef, receivedAt: row.receivedAt, correctsReceiptId: row.correctsReceiptId,
          packageCount: row.packageCount, volumeMl: row.packageVolumeMl, producerName: row.producerName,
          wineName: row.wineName, vintageKind: row.vintageKind, vintageYear: row.vintageYear,
          reversed: row.reversed, reversedAt: row.reversedAt, correctionEventId: row.correctionEventId,
          ...(corrections.has(row.receiptId) ? { correction: corrections.get(row.receiptId) } : {}),
        })),
      };
    },
  };
}

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i).transform((value) => value.toLowerCase());

/** The approved-catalog view's columns, as `readApprovedCatalog` reads them. */
const CATALOG_COLUMNS = "approval_id,business_id,venue_id,package_id,package_kind,volume_ml,release_id,"
  + "vintage_kind,vintage_year,wine_id,wine_name,producer_id,producer_name,country_code";
const catalogRowSchema = z.object({
  approval_id: uuid, business_id: uuid, venue_id: uuid, package_id: uuid, package_kind: z.string(),
  volume_ml: z.number().int().positive(), vintage_kind: z.enum(["unknown", "non_vintage", "year"]),
  vintage_year: z.number().int().nullable(), wine_id: uuid, wine_name: z.string(), producer_name: z.string(),
  country_code: z.string().nullable(),
});

const entryOf = (row: z.infer<typeof catalogRowSchema>): CatalogEntryRow => ({
  businessId: row.business_id, venueId: row.venue_id, approvalId: row.approval_id, packageId: row.package_id,
  packageKind: row.package_kind, countryCode: row.country_code, wineId: row.wine_id, producerName: row.producer_name,
  wineName: row.wine_name, vintageKind: row.vintage_kind, vintageYear: row.vintage_year, volumeMl: row.volume_ml,
});
const candidatesSchema = z.object({
  approved: z.number().int().min(0), more: z.boolean(), rows: z.array(catalogRowSchema),
});
/**
 * The errors that say the search does not exist yet, not that the caller may
 * not read: code deployed before migration 0173 (function missing). The tool
 * then reads the whole list, as it did before 0173. Every other error, a
 * refusal of the caller's access (42501) included, still throws.
 */
const SEARCH_UNAVAILABLE = new Set(["42883", "PGRST202"]);
/**
 * A statement timeout (57014) is not a reason to read the whole list: that read
 * is slower still and, on a catalog large enough to time the search out, times
 * out on its first page. The port throws the error that read throws, so the
 * tool answers as it would have, after one wait instead of two.
 */
const STATEMENT_TIMEOUT = "57014";

/**
 * A page asked for `limit + 1` rows with an exact count is whole only when it
 * holds `min(count, limit + 1)` rows. PostgREST can cap a response below the
 * requested limit without an error, so a short page is never read as "that is
 * all there is": the catalog read refuses it and the cost read marks it cut.
 */
function pageIsWhole(rows: unknown[], count: number | null | undefined, limit: number): boolean {
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0
    && rows.length === Math.min(count, limit + 1);
}

/** Total row budget for the agent catalog fallback (`listApproved`) before refusing with a narrow-search error. */
export const APPROVED_CATALOG_FALLBACK_LIMIT = 2_000;
const APPROVED_CATALOG_PAGE_SIZE = 1_000;

export class CatalogReadUnavailable extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "CatalogReadUnavailable";
  }
}

/**
 * Bounded keyset-paginated fallback over `pilot_v1_approved_catalog` for agent
 * candidate search. Reads up to `limit + 1` rows across pages (one extra row
 * to detect overflow) and throws an explicit narrow-search refusal on overflow,
 * leaving `readApprovedCatalog` unbounded for non-agent callers.
 */
async function readBoundedApprovedCatalog(
  client: ReceivingDb,
  scope: ToolScope,
  limit = APPROVED_CATALOG_FALLBACK_LIMIT,
): Promise<CatalogEntryRow[]> {
  const rows: CatalogEntryRow[] = [];
  let cursor: string | undefined;
  for (;;) {
    const pageLimit = Math.min(APPROVED_CATALOG_PAGE_SIZE, limit + 1 - rows.length);
    let query = client.from("pilot_v1_approved_catalog").select(CATALOG_COLUMNS)
      .eq("business_id", scope.businessId).eq("venue_id", scope.venueId);
    if (cursor !== undefined) query = query.gt("approval_id", cursor);
    const { data, error } = await query.order("approval_id").range(0, pageLimit - 1);
    if (error) throw new ReceivingAdapterError("approved_catalog_unavailable", { cause: error });
    const parsed = z.array(catalogRowSchema).safeParse(data ?? []);
    if (!parsed.success) {
      throw new ReceivingAdapterError("approved_catalog_unreadable", { cause: parsed.error });
    }
    // A short page is not an end marker (a hosted row cap below 1000 would truncate silently): stop only on an empty page.
    if (parsed.data.length === 0) return rows;
    const firstId = parsed.data[0].approval_id;
    const lastId = parsed.data[parsed.data.length - 1].approval_id;
    if (cursor !== undefined && firstId <= cursor) {
      throw new ReceivingAdapterError("approved_catalog_unreadable");
    }
    if (rows.length + parsed.data.length > limit) {
      throw new ToolRefusal(
        "invalid_input",
        "Too many approved catalog entries to search without narrowing the query. Provide more specific producer or wine words.",
      );
    }
    rows.push(...parsed.data.map(entryOf));
    cursor = lastId;
  }
}

/**
 * Approvals for one package over the existing `readApprovedCatalog` (package
 * filter), and for one wine with ONE bounded query (`limit + 1` rows and an
 * exact count) on the same view, with the same scope predicates. A page the
 * server cut short is refused, never reported as the whole list.
 */
export function createCatalogReadPort(client: ReceivingDb): CatalogReadPort {
  const entry = (row: ApprovedCatalogRow): CatalogEntryRow => ({
    businessId: row.businessId, venueId: row.venueId, approvalId: row.approvalId, packageId: row.packageId,
    packageKind: row.packageKind, countryCode: row.countryCode, wineId: row.wineId, producerName: row.producerName,
    wineName: row.wineName, vintageKind: row.vintageKind, vintageYear: row.vintageYear, volumeMl: row.volumeMl,
  });
  return {
    async readPackage(scope, packageId) {
      return (await readApprovedCatalog(client, pilotScope(scope), packageId)).map(entry);
    },
    /** Bounded fallback list for agent catalog search; refuses on overflow past the row budget. */
    async listApproved(scope) {
      return readBoundedApprovedCatalog(client, scope);
    },
    /**
     * ONE call to `pilot_agent_catalog_candidates` (migration 0173), which
     * checks the caller's catalog access itself. A payload that does not parse,
     * claims more rows than `limit` or returns a foreign row is refused.
     */
    async searchCandidates(scope, words, limit) {
      const { data, error } = await client.rpc("pilot_agent_catalog_candidates", {
        p_business_id: scope.businessId, p_venue_id: scope.venueId, p_words: [...words], p_limit: limit,
      });
      if (error) {
        const code = String((error as { code?: unknown }).code);
        if (code === STATEMENT_TIMEOUT) throw new ReceivingAdapterError("approved_catalog_unavailable", { cause: error });
        if (SEARCH_UNAVAILABLE.has(code)) return null;
        throw new CatalogReadUnavailable("catalog_search_unavailable");
      }
      const parsed = candidatesSchema.safeParse(data);
      if (!parsed.success) throw new CatalogReadUnavailable("catalog_search_unreadable");
      const { approved, more, rows } = parsed.data;
      if (more) {
        if (rows.length > 0) throw new CatalogReadUnavailable("catalog_search_unreadable");
        return null;
      }
      if (rows.length > limit || rows.length > approved) throw new CatalogReadUnavailable("catalog_search_unreadable");
      if (rows.some((row) => row.business_id !== scope.businessId.toLowerCase() || row.venue_id !== scope.venueId.toLowerCase())) {
        throw new CatalogReadUnavailable("catalog_search_scope_mismatch");
      }
      return { rows: rows.map(entryOf), approvedPackages: approved };
    },
    async readWine(scope, wineId, limit) {
      const wanted = uuid.parse(wineId);
      const { data, error, count } = await client.from("pilot_v1_approved_catalog").select(CATALOG_COLUMNS, { count: "exact" })
        .eq("business_id", scope.businessId).eq("venue_id", scope.venueId).eq("wine_id", wanted)
        .order("approval_id").limit(limit + 1);
      if (error) throw new CatalogReadUnavailable("catalog_wine_unavailable");
      const parsed = z.array(catalogRowSchema).safeParse(data ?? []);
      if (!parsed.success) throw new CatalogReadUnavailable("catalog_wine_unreadable");
      if (!pageIsWhole(parsed.data, count, limit)) throw new CatalogReadUnavailable("catalog_wine_incomplete");
      if (parsed.data.some((row) => row.wine_id !== wanted)) throw new CatalogReadUnavailable("catalog_wine_mismatch");
      const rows = parsed.data.slice(0, limit).map(entryOf);
      return { rows, truncated: parsed.data.length > limit };
    },
  };
}
/**
 * `amount_minor` is a bigint: it is cast to text in the select, so a value past
 * the JavaScript safe-integer range arrives intact as a decimal string.
 */
const COST_COLUMNS = "id,owner_tenant_id,venue_id,receipt_id,receipt_line_id,component_kind,amount_minor::text,currency,basis,"
  + "normalization_status,recorded_at";
const BIGINT_MAX = BigInt("9223372036854775807");
const BIGINT_TEXT = /^-?(0|[1-9][0-9]{0,18})$/;
/** A decimal integer string inside the bigint range (zod would run a separate refine even after a failed regex). */
const bigintText = z.string().refine((value) => {
  if (!BIGINT_TEXT.test(value)) return false;
  const n = BigInt(value);
  return n <= BIGINT_MAX && n >= -BIGINT_MAX - BigInt(1);
});
const costRowSchema = z.object({
  id: uuid, owner_tenant_id: uuid, venue_id: uuid, receipt_id: uuid, receipt_line_id: uuid.nullable(),
  component_kind: z.enum(["product", "tax", "freight", "discount", "deposit", "duty", "other"]),
  amount_minor: bigintText.nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  basis: z.enum(["per_package", "line_total", "document_total"]),
  normalization_status: z.enum(["normalized", "unresolved"]),
  recorded_at: z.string().datetime({ offset: true }),
});

export class ReceiptCostUnavailable extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "ReceiptCostUnavailable";
  }
}

/**
 * Money components of the receipts a tool already shows: ONE bounded query
 * (`limit + 1` rows and an exact count) over `stock_receipt_costs`, keyed by
 * those receipt ids and ordered by receipt. A page with more rows than its
 * count or its limit is refused. A page the server cut short, or one without a
 * usable count, is read as a cut: it is still a prefix in receipt order, so
 * only the receipts ordered before its last row are named complete. After a
 * cut at `limit`, only the receipts ordered before the first row left out were
 * read in full. A receipt not named complete gets no cost list from the tool.
 * The domain calls it only when the context says cost is visible; RLS on the
 * view still decides what the caller can read. An unresolved amount is
 * reported as null, never as zero.
 */
export function createReceiptCostPort(client: ReceivingDb): ReceiptCostPort {
  return {
    async readCosts(scope, receiptIds, limit) {
      const ids = [...new Set(receiptIds.map((id) => uuid.parse(id)))];
      if (ids.length === 0) return { rows: [], truncated: false, completeReceiptIds: [] };
      const { data, error, count } = await client.from("stock_receipt_costs").select(COST_COLUMNS, { count: "exact" })
        .eq("owner_tenant_id", scope.businessId).eq("venue_id", scope.venueId).in("receipt_id", ids)
        .order("receipt_id").order("id").limit(limit + 1);
      if (error) throw new ReceiptCostUnavailable("receipt_cost_unavailable");
      const parsed = z.array(costRowSchema).safeParse(data ?? []);
      if (!parsed.success) throw new ReceiptCostUnavailable("receipt_cost_unreadable");
      const counted = typeof count === "number" && Number.isSafeInteger(count) && count >= 0;
      if (parsed.data.length > limit + 1 || (counted && parsed.data.length > Math.min(count, limit + 1))) {
        throw new ReceiptCostUnavailable("receipt_cost_inconsistent");
      }
      const wanted = new Set(ids);
      if (parsed.data.some((row) => !wanted.has(row.receipt_id))) throw new ReceiptCostUnavailable("receipt_cost_scope_mismatch");
      const rows = parsed.data.slice(0, limit).map((row) => ({
        businessId: row.owner_tenant_id, venueId: row.venue_id, costId: row.id, receiptId: row.receipt_id,
        receiptLineId: row.receipt_line_id, component: row.component_kind, basis: row.basis, currency: row.currency,
        amountMinor: row.normalization_status === "normalized" ? row.amount_minor : null,
        recordedAt: row.recorded_at,
      }));
      // Rows come ordered by receipt id (uuid order is lowercase hex order), so a receipt ordered
      // before the first row left out has had every row read, including a receipt with none.
      const next = parsed.data[limit];
      if (next !== undefined) {
        return { rows, truncated: true, completeReceiptIds: ids.filter((receiptId) => receiptId < next.receipt_id) };
      }
      if (pageIsWhole(parsed.data, count, limit)) return { rows, truncated: false, completeReceiptIds: ids };
      // Cut short by the server, or no count to prove otherwise: the last receipt read may have more rows.
      const last = parsed.data.at(-1);
      return { rows, truncated: true,
        completeReceiptIds: last === undefined ? [] : ids.filter((receiptId) => receiptId < last.receipt_id) };
    },
  };
}
