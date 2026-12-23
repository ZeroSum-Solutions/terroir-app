import { runningLowCard, type BriefCard } from "@/domains/agents/brief";
import { wineLabel } from "@/domains/agents/tools/labels";
import type { CustodyScope } from "@/domains/custody/contract";
import { sealedOnHand } from "@/domains/pilot/stock-levels/on-hand";
import { readLots, readReversedReceipts } from "../purchasing/ledger-rows";
import { historyStockOf } from "../purchasing/stock";
import type { ReceivingDb } from "../receiving-catalog";
import type { StockSummaryRead } from "../stock-query";
import { readStockLevels } from "../stock-levels/stock-levels";

/**
 * Starts from the levels, not from the stock, so a wine with nothing left still shows. A venue without levels costs one
 * read. Deliveries are read before the stock: a delivery that lands in between is noticed instead of misread.
 */
export async function readRunningLow(client: ReceivingDb, scope: CustodyScope, stock: () => Promise<StockSummaryRead>): Promise<BriefCard | "inconclusive" | null> {
  const { levels } = await readStockLevels(client, { businessId: scope.tenantId, venueId: scope.venueId });
  const kept = levels.flatMap((level) => (level.minPackages === null ? [] : [{ ...level, minPackages: level.minPackages }]));
  if (kept.length === 0) return null;
  const [lots, reversed] = await Promise.all([readLots(client, scope), readReversedReceipts(client, scope)]);
  const seen = await stock();
  const onHand = sealedOnHand(kept.map((level) => level.packageId), {
    lots, reversedReceiptIds: new Set(reversed), stock: await historyStockOf(client, scope, seen),
  });
  return runningLowCard({
    venueId: scope.venueId, observedAt: seen.observation.completedAt,
    wines: kept.map((level) => ({
      packageId: level.packageId, label: wineLabel(level), packageKind: level.packageKind,
      minPackages: level.minPackages, levelVersion: level.levelVersion, onHand: onHand.get(level.packageId) ?? null,
    })),
  });
}
