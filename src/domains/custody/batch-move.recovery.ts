import { z } from "zod";
import { batchRequestSchema, canonicalBatchRequest, type BatchAction, type BatchRequest } from "./batch-move";
import { custodyId, custodyScopeSchema, sameScope, type CustodyScope } from "./contract";

/**
 * A batch request is kept on this device from before it is sent until its answer is known. An unanswered one is
 * sent again with the same key, so the server either answers from its record or does the work once.
 */
export interface BatchStorage { readonly length: number; key(index: number): string | null; getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }

export function batchStorage(): BatchStorage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}
export function batchKey(action: BatchAction, user: string, scope: CustodyScope): string {
  const at = custodyScopeSchema.parse(scope);
  return `terroir:batch-stock:v1:${action}:${custodyId.parse(user)}:${at.actorId}:${at.tenantId}:${at.venueId}`;
}
type Kept = { key: string; savedAt: number; request: BatchRequest };
const entrySchema = z.strictObject({ savedAt: z.number().int().nonnegative(), request: batchRequestSchema });
/**
 * Every unanswered request, oldest first. Each has its own entry, so two tabs can't overwrite each other's. One kept
 * under the single key of an earlier version comes first. Throws when an entry can't be read or is someone else's.
 */
function keptBatches(action: BatchAction, user: string, scope: CustodyScope, storage: BatchStorage | null): Kept[] {
  if (!storage) throw new Error("batch_storage_unavailable");
  const single = batchKey(action, user, scope), keys: string[] = [], kept: Kept[] = [];
  for (let index = 0; index < storage.length; index++) { const key = storage.key(index); if (key === single || key?.startsWith(`${single}:`)) keys.push(key); }
  for (const key of keys) {
    const raw = storage.getItem(key);
    if (raw === null) continue;
    const value: unknown = JSON.parse(raw);
    const { savedAt, request } = key === single ? { savedAt: -1, request: batchRequestSchema.parse(value) } : entrySchema.parse(value);
    if (request.action !== action || request.actorUserId !== user || !sameScope(request.scope, scope) || key !== single && key !== entryKey(request)) throw new Error("batch_storage_mismatch");
    kept.push({ key, savedAt, request });
  }
  return kept.sort((a, b) => a.savedAt - b.savedAt || (a.key < b.key ? -1 : 1));
}
const entryKey = (request: BatchRequest) => `${batchKey(request.action, request.actorUserId, request.scope)}:${request.operationKey}`;
/** The oldest unanswered request, or null. Throws when what is stored can't be read or belongs to someone else. */
export function readPendingBatch(action: BatchAction, user: string, scope: CustodyScope, storage = batchStorage()): BatchRequest | null {
  return keptBatches(action, user, scope, storage)[0]?.request ?? null;
}
/**
 * Keeps a request before it is sent, and refuses a new one while another is unanswered. It looks again after saving:
 * of two tabs saving at once, at least one then sees the other and takes its own request back, unsent.
 */
export function keepPendingBatch(request: BatchRequest, storage = batchStorage()): void {
  const kept = () => keptBatches(request.action, request.actorUserId, request.scope, storage), raw = canonicalBatchRequest(request);
  const same = (entry: Kept) => canonicalBatchRequest(entry.request) === raw;
  const before = kept();
  // One that is kept already may have been sent, so it is never taken back.
  if (before.some(same)) return;
  if (before.length) throw new Error("batch_already_pending");
  const key = entryKey(request), entry = JSON.stringify({ savedAt: Date.now(), request: JSON.parse(raw) as unknown });
  storage!.setItem(key, entry);
  if (storage!.getItem(key) !== entry) throw new Error("batch_storage_refused");
  if (kept().some(other => !same(other))) { storage!.removeItem(key); throw new Error("batch_already_pending"); }
}
/** Forgets this request once its answer is known. Every other request stays. If it can't be forgotten, sending it again only repeats the answer. */
export function settlePendingBatch(request: BatchRequest, storage = batchStorage()): void {
  try {
    const raw = canonicalBatchRequest(request);
    for (const entry of keptBatches(request.action, request.actorUserId, request.scope, storage)) if (canonicalBatchRequest(entry.request) === raw) storage!.removeItem(entry.key);
  } catch { /* Kept: the next visit offers to check it again. */ }
}
