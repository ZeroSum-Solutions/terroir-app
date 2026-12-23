import { runningLowCard, type BriefCard } from "@/domains/agents/brief";
import { wineLabel } from "@/domains/agents/tools/labels";
import type { CustodyScope } from "@/domains/custody/contract";
import { sealedOnHand } from "@/domains/pilot/stock-levels/on-hand";
import { atOneMoment, readLedgerAndStock } from "../purchasing/one-moment";
import { PurchasingReadError } from "../purchasing/pages";
import type { ReceivingDb } from "../receiving-catalog";
import { readStockLevels } from "../stock-levels/stock-levels";

/** Only what is written while the stock is read matters here. A day also covers a database clock that runs behind. */
const WATCHED_MS = 86_400_000;

/**
 * Starts from the levels, not from the stock, so a wine with nothing left still shows. A venue without levels costs one
 * read. Deliveries and stock come from purchasing's own reader, which reads the stock itself, checks that nothing was
 * written meanwhile and tries once more: the stock the other cards share may be older than these deliveries.
 */
export async function readRunningLow(client: ReceivingDb, scope: CustodyScope, now: () => Date): Promise<BriefCard | "inconclusive" | null> {
  const { levels } = await readStockLevels(client, { businessId: scope.tenantId, venueId: scope.venueId });
  const kept = levels.flatMap((level) => (level.minPackages === null ? [] : [{ ...level, minPackages: level.minPackages }]));
  if (kept.length === 0) return null;
  const { onHand, observedAt } = await atOneMoment(async () => {
    const since = new Date(now().getTime() - WATCHED_MS).toISOString();
    const { stock, ...facts } = await readLedgerAndStock(client, scope, { since, includeCost: false, now });
    if (!stock) throw new PurchasingReadError("read_unavailable");
    return { onHand: sealedOnHand(kept.map((level) => level.packageId), { ...facts, stock }), observedAt: now().toISOString() };
  });
  return runningLowCard({
    venueId: scope.venueId, observedAt,
    wines: kept.map((level) => ({
      packageId: level.packageId, label: wineLabel(level), packageKind: level.packageKind,
      minPackages: level.minPackages, levelVersion: level.levelVersion, onHand: onHand.get(level.packageId) ?? null,
    })),
  });
}
