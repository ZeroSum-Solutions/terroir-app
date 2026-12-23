import { z } from "zod";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import { STOCK_ROW_CAP, StockTooLargeError } from "@/domains/custody/stock-read";

import { isFunctionMissing } from "./function-missing";

/** Up to the cap, every bottle once in id order and their number; past it, one more than the cap and no bottles. */
const answerSchema = z.strictObject({
  count: z.number().int().min(0).max(STOCK_ROW_CAP + 1),
  rows: z.array(z.looseObject({ bottle_id: custodyId, status: z.enum(["sealed", "open"]) })).max(STOCK_ROW_CAP),
}).refine(({ count, rows }) => rows.length === (count > STOCK_ROW_CAP ? 0 : count), "count and rows disagree")
  .refine(({ rows }) => rows.every((row, n) => n === 0 || rows[n - 1].bottle_id < row.bottle_id), "bottles repeat or are out of order");

/**
 * The venue's sealed and open bottles from `pilot_stock_live_bottles` (migration 0186): the rows of
 * `pilot_stock_bottles`, with the caller's access checked once instead of once a bottle, all of one moment.
 * A venue past the cap is refused by its count, without its bottles. Returns null when the function is not in
 * this database, so the caller reads the view instead; every other failure throws.
 */
export async function readLiveBottleAnswer(client: ReceivingDb, scope: CustodyScope): Promise<unknown[] | null> {
  const { data, error } = await client.rpc("pilot_stock_live_bottles", { p_business_id: scope.tenantId, p_venue_id: scope.venueId, p_cap: STOCK_ROW_CAP });
  if (error && isFunctionMissing(error, "pilot_stock_live_bottles")) return null;
  if (error) throw new Error("stock_read_unavailable", { cause: error });
  const answer = answerSchema.safeParse(data);
  if (!answer.success) throw new Error("stock_read_unavailable", { cause: answer.error });
  if (answer.data.count > STOCK_ROW_CAP) throw new StockTooLargeError();
  return answer.data.rows;
}
