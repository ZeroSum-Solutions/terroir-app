import { saveStockLevelRequestSchema, type SaveStockLevelRequest } from "@/domains/pilot/stock-levels/contract";
import { readDraft, saveDraft } from "../../setup/setup-api";
import type { LevelTarget } from "./levels-api";

/**
 * A save whose answer never arrived, kept whole with its request key, per account, venue and wine, from before it is
 * sent until its answer is known. Sending the same request again can only repeat the answer or do the work once. It
 * lives in this tab's storage, or in memory when storage refuses it, so closing the wine and opening it again finds it.
 */
const inMemory = new Map<string, string>();
const slotOf = (target: LevelTarget) => `stock-level:${target.businessId}:${target.venueId}:${target.packageId}`;
const memoryKey = (target: LevelTarget) => `${target.account}:${slotOf(target)}`;

export function pendingLevel(target: LevelTarget): SaveStockLevelRequest | null {
  const text = inMemory.get(memoryKey(target)) ?? readDraft(target.account, slotOf(target));
  if (text === null) return null;
  try {
    const kept = saveStockLevelRequestSchema.parse(JSON.parse(text));
    if (kept.businessId === target.businessId && kept.venueId === target.venueId && kept.packageId === target.packageId) return kept;
  } catch { /* Not a request this page can send again. */ }
  saveDraft(target.account, slotOf(target), null);
  return null;
}

export function keepPendingLevel(target: LevelTarget, request: SaveStockLevelRequest): void {
  const text = JSON.stringify(request);
  saveDraft(target.account, slotOf(target), text);
  if (readDraft(target.account, slotOf(target)) === text) inMemory.delete(memoryKey(target));
  else inMemory.set(memoryKey(target), text);
}

/** Forgets this one request. A newer one that took its place stays. */
export function settlePendingLevel(target: LevelTarget, request: SaveStockLevelRequest): void {
  if (pendingLevel(target)?.requestKey !== request.requestKey) return;
  inMemory.delete(memoryKey(target));
  saveDraft(target.account, slotOf(target), null);
}
