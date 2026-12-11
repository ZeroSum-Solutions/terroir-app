import { z } from "zod";

import {
  custodyId, custodyScopeSchema, parseContract, sameScope, type CustodyScope,
} from "@/domains/custody/contract";
import {
  projectCostFreeStockRows, stockDisplayRowSchema, type StockDisplayRow,
} from "@/domains/custody/stock-projection";

export const OFFLINE_LOOKUP_VERSION = 1;
export const OFFLINE_LOOKUP_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const PREFIX = "terroir:offline-lookup:v1:";
const timestamp = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const offlineSessionSchema = z.strictObject({
  ...custodyScopeSchema.shape, sessionId: custodyId,
});
export type OfflineDisplaySession = z.infer<typeof offlineSessionSchema>;
export const offlineProjectionSchema = z.strictObject({
  version: z.literal(OFFLINE_LOOKUP_VERSION), session: offlineSessionSchema,
  issuedAtMs: timestamp, expiresAtMs: timestamp, asOfMs: timestamp,
  rows: z.array(stockDisplayRowSchema).max(1000),
}).superRefine((projection, ctx) => {
  const validLease = projection.asOfMs <= projection.issuedAtMs
    && projection.expiresAtMs > projection.issuedAtMs
    && projection.expiresAtMs - projection.asOfMs <= OFFLINE_LOOKUP_MAX_AGE_MS;
  const validScopes = projection.rows.every((row) => row.tenantId === projection.session.tenantId
    && row.venueId === projection.session.venueId);
  const bottleIds = projection.rows.flatMap((row) => row.openBottles.map((bottle) => bottle.bottleId));
  if (!validLease || !validScopes || new Set(bottleIds).size !== bottleIds.length) {
    ctx.addIssue({ code: "custom", message: "Invalid scoped lookup projection" });
  }
});
export type OfflineLookupProjection = z.infer<typeof offlineProjectionSchema>;
const cacheSchema = z.strictObject({
  version: z.literal(1), projection: offlineProjectionSchema, lastReadAtMs: timestamp,
}).refine((cache) => cache.lastReadAtMs >= cache.projection.issuedAtMs
  && cache.lastReadAtMs < cache.projection.expiresAtMs);
type Cache = z.infer<typeof cacheSchema>;
export type LookupStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
export type OfflineDenial = "storage_failure" | "invalid_projection" | "session_mismatch" | "expired" | "clock_rollback";
export type OfflineLookupResult =
  | { status: "available"; rows: StockDisplayRow[]; scope: CustodyScope; asOfMs: number; expiresAtMs: number }
  | { status: "denied"; reason: OfflineDenial };

export function offlineLookupKey(currentScope: unknown): string {
  const scope = parseContract(custodyScopeSchema, currentScope);
  return `${PREFIX}${scope.actorId}:${scope.tenantId}:${scope.venueId}`;
}

function scopeOf(session: OfflineDisplaySession): CustodyScope {
  return { actorId: session.actorId, tenantId: session.tenantId, venueId: session.venueId };
}

/** Server adapter supplies the authenticated session and lease; this constructor grants no access. */
export function createOfflineLookupProjection(input: {
  session: unknown; issuedAtMs: number; expiresAtMs: number; asOfMs: number; rows: readonly unknown[];
}): OfflineLookupProjection {
  const session = parseContract(offlineSessionSchema, input.session);
  return parseContract(offlineProjectionSchema, {
    version: 1, session, issuedAtMs: input.issuedAtMs, expiresAtMs: input.expiresAtMs,
    asOfMs: input.asOfMs, rows: projectCostFreeStockRows(input.rows, scopeOf(session)),
  });
}

function denial(cache: Cache, session: OfflineDisplaySession, now: number): OfflineDenial | null {
  if (!sameScope(cache.projection.session, session) || cache.projection.session.sessionId !== session.sessionId) {
    return "session_mismatch";
  }
  if (!timestamp.safeParse(now).success) return "invalid_projection";
  if (now < cache.lastReadAtMs || now < cache.projection.issuedAtMs) return "clock_rollback";
  if (now >= cache.projection.expiresAtMs) return "expired";
  return null;
}

/** Persistence/readback must pass before this projection can be offered offline. */
export function storeOfflineLookup(
  storage: LookupStorage | null, value: unknown, currentSession: unknown, now: number,
): { ok: true } | { ok: false; reason: OfflineDenial } {
  if (!storage) return { ok: false, reason: "storage_failure" };
  const session = offlineSessionSchema.safeParse(currentSession);
  const projection = offlineProjectionSchema.safeParse(value);
  if (!session.success || !projection.success) return { ok: false, reason: "invalid_projection" };
  const cache = { version: 1 as const, projection: projection.data, lastReadAtMs: now };
  const reason = denial(cache, session.data, now);
  if (reason) return { ok: false, reason };
  if (!cacheSchema.safeParse(cache).success) return { ok: false, reason: "invalid_projection" };
  try {
    const key = offlineLookupKey(scopeOf(session.data));
    const existingRaw = storage.getItem(key);
    if (existingRaw !== null) {
      const existing = cacheSchema.safeParse(JSON.parse(existingRaw));
      if (!existing.success) return { ok: false, reason: "invalid_projection" };
      if (now < existing.data.lastReadAtMs) return { ok: false, reason: "clock_rollback" };
    }
    const raw = JSON.stringify(cache);
    storage.setItem(key, raw);
    return storage.getItem(key) === raw ? { ok: true } : { ok: false, reason: "storage_failure" };
  } catch {
    return { ok: false, reason: "storage_failure" };
  }
}

/** Cached display eligibility is never a capability, stock freshness or write authorization. */
export function readOfflineLookup(
  storage: LookupStorage | null, currentSession: unknown, now: number,
): OfflineLookupResult {
  const session = offlineSessionSchema.safeParse(currentSession);
  if (!session.success) return { status: "denied", reason: "session_mismatch" };
  if (!storage) return { status: "denied", reason: "storage_failure" };
  try {
    const key = offlineLookupKey(scopeOf(session.data));
    const raw = storage.getItem(key);
    if (raw === null) return { status: "denied", reason: "invalid_projection" };
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return { status: "denied", reason: "invalid_projection" }; }
    const cache = cacheSchema.safeParse(parsed);
    if (!cache.success) return { status: "denied", reason: "invalid_projection" };
    const reason = denial(cache.data, session.data, now);
    if (reason) return { status: "denied", reason };
    const updated = JSON.stringify({ ...cache.data, lastReadAtMs: now });
    storage.setItem(key, updated);
    if (storage.getItem(key) !== updated) return { status: "denied", reason: "storage_failure" };
    return { status: "available", rows: cache.data.projection.rows, scope: scopeOf(session.data),
      asOfMs: cache.data.projection.asOfMs, expiresAtMs: cache.data.projection.expiresAtMs };
  } catch {
    return { status: "denied", reason: "storage_failure" };
  }
}

/** Call on login/sign-out BEFORE admitting offline display. Failure must keep it denied. */
export function purgeOfflineLookupOnSessionBoundary(storage: LookupStorage | null): boolean {
  if (!storage) return false;
  try {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    for (const key of keys) {
      storage.removeItem(key);
      if (storage.getItem(key) !== null) return false;
    }
    return true;
  } catch {
    return false;
  }
}
