import { z } from "zod";
import { custodyId, custodyScopeSchema, sameScope, type CustodyScope } from "./contract";
import { countSessionSchema, type CountSession } from "./count-session";
import { isDeviceFull, savingRoom } from "./count-storage-room";
import type { RecoveryStorage } from "./physical-recovery";

const targetSchema = z.record(custodyId, z.string().max(10));
const legacyCountFormSchema = z.strictObject({ version: z.literal(1), actorUserId: custodyId,
  session: countSessionSchema, openTargets: targetSchema, sealedTargets: targetSchema });
const lotTargetId = z.string().refine(value => {
  const parts = value.split(":");
  return parts.length === 2 && parts.every(part => custodyId.safeParse(part).success);
}, "Invalid lot and location identity");
export const countFormSchema = z.strictObject({ version: z.literal(2), actorUserId: custodyId,
  session: countSessionSchema, openTargets: targetSchema, sealedTargets: z.record(lotTargetId, z.string().max(10)) });
export type CountForm = z.infer<typeof countFormSchema>;
export function countFormKey(actorUserId: string, scope: CustodyScope) { return `terroir:count-form:v1:${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`; }
const key = countFormKey; // Keep the original storage namespace; reads never migrate or replace it.
export function countLotTargetKey(lot: { lotId: string; custodyLocationId: string }) { return `${lot.lotId}:${lot.custodyLocationId}`; }
export function freshCountForm(actorUserId: string, session: CountSession): CountForm {
  return { version: 2, actorUserId, session,
    openTargets: Object.fromEntries(session.bottles.map((bottle) => [bottle.bottleId, String(bottle.remainingMl)])),
    sealedTargets: Object.fromEntries(session.lots.map((lot) => [countLotTargetKey(lot), String(lot.packageCount)])) };
}
function parseRetained(raw: string): CountForm {
  const value: unknown = JSON.parse(raw);
  if (typeof value === "object" && value !== null && "version" in value && value.version === 1) {
    const legacy = legacyCountFormSchema.parse(value);
    if (new Set(legacy.session.lots.map(lot => lot.lotId)).size !== legacy.session.lots.length) throw new Error("ambiguous_legacy_count_locations");
    return countFormSchema.parse({ ...legacy, version: 2,
      sealedTargets: Object.fromEntries(legacy.session.lots.map(lot => [countLotTargetKey(lot), legacy.sealedTargets[lot.lotId] ?? ""])) });
  }
  return countFormSchema.parse(value);
}
/** The exact bytes and session of an older count that can't be read without guessing. Null for any other record. */
export function readLegacyAmbiguousForm(storage: RecoveryStorage | null, actorUserId: string, scope: CustodyScope): { raw: string; session: CountSession } | null {
  try { readCountFormSnapshot(storage, actorUserId, scope); return null; }
  catch (error) { if (!(error instanceof Error && error.message === "ambiguous_legacy_count_locations")) return null; }
  const raw = storage!.getItem(key(actorUserId, scope))!, legacy = legacyCountFormSchema.parse(JSON.parse(raw));
  return legacy.actorUserId === actorUserId && sameScope(legacy.session.scope, scope) ? { raw, session: legacy.session } : null;
}
/** Validate exact scope and retain original bytes for compare-before-write, including legacy forms. */
export function readCountFormSnapshot(storage: RecoveryStorage | null, actorUserId: string, scope: CustodyScope): { form: CountForm | null; raw: string | null } {
  if (!storage) throw new Error("storage_unavailable");
  const raw = storage.getItem(key(actorUserId, scope));
  if (raw === null) return { form: null, raw };
  const form = parseRetained(raw);
  if (form.actorUserId !== actorUserId || !sameScope(form.session.scope, scope)) throw new Error("count_context_mismatch");
  return { form, raw };
}
export function readCountForm(storage: RecoveryStorage | null, actorUserId: string, scope: CustodyScope): CountForm | null {
  return readCountFormSnapshot(storage, actorUserId, scope).form;
}
export type CountFormSave = "saved" | "full" | "failed";
function writeCountForm(storage: RecoveryStorage | null, value: CountForm): CountFormSave {
  if (!storage) return "failed";
  try {
    const form = countFormSchema.parse(value);
    const raw = JSON.stringify(form); const storageKey = key(form.actorUserId, form.session.scope);
    savingRoom(storage, form.actorUserId, form.session.scope, () => storage.setItem(storageKey, raw));
    return storage.getItem(storageKey) === raw ? "saved" : "failed";
  } catch (error) { return isDeviceFull(error) ? "full" : "failed"; }
}
export function saveCountForm(storage: RecoveryStorage | null, value: CountForm): boolean { return writeCountForm(storage, value) === "saved"; }
/** Synchronous compare-before-write; refuses corrupt, foreign or concurrently changed retained bytes. "full" when only room was missing. */
export function trySaveCountForm(storage: RecoveryStorage | null, value: CountForm, expectedRaw: string | null): CountFormSave {
  try {
    const previous = readCountFormSnapshot(storage, value.actorUserId, value.session.scope);
    return previous.raw === expectedRaw ? writeCountForm(storage, value) : "failed";
  } catch { return "failed"; }
}
export function saveCountFormAgainst(storage: RecoveryStorage | null, value: CountForm, expectedRaw: string | null): boolean {
  return trySaveCountForm(storage, value, expectedRaw) === "saved";
}

export function clearCountForm(storage: RecoveryStorage | null, actorUserId: string, scope: CustodyScope): boolean {
  if (!storage) return false;
  try { const storageKey = key(actorUserId, scope); storage.removeItem(storageKey); return storage.getItem(storageKey) === null; }
  catch { return false; }
}

const retirementSchema = z.strictObject({ version: z.literal(1), actorUserId: custodyId,
  scope: custodyScopeSchema, sessionIds: z.array(custodyId) });
function retirementKey(actorUserId: string, scope: CustodyScope) { return `${key(actorUserId, scope)}:retired`; }
/** Read all retained retirement history; never prune or rewrite it during recovery. */
export function readCountRetiredSessions(storage: RecoveryStorage | null, actorUserId: string, scope: CustodyScope): string[] {
  if (!storage) throw new Error("storage_unavailable");
  const raw = storage.getItem(retirementKey(actorUserId, scope));
  if (raw === null) return [];
  const record = retirementSchema.parse(JSON.parse(raw));
  if (record.actorUserId !== actorUserId || !sameScope(record.scope, scope)) throw new Error("count_context_mismatch");
  return record.sessionIds;
}
export function isCountSessionRetired(storage: RecoveryStorage | null, actorUserId: string, scope: CustodyScope, sessionId: string): boolean {
  return readCountRetiredSessions(storage, actorUserId, scope).includes(sessionId);
}
export function readCountRecoverySnapshot(storage: RecoveryStorage | null, actorUserId: string, scope: CustodyScope) {
  const retained = readCountFormSnapshot(storage, actorUserId, scope);
  const retiredSessions = readCountRetiredSessions(storage, actorUserId, scope);
  return { ...retained, retired: retained.form !== null && retiredSessions.includes(retained.form.session.sessionId) };
}
/** False when it couldn't be closed. A device that is still full after finished plans made room throws, so the caller can free more. */
export function retireCountSession(storage: RecoveryStorage | null, actorUserId: string, scope: CustodyScope, sessionId: string): boolean {
  if (!storage) return false;
  try {
    const storageKey = retirementKey(actorUserId, scope);
    const previous = storage.getItem(storageKey);
    const record = previous !== null ? retirementSchema.parse(JSON.parse(previous)) : { version: 1 as const, actorUserId, scope, sessionIds: [] as string[] };
    if (record.actorUserId !== actorUserId || !sameScope(record.scope, scope)) return false;
    const value = retirementSchema.parse({ ...record, sessionIds: [...new Set([...record.sessionIds, sessionId])] });
    const raw = JSON.stringify(value);
    if (storage.getItem(storageKey) !== previous) return false;
    savingRoom(storage, actorUserId, scope, () => storage.setItem(storageKey, raw));
    return storage.getItem(storageKey) === raw;
  } catch (error) { if (isDeviceFull(error)) throw error; return false; }
}
