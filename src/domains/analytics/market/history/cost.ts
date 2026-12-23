import { PurchasingHistoryError, type CostMovement, type CostPoint } from "./contract";
import { compareInstants, isoInstant } from "./instant";

const ZERO = BigInt(0);

/** Signed percentage with one decimal place, halves rounded away from zero. */
function percentChange(change: bigint, previous: bigint): string | null {
  if (previous === ZERO) return null;
  const size = change < ZERO ? -change : change;
  const tenths = (size * BigInt(2000) + previous) / (previous * BigInt(2));
  const text = `${tenths / BigInt(10)}.${tenths % BigInt(10)}`;
  return change < ZERO && tenths !== ZERO ? `-${text}` : text;
}

export type DatedCost = CostPoint & { recordedAt: string };

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Newest delivery first. Deliveries at one instant keep the order they were recorded in. */
const newestFirst = (a: DatedCost, b: DatedCost) =>
  compareInstants(b.receivedAt, a.receivedAt)
  || compareInstants(b.recordedAt, a.recordedAt)
  || compare(b.receiptId, a.receiptId);

/**
 * The latest delivery cost of one package against the one before it. Costs of
 * reversed receipts must already be left out. Two currencies are never
 * converted or subtracted.
 */
export function costMovement(costs: readonly DatedCost[]): CostMovement {
  if (new Set(costs.map((cost) => cost.receiptId)).size !== costs.length) throw new PurchasingHistoryError("cost_invalid");
  const [latest, previous] = [...costs].sort(newestFirst).map(({ amountMinor, currency, receiptId, receivedAt }) =>
    ({ amountMinor, currency, receiptId, receivedAt: isoInstant(receivedAt) }));
  if (!latest) return { state: "no_cost" };
  if (!previous) return { state: "no_comparison", latest };
  if (latest.currency !== previous.currency) return { state: "currency_mismatch", latest, previous };
  const before = BigInt(previous.amountMinor);
  const change = BigInt(latest.amountMinor) - before;
  return { state: "compared", latest, previous, changeMinor: change.toString(), changePercent: percentChange(change, before) };
}
