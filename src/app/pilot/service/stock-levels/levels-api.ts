import {
  saveStockLevelResultSchema, stockLevelsViewSchema,
  type SaveStockLevelResult, type StockLevel,
} from "@/domains/pilot/stock-levels/contract";
import { requestKeyFor, sendSetup, settleRequestKey } from "../../setup/setup-api";

export const STOCK_LEVELS_API = "/api/pilot/stock/levels";
/** One wine at one venue, as one signed-in account sees it. */
export type LevelTarget = { account: string; businessId: string; venueId: string; packageId: string };

export type LevelRead =
  | { kind: "ready"; level: StockLevel }
  /** Nothing to offer: this person may not set levels here, the wine is not on the venue's list, or this server has no levels (404). */
  | { kind: "hidden" }
  | { kind: "failed" };

/** The level as it is stored now. An answer for another account is never shown. */
export async function readLevel(target: LevelTarget, signal?: AbortSignal): Promise<LevelRead> {
  const { businessId, venueId, packageId } = target;
  const sent = await sendSetup(`${STOCK_LEVELS_API}?${new URLSearchParams({ businessId, venueId, packageId })}`, stockLevelsViewSchema, { signal });
  if (!sent.ok) return { kind: [401, 403, 404].includes(sent.status) ? "hidden" : "failed" };
  const { data } = sent, level = data.levels.find((item) => item.packageId === packageId);
  return data.accountId === target.account && data.canEdit && level ? { kind: "ready", level } : { kind: "hidden" };
}

export type LevelSaved =
  | { ok: true; data: SaveStockLevelResult }
  | { ok: false; message: string; current: LevelRead | null };

/**
 * Sends the level someone pressed Save for. Sending the same number from the same version again reuses its request key,
 * so a lost answer is given again and nothing is saved twice. A stale refusal comes with what is stored now.
 */
export async function saveLevel(target: LevelTarget, expectedVersion: number, minPackages: number | null, stillHere: () => boolean): Promise<LevelSaved | null> {
  const { account, ...wine } = target, slot = `stock-level:${wine.venueId}:${wine.packageId}`;
  const body = { ...wine, expectedVersion, minPackages };
  const sent = await sendSetup(STOCK_LEVELS_API, saveStockLevelResultSchema, { body: { ...body, requestKey: requestKeyFor(account, slot, body) } });
  if (!stillHere()) return null;
  settleRequestKey(account, slot, sent);
  if (sent.ok) return sent;
  if (sent.code !== "STOCK_LEVEL_STALE") return { ok: false, message: sent.message, current: null };
  const current = await readLevel(target);
  return stillHere() ? { ok: false, message: sent.message, current } : null;
}
