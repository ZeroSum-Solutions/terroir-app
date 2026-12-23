import type { PurchasingRow } from "@/domains/analytics/market/history";
import { vintageWord } from "../service/service-words";

/** Groups in the order a buyer needs them. Nothing here is worked out: rows are sorted by the figures the server sent. */
export const GROUPS = ["none_left", "lasting", "stock_unknown", "not_enough_history", "no_usage"] as const;
export type PurchasingGroup = (typeof GROUPS)[number];

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
const exact = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Known to be nothing at all. Unknown stock is never treated as none. */
export const noneOnHand = (row: PurchasingRow) => row.onHand.state === "known" && row.onHand.ml === 0;

export function groupOf(row: PurchasingRow): PurchasingGroup {
  // A wine that was poured and is gone comes first, even at a venue too new for a days-left figure.
  if (row.usageMl > 0 && noneOnHand(row)) return "none_left";
  return row.daysOfSupply.state === "known" ? "lasting" : row.daysOfSupply.state;
}

/** "Less than 0.1" arrives as 0.1 with a mark, and is shorter than a plain 0.1. */
function daysRank(row: PurchasingRow): number {
  if (row.daysOfSupply.state !== "known") return 0;
  return row.daysOfSupply.underOneTenth ? 0 : row.daysOfSupply.days;
}

/** Within one group: known to be gone, then fewest days left, then the one poured more, then name. */
function compareRows(a: PurchasingRow, b: PurchasingRow): number {
  return Number(noneOnHand(b)) - Number(noneOnHand(a)) || daysRank(a) - daysRank(b) || b.usageMl - a.usageMl
    || collator.compare(a.producerName, b.producerName) || collator.compare(a.wineName, b.wineName)
    || (a.vintageYear ?? 0) - (b.vintageYear ?? 0) || a.volumeMl - b.volumeMl || exact(a.packageId, b.packageId);
}

/** Groups that hold a wine, in order. The input is not changed. */
export function groupRows(rows: readonly PurchasingRow[]): { group: PurchasingGroup; rows: PurchasingRow[] }[] {
  return GROUPS.map((group) => ({ group, rows: rows.filter((row) => groupOf(row) === group).sort(compareRows) }))
    .filter((entry) => entry.rows.length > 0);
}

const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Every word typed must be in the producer, wine, vintage or size. */
export function searchRows(rows: readonly PurchasingRow[], query: string): PurchasingRow[] {
  const terms = fold(query).split(/\s+/).filter(Boolean);
  return rows.filter((row) => {
    const fields = [row.producerName, row.wineName, vintageWord(row), `${row.volumeMl}ml`].map(fold);
    return terms.every((term) => fields.some((field) => field.includes(term)));
  });
}
