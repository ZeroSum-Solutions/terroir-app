import {
  BRIEF_KINDS,
  briefSchema,
  countOverdueCard,
  openTooLongCard,
  varianceCard,
  type Brief,
  type BriefCard,
  type BriefKind,
  type VarianceInput,
} from "@/domains/agents/brief";
import { wineLabel } from "@/domains/agents/tools/labels";
import type { CustodyScope } from "@/domains/custody/contract";
import { OpenBottleAgeError, readBottleOpenings, readVenueStock } from "../open-bottle-age";
import { PurchasingReadError } from "../purchasing/pages";
import type { ReceivingDb } from "../receiving-catalog";
import { readLiveReconciliationWindow, type LiveReconciliationView } from "../reconciliation";
import type { StockSummaryRead } from "../stock-query";
import { readLastCount } from "./last-count";
import { readRunningLow } from "./running-low";

/** What this person may do at the venue. Each kind of card is read only for someone whose role includes it. */
export type BriefAccess = { reconcilePos: boolean; service: boolean; count: boolean; /** Owners and managers: the people who may set a level. */ stockLevels: boolean };

/** One source may take this long. It is shorter than the wait on Today, so a source that hangs costs one card, not all. */
export const SOURCE_READ_MS = 10_000;

/**
 * The parts of the comparison one card needs. Null when the venue has nothing to compare, and
 * "inconclusive" when it has counts and not one of them could be compared. A difference is used only when its row names the two counts it was measured between. Without them
 * it may span an undone count, an uncounted delivery or an uncounted bottle, so the whole source is
 * refused: a gap that is not real is worse than none.
 */
export function varianceInput(view: LiveReconciliationView, scope: CustodyScope): VarianceInput | "inconclusive" | null {
  // Without sales the gap would be every glass sold, so a comparison that left them out is not evidence.
  if (view.windowSource === "empty") return null;
  if (view.inputSha256 === null || !view.posIncluded || view.packages.every((pkg) => pkg.status !== "available")) return "inconclusive";
  return {
    venueId: scope.venueId, cutoff: view.cutoff, inputSha256: view.inputSha256,
    gaps: view.packages.flatMap((pkg) => {
      if (pkg.status !== "available") return [];
      if (!("window" in pkg) || !pkg.window) throw new Error("variance_window_missing");
      return [{ packageId: pkg.packageId, label: pkg.label, countedMl: pkg.counted, unexplainedMl: pkg.unexplained, countedAt: pkg.count.countedAt }];
    }),
  };
}

async function readVariance(client: ReceivingDb, scope: CustodyScope, now: () => Date): Promise<BriefCard | "inconclusive" | null> {
  const input = varianceInput(await readLiveReconciliationWindow(client, scope, { includePos: true }, now), scope);
  return input === null || input === "inconclusive" ? input : varianceCard(input);
}

async function readOpenTooLong(client: ReceivingDb, scope: CustodyScope, stock: () => Promise<StockSummaryRead>, now: () => Date): Promise<BriefCard | null> {
  const { bottles, observation } = await stock();
  const open = bottles.filter((row) => row.bottle.status === "open" && row.bottle.remainingMl > 0);
  const openings = await readBottleOpenings(client, scope, open.map((row) => row.bottle.bottleId));
  const openedAt = new Map(openings.map((row) => [row.bottleId, row.openedAt]));
  return openTooLongCard({
    venueId: scope.venueId, observedAt: observation.completedAt,
    bottles: open.map((row) => ({
      bottleId: row.bottle.bottleId, label: wineLabel(row.identity), place: row.locationLabel,
      remainingMl: row.bottle.remainingMl, openedAt: openedAt.get(row.bottle.bottleId) ?? null,
    })),
  }, now());
}

async function readCountOverdue(client: ReceivingDb, scope: CustodyScope, stock: () => Promise<StockSummaryRead>, now: () => Date): Promise<BriefCard | null> {
  const lastCount = await readLastCount(client, scope);
  if (lastCount) return countOverdueCard({ venueId: scope.venueId, lastCount, stock: null }, now());
  const { bottles, lots, observation } = await stock();
  return countOverdueCard({
    venueId: scope.venueId, lastCount: null,
    stock: {
      sealedBottles: lots.reduce((sum, lot) => sum + lot.packageCount, 0),
      openBottles: bottles.filter((row) => row.bottle.status === "open" && row.bottle.remainingMl > 0).length,
      observedAt: observation.completedAt,
    },
  }, now());
}

async function withinLimit<T>(read: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("brief_source_timeout"), { name: "TimeoutError" })), SOURCE_READ_MS);
  });
  try {
    return await Promise.race([read, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** The venue has more records than a source reads in one answer. Asking again gives the same, so it is not a failure to retry. */
const reachedLimit = (error: unknown): boolean => (error instanceof PurchasingReadError && error.code === "row_limit")
  || (error instanceof OpenBottleAgeError && error.message === "open_age_limit_exceeded")
  || (error instanceof Error && error.message === "stock_projection_too_large");

/**
 * Every card for one venue, read on the caller's own session. The sources are read apart from each
 * other: one that fails or takes too long is reported "unavailable", one that meets a read limit
 * "limit_reached", and the others still answer.
 * `onSourceFailure` hears why, because the answer itself is a success and says nothing to a log.
 */
export async function readBrief(
  client: ReceivingDb, scope: CustodyScope, access: BriefAccess,
  now: () => Date = () => new Date(), onSourceFailure: (error: unknown) => void = () => undefined,
): Promise<Brief> {
  // Two kinds may need the stock list; running_low reads its own beside the deliveries. It is read at most once, and only if one of them asks.
  let stockRead: Promise<StockSummaryRead> | undefined;
  const stock = () => (stockRead ??= readVenueStock(client, scope, now));
  const readers: Record<BriefKind, { allowed: boolean; read: () => Promise<BriefCard | "inconclusive" | null> }> = {
    variance: { allowed: access.reconcilePos, read: () => readVariance(client, scope, now) },
    open_too_long: { allowed: access.service, read: () => readOpenTooLong(client, scope, stock, now) },
    running_low: { allowed: access.stockLevels, read: () => readRunningLow(client, scope, now) },
    count_overdue: { allowed: access.count, read: () => readCountOverdue(client, scope, stock, now) },
  };
  const results = await Promise.all(BRIEF_KINDS.map(async (kind) => {
    const { allowed, read } = readers[kind];
    if (!allowed) return { kind, state: "not_permitted" as const, card: null };
    try {
      const card = await withinLimit(read());
      return card === "inconclusive" ? { kind, state: card, card: null } : { kind, state: "ready" as const, card };
    } catch (error) {
      onSourceFailure(error);
      return { kind, state: reachedLimit(error) ? "limit_reached" as const : "unavailable" as const, card: null };
    }
  }));
  return briefSchema.parse({
    asOf: now().toISOString(),
    sources: Object.fromEntries(results.map(({ kind, state }) => [kind, state])),
    cards: results.flatMap(({ card }) => (card ? [card] : [])),
  });
}
