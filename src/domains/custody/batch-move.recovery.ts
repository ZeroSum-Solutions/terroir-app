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
type Entry = { key: string; raw: string };
type Kept = Entry & { savedAt: number; sends?: number; request: BatchRequest };
/** `entries` is the exact text behind `pending`; `unreadable` that of entries under this person’s key that say nothing usable. */
export type BatchRecord = { pending: BatchRequest | null; entries: readonly Entry[]; unreadable: readonly Entry[] };
/** `sends` is written before every repeat, so a missing one means the request left this device once at most. */
const entrySchema = z.strictObject({ savedAt: z.number().int().nonnegative(), sends: z.number().int().min(2).optional(), request: batchRequestSchema });
const named = z.object({ actorUserId: z.string(), scope: custodyScopeSchema });

/**
 * Every unanswered request, oldest first. Each has its own entry; one kept under the single key of an earlier version
 * comes first. An entry that names another person or venue is left alone: it isn't offered here and never removed.
 */
function kept(action: BatchAction, user: string, scope: CustodyScope, storage: BatchStorage | null): { requests: Kept[]; unreadable: Entry[] } {
  if (!storage) throw new Error("batch_storage_unavailable");
  const single = batchKey(action, user, scope), keys: string[] = [], requests: Kept[] = [], unreadable: Entry[] = [];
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
  const pending = requests[0]?.request ?? null, canonical = pending && canonicalBatchRequest(pending);
  return { pending, entries: requests.filter(entry => canonicalBatchRequest(entry.request) === canonical).map(({ key, raw }) => ({ key, raw })), unreadable };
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
/**
 * Notes, before a kept request is sent again, that this isn’t its only send. Any later refusal then says nothing about
 * the other sends. The text changes every time, so what a person was shown before is no longer what is kept. False: not noted.
 */
export function markBatchRepeated(request: BatchRequest, storage = batchStorage()): boolean {
  try {
    const entries = entriesOf(request, storage), key = entryKey(request);
    const raw = JSON.stringify({ savedAt: Math.max(0, Math.min(...entries.map(entry => entry.savedAt))), sends: Math.max(...entries.map(entry => entry.sends ?? 1)) + 1, request: JSON.parse(canonicalBatchRequest(request)) as unknown });
    if (!entries.length) return false;
    storage!.setItem(key, raw);
    if (storage!.getItem(key) !== raw) return false;
    for (const entry of entries) if (entry.key !== key) storage!.removeItem(entry.key); // The single key of an earlier version has no room for the note.
    return true;
  } catch { return false; }
}
/**
 * The server refused this request. That settles a first send only while it is provably the only one: "kept" means it was
 * sent again meanwhile, so it may be recorded. "gone": another tab settled it. Call it while holding the turn.
 */
export function settleRefusedBatch(request: BatchRequest, repeat: boolean, storage = batchStorage()): "settled" | "kept" | "gone" {
  try {
    const entries = entriesOf(request, storage);
    if (!entries.length) return "gone";
    if (!repeat && entries.some(entry => entry.sends)) return "kept";
    settlePendingBatch(request, storage);
    return "settled";
  } catch { return "kept"; }
}
/** Forgets this request once its answer is known. Every other request stays. If it can't be forgotten, sending it again only repeats the answer. */
export function settlePendingBatch(request: BatchRequest, storage = batchStorage()): void {
  try { for (const entry of entriesOf(request, storage)) storage!.removeItem(entry.key); } catch { /* Kept: the next visit offers to check it again. */ }
}
/**
 * A person looked at the stock and gives up on finding out. Removes exactly the text they were shown, or nothing.
 * "gone": another tab dealt with it. "changed": something else is kept there now, so they have to look again.
 */
export function clearBatchRecord(shown: readonly Entry[], storage = batchStorage()): "cleared" | "gone" | "changed" | "failed" {
  try {
    const now = shown.map(({ key }) => storage!.getItem(key));
    if (now.every(raw => raw === null)) return "gone";
    if (now.some((raw, index) => raw !== shown[index].raw)) return "changed";
    for (const { key } of shown) storage!.removeItem(key);
    return shown.every(({ key }) => storage!.getItem(key) === null) ? "cleared" : "failed";
  } catch { return "failed"; }
}
