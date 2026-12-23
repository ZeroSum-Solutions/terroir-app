import type { z } from "zod";

import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";

export type PurchasingReadErrorCode = "read_unavailable" | "scope_mismatch" | "cursor_invalid" | "row_limit";

export class PurchasingReadError extends Error {
  constructor(readonly code: PurchasingReadErrorCode, options?: ErrorOptions) {
    super(code, options);
    this.name = "PurchasingReadError";
  }
}

const PAGE_SIZE = 1000;

type Row = { id: string };
type ScopedQuery = ReturnType<ReturnType<ReceivingDb["from"]>["select"]>;

/**
 * Every row of one relation in id order. A short page is not an end marker (a
 * hosted row cap below the page size would cut it silently), so the read stops
 * only on an empty page. More than `maxRows` is refused, never cut.
 */
export async function readEveryPage<T extends Row>(options: {
  client: ReceivingDb; table: string; columns: string; schema: z.ZodType<T>; maxRows: number;
  narrow: (query: ScopedQuery) => ScopedQuery;
  inScope: (row: T) => boolean;
}): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | undefined;
  for (;;) {
    let query = options.narrow(options.client.from(options.table).select(options.columns));
    if (cursor !== undefined) query = query.gt("id", cursor);
    const { data, error } = await query.order("id").range(0, PAGE_SIZE - 1);
    if (error || !Array.isArray(data)) throw new PurchasingReadError("read_unavailable", { cause: error });
    if (data.length === 0) return rows;
    if (rows.length + data.length > options.maxRows) throw new PurchasingReadError("row_limit");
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

/** For relations that carry the owner and venue on the row itself. */
export function venueRows(scope: CustodyScope) {
  return {
    narrow: (query: ScopedQuery) => query.eq("owner_tenant_id", scope.tenantId).eq("venue_id", scope.venueId),
    inScope: (row: { owner_tenant_id: string; venue_id: string }) =>
      row.owner_tenant_id === scope.tenantId && row.venue_id === scope.venueId,
  };
}
