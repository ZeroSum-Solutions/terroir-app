import { batchRequestSchema, canonicalBatchRequest, type BatchAction, type BatchRequest } from "./batch-move";
import { custodyId, custodyScopeSchema, sameScope, type CustodyScope } from "./contract";

/**
 * A batch request is kept on this device from before it is sent until its answer is known. An unanswered one is
 * sent again with the same key, so the server either answers from its record or does the work once.
 */
export interface BatchStorage { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }

export function batchStorage(): BatchStorage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}
export function batchKey(action: BatchAction, user: string, scope: CustodyScope): string {
  const at = custodyScopeSchema.parse(scope);
  return `terroir:batch-stock:v1:${action}:${custodyId.parse(user)}:${at.actorId}:${at.tenantId}:${at.venueId}`;
}
/** The unanswered request, or null. Throws when what is stored can't be read or belongs to someone else. */
export function readPendingBatch(action: BatchAction, user: string, scope: CustodyScope, storage = batchStorage()): BatchRequest | null {
  if (!storage) throw new Error("batch_storage_unavailable");
  const raw = storage.getItem(batchKey(action, user, scope));
  if (raw === null) return null;
  const request = batchRequestSchema.parse(JSON.parse(raw));
  if (request.action !== action || request.actorUserId !== user || !sameScope(request.scope, scope)) throw new Error("batch_storage_mismatch");
  return request;
}
/** Keeps a request before it is sent. A different unanswered request, for example from another tab, is never replaced. */
export function keepPendingBatch(request: BatchRequest, storage = batchStorage()): void {
  const key = batchKey(request.action, request.actorUserId, request.scope), raw = canonicalBatchRequest(request);
  const current = readPendingBatch(request.action, request.actorUserId, request.scope, storage);
  if (current && canonicalBatchRequest(current) !== raw) throw new Error("batch_already_pending");
  storage!.setItem(key, raw);
  if (storage!.getItem(key) !== raw) throw new Error("batch_storage_refused");
}
/** Forgets this request once its answer is known. Another tab's request stays. If it can't be forgotten, sending it again only repeats the answer. */
export function settlePendingBatch(request: BatchRequest, storage = batchStorage()): void {
  try {
    const key = batchKey(request.action, request.actorUserId, request.scope);
    if (storage?.getItem(key) === canonicalBatchRequest(request)) storage.removeItem(key);
  } catch { /* Kept: the next visit offers to check it again. */ }
}
