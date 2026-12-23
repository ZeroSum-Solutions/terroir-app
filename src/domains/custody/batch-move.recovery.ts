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
type Kept = { key: string; raw: string; savedAt: number; request: BatchRequest };
/** `unreadable` holds the exact text of entries under this person's key that say nothing usable. */
export type BatchRecord = { pending: BatchRequest | null; unreadable: readonly { key: string; raw: string }[] };
const entrySchema = z.strictObject({ savedAt: z.number().int().nonnegative(), request: batchRequestSchema });
const named = z.object({ actorUserId: z.string(), scope: custodyScopeSchema });

/**
 * Every unanswered request, oldest first. Each has its own entry; one kept under the single key of an earlier version
 * comes first. An entry that names another person or venue is left alone: it isn't offered here and never removed.
 */
function kept(action: BatchAction, user: string, scope: CustodyScope, storage: BatchStorage | null): { requests: Kept[]; unreadable: { key: string; raw: string }[] } {
  if (!storage) throw new Error("batch_storage_unavailable");
  const single = batchKey(action, user, scope), keys: string[] = [], requests: Kept[] = [], unreadable: { key: string; raw: string }[] = [];
  for (let index = 0; index < storage.length; index++) { const key = storage.key(index); if (key === single || key?.startsWith(`${single}:`)) keys.push(key); }
  for (const key of keys) {
    const raw = storage.getItem(key);
    if (raw === null) continue;
    let value: unknown = null;
    try { value = JSON.parse(raw); } catch { /* Counted as unreadable below. */ }
    const owner = named.safeParse(key === single ? value : (value as { request?: unknown } | null)?.request);
    if (owner.success && (owner.data.actorUserId !== user || !sameScope(owner.data.scope, scope))) continue;
    const entry = key === single ? batchRequestSchema.transform(request => ({ savedAt: -1, request })).safeParse(value) : entrySchema.safeParse(value);
    if (entry.success && entry.data.request.action === action && (key === single || key === entryKey(entry.data.request))) requests.push({ key, raw, ...entry.data });
    else unreadable.push({ key, raw });
  }
  return { requests: requests.sort((a, b) => a.savedAt - b.savedAt || (a.key < b.key ? -1 : 1)), unreadable };
}
const entryKey = (request: BatchRequest) => `${batchKey(request.action, request.actorUserId, request.scope)}:${request.operationKey}`;
const entriesOf = (request: BatchRequest, storage: BatchStorage | null) => {
  const raw = canonicalBatchRequest(request);
  return kept(request.action, request.actorUserId, request.scope, storage).requests.filter(entry => canonicalBatchRequest(entry.request) === raw);
};

/** What this device keeps for one kind of batch. Throws only when storage can't be read at all. */
export function readBatchRecord(action: BatchAction, user: string, scope: CustodyScope, storage = batchStorage()): BatchRecord {
  const { requests, unreadable } = kept(action, user, scope, storage);
  return { pending: requests[0]?.request ?? null, unreadable };
}
/** Every unanswered request of one kind that can be read, oldest first. Other work has to look at all of them. */
export function readKeptBatches(action: BatchAction, user: string, scope: CustodyScope, storage = batchStorage()): BatchRequest[] {
  return kept(action, user, scope, storage).requests.map(entry => entry.request);
}
/** The oldest unanswered request that can be read, or null. */
export function readPendingBatch(action: BatchAction, user: string, scope: CustodyScope, storage = batchStorage()): BatchRequest | null {
  return readBatchRecord(action, user, scope, storage).pending;
}
/** Only a request that is still kept, exactly as it was sent, may be sent again. */
export function isBatchKept(request: BatchRequest, storage = batchStorage()): boolean {
  return entriesOf(request, storage).length > 0;
}
/**
 * Keeps a new request before it is sent, and refuses while another of its kind is kept. Call it while holding the
 * person's stock turn: that is what stops two tabs from both finding nothing kept.
 */
export function keepPendingBatch(request: BatchRequest, storage = batchStorage()): void {
  const raw = canonicalBatchRequest(request), before = kept(request.action, request.actorUserId, request.scope, storage);
  if (before.requests.length) throw new Error("batch_already_pending");
  if (before.unreadable.length) throw new Error("batch_storage_unreadable");
  const key = entryKey(request), entry = JSON.stringify({ savedAt: Date.now(), request: JSON.parse(raw) as unknown });
  storage!.setItem(key, entry);
  if (storage!.getItem(key) !== entry) throw new Error("batch_storage_refused");
}
/** Forgets this request once its answer is known. Every other request stays. If it can't be forgotten, sending it again only repeats the answer. */
export function settlePendingBatch(request: BatchRequest, storage = batchStorage()): void {
  try { for (const entry of entriesOf(request, storage)) storage!.removeItem(entry.key); } catch { /* Kept: the next visit offers to check it again. */ }
}
/** A person looked at the stock and gives up on finding out. Removes exactly what they were shown; true when it is gone. */
export function clearBatchRecord(shown: { request: BatchRequest } | { unreadable: BatchRecord["unreadable"] }, storage = batchStorage()): boolean {
  if (!storage) return false;
  try {
    const entries: readonly { key: string; raw: string }[] = "request" in shown ? entriesOf(shown.request, storage) : shown.unreadable;
    for (const { key, raw } of entries) if (storage.getItem(key) === raw) storage.removeItem(key);
    return entries.every(({ key, raw }) => storage.getItem(key) !== raw);
  } catch { return false; }
}
