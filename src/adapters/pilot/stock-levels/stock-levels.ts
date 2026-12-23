import type { z } from "zod";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { SetupUnavailable, type SetupRpcOptions } from "@/adapters/pilot/setup/onboarding";
import {
  answersStockLevelSave, isStockLevelRefusal, saveStockLevelResultSchema, stockLevelsSchema,
  type SaveStockLevelRequest, type SaveStockLevelResult, type StockLevelRefusalCode, type StockLevels,
} from "@/domains/pilot/stock-levels/contract";

/** A refusal the database raised on purpose; the route answers its status and plain message. */
export class StockLevelRefusal extends Error {
  constructor(readonly code: StockLevelRefusalCode) {
    super(code);
    this.name = "StockLevelRefusal";
  }
}

// The grant gate is a try lock: it raises 40001 while a grant changes. A save is keyed, so sending it again is safe.
const RETRYABLE = new Set(["40001", "40P01", "55P03"]);
const ATTEMPTS = 4;
const defaultPause = (attempt: number) => new Promise<void>((resolve) => setTimeout(resolve, 40 * attempt + Math.floor(Math.random() * 40)));

type RpcResult = { data: unknown; error: { code?: string | null; message?: string | null } | null };

async function call<T>(client: ReceivingDb, name: string, args: Record<string, unknown>, schema: z.ZodType<T>, options: SetupRpcOptions = {}): Promise<T> {
  const rpc: (fn: string, params: Record<string, unknown>) => PromiseLike<RpcResult> = (fn, params) => client.rpc(fn, params);
  const attempts = options.attempts ?? ATTEMPTS;
  for (let attempt = 1; ; attempt += 1) {
    let result: RpcResult;
    try {
      result = await rpc(name, args);
    } catch (cause) {
      throw new SetupUnavailable(false, { cause });
    }
    const { data, error } = result;
    if (!error) {
      const parsed = schema.safeParse(data);
      if (!parsed.success) throw new SetupUnavailable(false, { cause: parsed.error });
      return parsed.data;
    }
    if (RETRYABLE.has(error.code ?? "")) {
      if (attempt >= attempts) throw new SetupUnavailable(true, { cause: error });
      await (options.pause ?? defaultPause)(attempt);
      continue;
    }
    const message = (error.message ?? "").trim();
    if (isStockLevelRefusal(message)) throw new StockLevelRefusal(message);
    throw new SetupUnavailable(false, { cause: error });
  }
}

type Venue = { businessId: string; venueId: string };
/** An answer about something else is never used, whatever the reason for it. */
const otherAnswer = () => new SetupUnavailable(false, { cause: new Error("stock_level_scope_mismatch") });
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Every listed wine of the venue that has a level; or, with a package, that one wine whether or not it has one. */
export async function readStockLevels(client: ReceivingDb, venue: Venue, packageId: string | null = null, options?: SetupRpcOptions): Promise<StockLevels> {
  const answer = await call(client, "pilot_read_stock_levels", { p_business_id: venue.businessId, p_venue_id: venue.venueId, p_package_id: packageId }, stockLevelsSchema, options);
  if (!same(answer.businessId, venue.businessId) || !same(answer.venueId, venue.venueId)) throw otherAnswer();
  if (packageId !== null && (answer.levels.length > 1 || answer.levels.some((level) => !same(level.packageId, packageId)))) throw otherAnswer();
  return answer;
}

/**
 * Sets or clears one wine's level, made from the version the person was looking at. The answer must be about that wine,
 * that number and the version that follows; anything else says nothing certain about this save.
 */
export async function saveStockLevel(client: ReceivingDb, input: SaveStockLevelRequest, options?: SetupRpcOptions): Promise<SaveStockLevelResult> {
  const answer = await call(client, "pilot_save_stock_level", {
    p_request_key: input.requestKey, p_business_id: input.businessId, p_venue_id: input.venueId, p_package_id: input.packageId,
    p_expected_version: input.expectedVersion, p_min_packages: input.minPackages,
  }, saveStockLevelResultSchema, options);
  if (!answersStockLevelSave(input, answer)) throw otherAnswer();
  return answer;
}
