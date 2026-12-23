import { micros } from "@/domains/pilot/reconciliation/contract";
import { parseInstant } from "./live-window-assemble";
import type { LotHistoryRow, StockMovementRow } from "./live-window-schemas";

/** When and how one lot arrived, from the same receive movements the calculation uses. */
export type LotReceipt = {
  lotId: string;
  packageId: string;
  receivedMicros: bigint;
  packages: number;
  /** True only when one receive movement states this lot's quantity, so the calculation counts it. */
  recorded: boolean;
  reversedMicros: bigint | null;
};

export function buildLotReceipts(
  lots: readonly LotHistoryRow[],
  movements: readonly StockMovementRow[],
): Map<string, LotReceipt[]> {
  const linesByReceipt = new Map<string, Set<string>>();
  for (const { disposition: { line } } of lots) {
    linesByReceipt.set(line.receipt_id, (linesByReceipt.get(line.receipt_id) ?? new Set()).add(line.id));
  }
  const receives = new Map<string, StockMovementRow[]>();
  const reversals = new Map<string, StockMovementRow>();
  for (const row of movements) {
    if (row.kind === "receive") receives.set(row.receipt_id, [...receives.get(row.receipt_id) ?? [], row]);
    else if (row.reverses_movement_id) reversals.set(row.reverses_movement_id, row);
  }
  const byPackage = new Map<string, LotReceipt[]>();
  for (const lot of lots) {
    const { line } = lot.disposition;
    const found = receives.get(line.receipt_id) ?? [];
    const reversal = found[0] && reversals.get(found[0].id);
    const list = byPackage.get(lot.package_id) ?? [];
    list.push({
      lotId: lot.id, packageId: lot.package_id, packages: line.received_packages,
      receivedMicros: micros(parseInstant(found[0]?.occurred_at ?? line.receipt.received_at)),
      recorded: found.length === 1 && linesByReceipt.get(line.receipt_id)!.size === 1,
      reversedMicros: reversal ? micros(parseInstant(reversal.occurred_at)) : null,
    });
    byPackage.set(lot.package_id, list);
  }
  return byPackage;
}

/**
 * Lots that arrived by the closing cutoff and were still in stock then. A wine whose every
 * such lot arrived after some instant had none before it: that is an opening of zero.
 */
export function lotsHeldBy(lots: readonly LotReceipt[], cutoffMicros: bigint): LotReceipt[] {
  return lots.filter((lot) => lot.receivedMicros <= cutoffMicros
    && (lot.reversedMicros === null || lot.reversedMicros > cutoffMicros));
}
