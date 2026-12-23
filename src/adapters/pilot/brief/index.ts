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
import { readBottleOpenings, readVenueStock } from "../open-bottle-age";
import type { ReceivingDb } from "../receiving-catalog";
import { readLiveReconciliationWindow, type LiveReconciliationView } from "../reconciliation";
import type { StockSummaryRead } from "../stock-query";
import { readLastCount } from "./last-count";

/** What this person may do at the venue. Each kind of card is read only for someone whose role includes it. */
export type BriefAccess = { reconcilePos: boolean; service: boolean; count: boolean };

/** The parts of the comparison one card needs, or null when it gave no answer to build on. */
export function varianceInput(view: LiveReconciliationView, scope: CustodyScope): VarianceInput | null {
  // Without sales the gap would be every glass sold, so a comparison that left them out is not evidence.
  if (view.status === "unavailable" || view.windowSource === "empty" || !view.posIncluded) return null;
  return {
    venueId: scope.venueId, cutoff: view.cutoff, inputSha256: view.inputSha256,
    gaps: view.packages.flatMap((pkg) => (pkg.status === "available" ? [{
      packageId: pkg.packageId, label: pkg.label, countedMl: pkg.counted, unexplainedMl: pkg.unexplained, countedAt: pkg.count.countedAt,
    }] : [])),
  };
}

async function readVariance(client: ReceivingDb, scope: CustodyScope, now: () => Date): Promise<BriefCard | null> {
  const input = varianceInput(await readLiveReconciliationWindow(client, scope, { includePos: true }, now), scope);
  return input && varianceCard(input);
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

/**
 * Every card for one venue, read on the caller's own session. The sources are read apart from each
 * other: one that fails is reported "unavailable" and the others still answer.
 */
export async function readBrief(client: ReceivingDb, scope: CustodyScope, access: BriefAccess, now: () => Date = () => new Date()): Promise<Brief> {
  // Two kinds may need the stock list. It is read at most once, and only if one of them asks.
  let stockRead: Promise<StockSummaryRead> | undefined;
  const stock = () => (stockRead ??= readVenueStock(client, scope, now));
  const readers: Record<BriefKind, { allowed: boolean; read: () => Promise<BriefCard | null> }> = {
    variance: { allowed: access.reconcilePos, read: () => readVariance(client, scope, now) },
    open_too_long: { allowed: access.service, read: () => readOpenTooLong(client, scope, stock, now) },
    count_overdue: { allowed: access.count, read: () => readCountOverdue(client, scope, stock, now) },
  };
  const results = await Promise.all(BRIEF_KINDS.map(async (kind) => {
    const { allowed, read } = readers[kind];
    if (!allowed) return { kind, state: "not_permitted" as const, card: null };
    try {
      return { kind, state: "ready" as const, card: await read() };
    } catch {
      return { kind, state: "unavailable" as const, card: null };
    }
  }));
  return briefSchema.parse({
    asOf: now().toISOString(),
    sources: Object.fromEntries(results.map(({ kind, state }) => [kind, state])),
    cards: results.flatMap(({ card }) => (card ? [card] : [])),
  });
}
