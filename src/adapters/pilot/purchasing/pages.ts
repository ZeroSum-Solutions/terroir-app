import type { z } from "zod";

import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";

export type PurchasingReadErrorCode = "read_unavailable" | "scope_mismatch" | "cursor_invalid" | "row_limit" | "records_changed";

export class PurchasingReadError extends Error {
  /** The relation that passed its row limit, when one did. */
  readonly table?: string;
  constructor(readonly code: PurchasingReadErrorCode, options?: ErrorOptions & { table?: string }) {
    super(code, options);
    this.table = options?.table;
    this.name = "PurchasingReadError";
  }
}

const PAGE_SIZE = 1000;

type Row = { id: string };
type ScopedQuery = ReturnType<ReturnType<ReceivingDb["from"]>["select"]>;

/** One relation narrowed to the rows a reader wants. The page read and the count both use it, so they see the same rows. */
export type VenueRelation = { table: string; columns: string; narrow: (query: ScopedQuery) => ScopedQuery };

/**
 * Every row of one relation in id order. A short page is not an end marker (a
 * hosted row cap below the page size would cut it silently), so the read stops
 * only on an empty page. More than `maxRows` is refused, never cut.
 */
export async function readEveryPage<T extends Row>(options: VenueRelation & {
  client: ReceivingDb; schema: z.ZodType<T>; maxRows: number; inScope: (row: T) => boolean;
}): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | undefined;
  for (;;) {
    let query = options.narrow(options.client.from(options.table).select(options.columns));
    if (cursor !== undefined) query = query.gt("id", cursor);
    const { data, error } = await query.order("id").range(0, PAGE_SIZE - 1);
    if (error || !Array.isArray(data)) throw new PurchasingReadError("read_unavailable", { cause: error });
    if (data.length === 0) return rows;
    if (rows.length + data.length > options.maxRows) throw new PurchasingReadError("row_limit", { table: options.table });
    for (const value of data) {
      const parsed = options.schema.safeParse(value);
      if (!parsed.success) throw new PurchasingReadError("read_unavailable", { cause: parsed.error });
      if (!options.inScope(parsed.data)) throw new PurchasingReadError("scope_mismatch");
      const id = custodyId.parse(parsed.data.id);
      if (cursor !== undefined && id <= cursor) throw new PurchasingReadError("cursor_invalid");
      cursor = id;
      rows.push(parsed.data);
    }
  }
}

/** How many rows a relation has right now. No rows are returned. */
export async function countRows(client: ReceivingDb, relation: VenueRelation): Promise<number> {
  const { count, error } = await relation.narrow(client.from(relation.table).select(relation.columns, { count: "exact", head: true }));
  if (error || typeof count !== "number") throw new PurchasingReadError("read_unavailable", { cause: error });
  return count;
}

/**
 * Refuses rows that no longer match the relation. For append-only relations
 * only: their rows are never changed or removed, so an equal count means that
 * nothing was added since the first page was read, and that no row was added
 * behind the page cursor.
 */
export async function assertUnchanged(client: ReceivingDb, relation: VenueRelation, rowsRead: number): Promise<void> {
  if (await countRows(client, relation) !== rowsRead) throw new PurchasingReadError("records_changed");
}

/** For relations that carry the owner and venue on the row itself. */
export function venueRows(scope: CustodyScope) {
  return {
    narrow: (query: ScopedQuery) => query.eq("owner_tenant_id", scope.tenantId).eq("venue_id", scope.venueId),
    inScope: (row: { owner_tenant_id: string; venue_id: string }) =>
      row.owner_tenant_id === scope.tenantId && row.venue_id === scope.venueId,
  };
}
