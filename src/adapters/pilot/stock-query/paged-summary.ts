import { z } from "zod";
import { projectPhysicalLot, projectPhysicalStockRow } from "@/adapters/pilot/physical-stock";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { SUMMARY_PAGE_LIMIT } from "@/domains/analytics/stock";
import { custodyId, custodyScopeSchema, type CustodyScope } from "@/domains/custody/contract";
import {
  decodeStockCursor,
  encodeStockCursor,
  pagedStockItemSchema,
  STOCK_PAGE_DEFAULT_LIMIT,
  STOCK_PAGE_MAX_LIMIT,
  StockCursorError,
  stockFingerprintSchema,
  stockSummaryKeySchema,
  type PagedStockItem,
  type StockCursorPayload,
} from "@/domains/custody/stock-page";

const rowSchema = z.object({ key: stockSummaryKeySchema, kind: z.enum(["lot", "open", "group"]) }).passthrough();
const pageSchema = z.strictObject({
  rows: z.array(rowSchema).max(SUMMARY_PAGE_LIMIT),
  next: stockSummaryKeySchema.nullable(),
  total: z.number().int().min(0),
  fingerprint: stockFingerprintSchema,
});
type SummaryRow = z.infer<typeof rowSchema>;

const lotExtraSchema = z.object({
  lot_id: custodyId,
  account_id: custodyId,
  lot_package_id: custodyId,
  line_package_id: custodyId,
  package_volume_ml: z.number(),
  line_volume_ml: z.number(),
  identity_snapshot: z.object({ package_id: custodyId }).passthrough(),
});
const groupExtraSchema = z.object({ bottles: z.number().int().min(1) });

export type PagedStockReadRequest = {
  limit?: number;
  cursor?: string;
  decodedCursor?: StockCursorPayload;
  query?: string;
  placeId?: string;
  expectedFingerprint?: string;
  cursorSecret?: string;
};

export type PagedStockSummaryResult = {
  scope: CustodyScope;
  fingerprint: string;
  staleFingerprint: boolean;
  items: PagedStockItem[];
  nextCursor: string | null;
  totalSummaryRows: number;
  asOf: string;
};

function projectSummaryItem(row: SummaryRow, scope: CustodyScope): PagedStockItem {
  if (row.kind === "lot") {
    const lotMeta = lotExtraSchema.parse(row);
    if (
      row.key !== `1:${lotMeta.lot_id}:${lotMeta.account_id}`
      || lotMeta.lot_package_id !== lotMeta.line_package_id
      || lotMeta.package_volume_ml !== lotMeta.line_volume_ml
      || lotMeta.identity_snapshot.package_id !== lotMeta.lot_package_id
    ) {
      throw new Error("stock_scope_mismatch");
    }
    const lot = projectPhysicalLot({ ...row, materialized_count: 0 }, scope);
    return pagedStockItemSchema.parse({
      key: row.key,
      kind: "lot",
      lotId: lot.lotId,
      custodyLocationId: lot.custodyLocationId,
      locationLabel: lot.locationLabel,
      identity: lot.identity,
      status: "sealed",
      bottleCount: lot.packageCount,
      remainingMl: null,
      capturedCapacityMl: lot.packageVolumeMl,
      representativeBottleId: null,
      isDisplayRepresentativeOnly: true,
    });
  }

  const located = projectPhysicalStockRow(row, scope);
  const { bottle } = located;
  const expectedKey = row.kind === "open"
    ? `2:${bottle.bottleId}`
    : `3:${bottle.lotId}:${located.custodyLocationId}:${bottle.status}`;
  if (row.key !== expectedKey || (row.kind === "open") !== (bottle.status === "open")) {
    throw new Error("stock_cursor_invalid");
  }
  const bottleCount = row.kind === "open" ? 1 : groupExtraSchema.parse(row).bottles;
  return pagedStockItemSchema.parse({
    key: row.key,
    kind: row.kind,
    lotId: bottle.lotId,
    custodyLocationId: located.custodyLocationId,
    locationLabel: located.locationLabel,
    identity: located.identity,
    status: bottle.status,
    bottleCount,
    remainingMl: bottle.remainingMl,
    capturedCapacityMl: bottle.capturedCapacityMl,
    representativeBottleId: bottle.bottleId,
    isDisplayRepresentativeOnly: true,
  });
}

const STATUS_WORDS = new Set<string>(["sealed", "open", "closed"]);

/** `token` in `text`, but never as part of a longer number: "1" isn't in "Bin 10". */
function holds(text: string, token: string): boolean {
  for (let at = text.indexOf(token); at >= 0; at = text.indexOf(token, at + 1)) {
    const end = at + token.length;
    if (!/\d\d/.test(text.slice(Math.max(at - 1, 0), at + 1)) && !/\d\d/.test(text.slice(end - 1, end + 1))) return true;
  }
  return false;
}

/** Words as a person sees them: a space, a line break or a hyphen ends one. */
const wordsOf = (text: string) => text.toLowerCase().split(/[\s\p{Pd}]+/u).filter(Boolean);

/**
 * Only what a person can read on the row: an id holds digits, so matching one would answer a vintage with the wrong wine.
 * A status word means the status, and "nv" a wine without a vintage, unless it stands beside another whole word just as
 * the wine's name, producer first, or the place has them: "open road" finds Open Road and Open-Road, "villa open" not Villa Openheimer.
 */
function matchesSearch(item: PagedStockItem, search: readonly string[]): boolean {
  if (search.length === 0) return true;
  const { producerName, wineName, vintageKind, vintageYear } = item.identity;
  const vintage = vintageKind === "non_vintage" ? "nv" : vintageYear !== null ? String(vintageYear) : "";
  // The empty word keeps the wine's last word and the place's first from standing beside each other.
  const words = [...wordsOf(`${producerName} ${wineName}`), "", ...wordsOf(item.locationLabel)], names = words.join("\n");
  const beside = (first: string | undefined, second: string | undefined) => words.some((word, at) => word === first && words[at + 1] === second);
  const tokens = wordsOf(search.join(" "));
  return tokens.length > 0 && tokens.every((token, index) => {
    if (token !== "nv" && !STATUS_WORDS.has(token)) return holds(names, token) || holds(vintage, token);
    if (token === vintage || token === item.status) return true;
    return index > 0 && beside(tokens[index - 1], token) || index + 1 < tokens.length && beside(token, tokens[index + 1]);
  });
}

/**
 * Reads at most ONE keyset page from migration 0174 (`pilot_stock_summary`).
 * Never invokes the 10,000-row full-venue bottle reader and imposes no 10,000-row
 * total cap, so venues with >10,000 bottles and >10,000 summary rows browse cleanly.
 */
export async function readPagedStockSummary(
  client: ReceivingDb,
  rawScope: CustodyScope,
  request: PagedStockReadRequest = {},
  now: () => Date = () => new Date(),
): Promise<PagedStockSummaryResult> {
  const scope = custodyScopeSchema.parse(rawScope);
  const limit = z.number().int().min(1).max(STOCK_PAGE_MAX_LIMIT).parse(request.limit ?? STOCK_PAGE_DEFAULT_LIMIT);
  const placeId = request.placeId !== undefined ? custodyId.parse(request.placeId) : null;
  const expectedFingerprint = request.expectedFingerprint !== undefined
    ? stockFingerprintSchema.parse(request.expectedFingerprint)
    : null;
  const normalizedQuery = request.query?.trim().toLowerCase() ?? "";
  const tokens = normalizedQuery.length > 0 ? normalizedQuery.split(/\s+/).filter(Boolean) : [];

  let decodedCursor: StockCursorPayload | null = null;
  if (request.decodedCursor !== undefined) {
    if (request.decodedCursor.businessId !== scope.tenantId || request.decodedCursor.venueId !== scope.venueId) {
      throw new StockCursorError("cursor_scope_mismatch");
    }
    decodedCursor = request.decodedCursor;
  } else if (request.cursor !== undefined) {
    decodedCursor = decodeStockCursor(
      request.cursor,
      { businessId: scope.tenantId, venueId: scope.venueId },
      request.cursorSecret,
    );
  }
  if (decodedCursor !== null && expectedFingerprint !== null && decodedCursor.fingerprint !== expectedFingerprint) {
    throw new StockCursorError("cursor_malformed");
  }

  const after = decodedCursor?.lastKey ?? null;
  const hasFilter = placeId !== null || tokens.length > 0;
  const rpcLimit = hasFilter ? SUMMARY_PAGE_LIMIT : limit;

  const { data, error } = await client.rpc("pilot_stock_summary", {
    p_business_id: scope.tenantId,
    p_venue_id: scope.venueId,
    p_after: after as string,
    p_limit: rpcLimit,
  });
  if (error) throw new Error("stock_read_unavailable", { cause: error });
  const parsed = pageSchema.safeParse(data);
  if (!parsed.success) throw new Error("stock_read_unavailable", { cause: parsed.error });
  const page = parsed.data;
  if (page.rows.length > rpcLimit) throw new Error("stock_cursor_invalid");
  if (page.next !== null && (page.rows.length !== rpcLimit || page.next !== page.rows[page.rows.length - 1]?.key)) {
    throw new Error("stock_cursor_invalid");
  }

  let previousKey: string | null = after;
  const projected: PagedStockItem[] = [];
  for (const row of page.rows) {
    if (previousKey !== null && !(row.key > previousKey)) throw new Error("stock_cursor_invalid");
    previousKey = row.key;
    projected.push(projectSummaryItem(row, scope));
  }

  const asOf = now().toISOString();
  const baselineFingerprint = expectedFingerprint ?? decodedCursor?.fingerprint ?? null;
  if (baselineFingerprint !== null && page.fingerprint !== baselineFingerprint) {
    return {
      scope,
      fingerprint: page.fingerprint,
      staleFingerprint: true,
      items: [],
      nextCursor: null,
      totalSummaryRows: page.total,
      asOf,
    };
  }

  const items: PagedStockItem[] = [];
  let stopKey: string | null = null;
  for (let i = 0; i < projected.length; i++) {
    const item = projected[i];
    if (placeId !== null && item.custodyLocationId !== placeId) continue;
    if (!matchesSearch(item, tokens)) continue;
    items.push(item);
    if (items.length === limit) {
      if (i < projected.length - 1) stopKey = item.key;
      break;
    }
  }

  const nextKey = stopKey ?? page.next;
  const nextCursor = nextKey !== null
    ? encodeStockCursor(
      { businessId: scope.tenantId, venueId: scope.venueId, lastKey: nextKey, fingerprint: page.fingerprint },
      request.cursorSecret,
    )
    : null;

  return {
    scope,
    fingerprint: page.fingerprint,
    staleFingerprint: false,
    items,
    nextCursor,
    totalSummaryRows: page.total,
    asOf,
  };
}
