import { micros } from "@/domains/pilot/reconciliation/contract";
import { parseInstant } from "./live-window-assemble";
import type { LotHistoryRow, StockMovementRow } from "./live-window-schemas";

/** When and how one lot arrived, from the same receive movements the calculation uses. */
export type LotReceipt = {
  lotId: string;
  packageId: string;
  receivedMicros: bigint;
  packages: number;
  /** Where the receipt put it. A delivery is taken back only when all of it stands here. */
  homePlace: string;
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
      lotId: lot.id, packageId: lot.package_id, packages: line.received_packages, homePlace: line.receipt.destination_location_id,
      receivedMicros: micros(parseInstant(found[0]?.occurred_at ?? line.receipt.received_at)),
      recorded: found.length === 1 && linesByReceipt.get(line.receipt_id)!.size === 1,
      reversedMicros: reversal ? micros(parseInstant(reversal.occurred_at)) : null,
    });
    byPackage.set(lot.package_id, list);
  }
  return byPackage;
}

/**
 * True when none of the lots that arrived by the closing cutoff was in stock at an earlier
 * instant: each arrived after it, had already been reversed, or was used up by then. That is an
 * opening of zero. A lot reversed later still counts as held, because its reversal then takes stock away.
 */
export function hadNoStockAt(
  lots: readonly LotReceipt[], atMicros: bigint, cutoffMicros: bigint, usedUp: (lot: LotReceipt) => boolean = () => false,
): boolean {
  const arrived = lots.filter((lot) => lot.receivedMicros <= cutoffMicros);
  return arrived.length > 0 && arrived.every((lot) => lot.receivedMicros > atMicros
    || (lot.reversedMicros !== null && lot.reversedMicros <= atMicros) || usedUp(lot));
}
