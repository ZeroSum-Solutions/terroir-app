import type { z } from "zod";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { importCellarResultSchema, type CellarLine } from "@/domains/setup/cellar-import/contract";
import {
  addWinesResultSchema, createRestaurantResultSchema, isSetupRefusal, revokeResultSchema, setAccessResultSchema,
  setupStatusSchema, teamListSchema, venueResultSchema,
  type SetupRefusalCode,
} from "@/domains/setup/onboarding-contract";

/** A refusal the database raised on purpose; the route answers its status and plain message. */
export class SetupRefusal extends Error {
  constructor(readonly code: SetupRefusalCode) {
    super(code);
    this.name = "SetupRefusal";
  }
}

/** The outcome is not known (busy after retries, network, an answer that does not parse). */
export class SetupUnavailable extends Error {
  constructor(readonly retryable: boolean, options?: { cause?: unknown }) {
    super(retryable ? "setup_busy" : "setup_unavailable", options);
    this.name = "SetupUnavailable";
  }
}

// 0164's grant gate and 0167's place gate are non-blocking try locks: they raise 40001 while another
// transaction holds them. Every 0175 write is keyed or idempotent by state, so resending it is safe.
const RETRYABLE = new Set(["40001", "40P01", "55P03"]);
const ATTEMPTS = 4;

type RpcError = { code?: string | null; message?: string | null };
type Rpc = (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: RpcError | null }>;

export type SetupRpcOptions = { attempts?: number; pause?: (attempt: number) => Promise<void> };
const defaultPause = (attempt: number) => new Promise<void>((resolve) => setTimeout(resolve, 40 * attempt + Math.floor(Math.random() * 40)));

async function call<T>(client: ReceivingDb, name: string, args: Record<string, unknown>, schema: z.ZodType<T>, options: SetupRpcOptions = {}): Promise<T> {
  const rpc: Rpc = (fn, params) => client.rpc(fn, params);
  const attempts = options.attempts ?? ATTEMPTS;
  const pause = options.pause ?? defaultPause;
  for (let attempt = 1; ; attempt += 1) {
    let result: { data: unknown; error: RpcError | null };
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
    const message = (error.message ?? "").trim();
    if (RETRYABLE.has(error.code ?? "")) {
      if (attempt >= attempts) throw new SetupUnavailable(true, { cause: error });
      await pause(attempt);
      continue;
    }
    if (isSetupRefusal(message)) throw new SetupRefusal(message);
    throw new SetupUnavailable(false, { cause: error });
  }
}

export function readSetupStatus(client: ReceivingDb, options?: SetupRpcOptions) {
  return call(client, "pilot_setup_status", {}, setupStatusSchema, options);
}

export function createRestaurant(client: ReceivingDb, input: { requestKey: string; businessName: string; venueName: string; places: string[] }, options?: SetupRpcOptions) {
  return call(client, "pilot_setup_create_restaurant", {
    p_request_key: input.requestKey, p_business_name: input.businessName, p_venue_name: input.venueName, p_places: input.places,
  }, createRestaurantResultSchema, options);
}

export function addVenue(client: ReceivingDb, input: { requestKey: string; businessId: string; venueName: string; places: string[] }, options?: SetupRpcOptions) {
  return call(client, "pilot_setup_add_venue", {
    p_request_key: input.requestKey, p_business_id: input.businessId, p_venue_name: input.venueName, p_places: input.places,
  }, venueResultSchema, options);
}

export function updateVenue(client: ReceivingDb, input: { businessId: string; venueId: string; venueName: string | null; places: string[] }, options?: SetupRpcOptions) {
  return call(client, "pilot_setup_update_venue", {
    p_business_id: input.businessId, p_venue_id: input.venueId, p_venue_name: input.venueName, p_places: input.places,
  }, venueResultSchema, options);
}

export function addWines(client: ReceivingDb, input: { requestKey: string; businessId: string; venueId: string; wines: unknown[] }, options?: SetupRpcOptions) {
  return call(client, "pilot_setup_add_wines", {
    p_request_key: input.requestKey, p_business_id: input.businessId, p_venue_id: input.venueId, p_wines: input.wines,
  }, addWinesResultSchema, options);
}

export function importCellar(client: ReceivingDb, input: { businessId: string; venueId: string; fileSha256: string; fileName: string; currency: string; lines: CellarLine[] }, options?: SetupRpcOptions) {
  return call(client, "pilot_import_cellar", {
    p_business_id: input.businessId, p_venue_id: input.venueId, p_source: { sha256: input.fileSha256, name: input.fileName, currency: input.currency }, p_lines: input.lines,
  }, importCellarResultSchema, options);
}

export function readTeam(client: ReceivingDb, businessId: string, options?: SetupRpcOptions) {
  return call(client, "pilot_team_list", { p_business_id: businessId }, teamListSchema, options);
}

export function setTeamAccess(client: ReceivingDb, input: { businessId: string; venueId: string | null; email: string; role: string }, options?: SetupRpcOptions) {
  return call(client, "pilot_team_set_access", {
    p_business_id: input.businessId, p_venue_id: input.venueId, p_email: input.email, p_role: input.role,
  }, setAccessResultSchema, options);
}

export function revokeTeamAccess(client: ReceivingDb, input: { businessId: string; grantId: string }, options?: SetupRpcOptions) {
  return call(client, "pilot_team_revoke", { p_business_id: input.businessId, p_grant_id: input.grantId }, revokeResultSchema, options);
}
