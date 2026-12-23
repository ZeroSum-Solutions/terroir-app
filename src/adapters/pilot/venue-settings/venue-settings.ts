import type { z } from "zod";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { SetupUnavailable, type SetupRpcOptions } from "@/adapters/pilot/setup/onboarding";
import {
  isVenueSettingsRefusal, saveVenueSettingsResultSchema, venueSettingsSchema,
  type SaveVenueSettingsResult, type VenueSettings, type VenueSettingsRefusalCode,
} from "@/domains/pilot/venue-settings/contract";
import type { SaveVenueSettingsRequest } from "@/domains/pilot/venue-settings/save-request";
import { venueCurrencyOf, type VenueCurrencyReader, type VenueScope } from "@/domains/pilot/venue-settings/currency-port";

/** A refusal the database raised on purpose; the route answers its status and plain message. */
export class VenueSettingsRefusal extends Error {
  constructor(readonly code: VenueSettingsRefusalCode) {
    super(code);
    this.name = "VenueSettingsRefusal";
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
    if (isVenueSettingsRefusal(message)) throw new VenueSettingsRefusal(message);
    throw new SetupUnavailable(false, { cause: error });
  }
}

export function readVenueSettings(client: ReceivingDb, scope: VenueScope, options?: SetupRpcOptions): Promise<VenueSettings> {
  return call(client, "pilot_read_venue_settings", { p_business_id: scope.businessId, p_venue_id: scope.venueId }, venueSettingsSchema, options);
}

/** Saves all three settings, made from the version the person was looking at. */
export function saveVenueSettings(client: ReceivingDb, input: SaveVenueSettingsRequest, options?: SetupRpcOptions): Promise<SaveVenueSettingsResult> {
  return call(client, "pilot_setup_save_venue_settings", {
    p_request_key: input.requestKey, p_business_id: input.businessId, p_venue_id: input.venueId,
    p_expected_version: input.expectedVersion, p_settings: input.settings,
  }, saveVenueSettingsResultSchema, options);
}

/** The currency port over the signed-in person's own session. */
export function venueCurrencyReader(client: ReceivingDb, options?: SetupRpcOptions): VenueCurrencyReader {
  return async (scope) => venueCurrencyOf(await readVenueSettings(client, scope, options));
}
