import {
  answersStockLevelSave, saveStockLevelResultSchema, sealedWords, stockLevelsViewSchema,
  type SaveStockLevelRequest, type SaveStockLevelResult, type StockLevel, type StockLevelsView,
} from "@/domains/pilot/stock-levels/contract";
import { limitRead } from "@/lib/pilot/read-fetch";
import { sendSetup, type Sent } from "../../setup/setup-api";

export const STOCK_LEVELS_API = "/api/pilot/stock/levels";
/** After this long without an answer, a save counts as unanswered: it may or may not have been recorded. */
export const SAVE_LIMIT_MS = 20_000;
export type LevelVenue = { account: string; businessId: string; venueId: string };
/** One wine at one venue, as one signed-in account sees it. */
export type LevelTarget = LevelVenue & { packageId: string };

/** "at least 6 sealed bottles", or "no level". */
export const levelWords = (level: Pick<StockLevel, "minPackages" | "packageKind">) =>
  (level.minPackages === null ? "no level" : `at least ${sealedWords(level.minPackages, level.packageKind)}`);

/** Nothing to offer: this person may not set levels here, the wine is not on the venue's list, or this server has no levels (404). */
type NotShown = { kind: "hidden" } | { kind: "failed" };
export type LevelRead = { kind: "ready"; level: StockLevel } | NotShown;
export type LevelsRead = { kind: "ready"; levels: StockLevel[] } | NotShown;

async function read(venue: LevelVenue, packageId: string | null, signal?: AbortSignal): Promise<{ kind: "ready"; view: StockLevelsView } | NotShown> {
  const { account, businessId, venueId } = venue;
  const query = new URLSearchParams({ businessId, venueId, ...(packageId === null ? {} : { packageId }) });
  let sent: Sent<StockLevelsView>;
  try {
    sent = await limitRead((limited) => sendSetup(`${STOCK_LEVELS_API}?${query}`, stockLevelsViewSchema, { signal: limited }), signal);
  } catch { return { kind: "failed" }; }
  if (!sent.ok) return { kind: [401, 403, 404].includes(sent.status) ? "hidden" : "failed" };
  const view = sent.data;
  // An answer for another account is never shown. One about another venue or wine is a failed read.
  if (view.accountId !== account) return { kind: "hidden" };
  if (view.businessId !== businessId || view.venueId !== venueId) return { kind: "failed" };
  return view.canEdit ? { kind: "ready", view } : { kind: "hidden" };
}

/** The level of one wine as it is stored now. */
export async function readLevel({ packageId, ...venue }: LevelTarget, signal?: AbortSignal): Promise<LevelRead> {
  const answer = await read(venue, packageId, signal);
  if (answer.kind !== "ready") return answer;
  const { levels } = answer.view;
  if (levels.length === 0) return { kind: "hidden" };
  return levels.length === 1 && levels[0].packageId === packageId ? { kind: "ready", level: levels[0] } : { kind: "failed" };
}

/** Every wine of the venue that has a level, with stock or without. */
export async function readLevels(venue: LevelVenue, signal?: AbortSignal): Promise<LevelsRead> {
  const answer = await read(venue, null, signal);
  return answer.kind === "ready" ? { kind: "ready", levels: answer.view.levels } : answer;
}

export type LevelSaved =
  | { kind: "saved"; data: SaveStockLevelResult }
  /** No answer, or one that does not answer this save. It may be stored; only the same request again, or a look, settles it. */
  | { kind: "unknown"; signedOut: boolean }
  | { kind: "stale" | "denied" | "refused"; message: string };

const UNAVAILABLE = "Terroir is unavailable right now. Nothing was saved. Try again in a moment.";

/** Sends one save exactly as given. Never throws, and never waits longer than the limit. */
export async function sendLevel(request: SaveStockLevelRequest): Promise<LevelSaved> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<null>((resolve) => { timer = setTimeout(() => { resolve(null); controller.abort(); }, SAVE_LIMIT_MS); });
  const sent = await Promise.race([sendSetup(STOCK_LEVELS_API, saveStockLevelResultSchema, { body: request, signal: controller.signal }), limit]);
  clearTimeout(timer);
  if (sent === null) return { kind: "unknown", signedOut: false };
  if (sent.ok) return answersStockLevelSave(request, sent.data) ? { kind: "saved", data: sent.data } : { kind: "unknown", signedOut: false };
  // The route checks the session again after the work, so even a sign-in answer may follow a stored save.
  if ([0, 401, 408, 429].includes(sent.status) || sent.status >= 500) return { kind: "unknown", signedOut: sent.status === 401 };
  return { kind: sent.code === "STOCK_LEVEL_STALE" ? "stale" : sent.status === 403 ? "denied" : "refused",
    message: sent.code.startsWith("HTTP_") ? UNAVAILABLE : sent.message };
}

const CHANGED = "terroir:stock-level-changed";
/** Tells the other places on this page that show this wine's level to read it again. */
export function announceLevelChange(target: LevelTarget, from: string): void {
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: { venueId: target.venueId, packageId: target.packageId, from } }));
}
export function onLevelChange(venueId: string, changed: (packageId: string, from: string) => void): () => void {
  const heard = (event: Event) => {
    const { detail } = event as CustomEvent<{ venueId: string; packageId: string; from: string }>;
    if (detail.venueId === venueId) changed(detail.packageId, detail.from);
  };
  window.addEventListener(CHANGED, heard);
  return () => window.removeEventListener(CHANGED, heard);
}
