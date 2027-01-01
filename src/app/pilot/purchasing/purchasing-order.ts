import type { PurchasingRow } from "@/domains/analytics/market/history";
import { foldSearchText } from "@/lib/pilot/fold-search-text";
import { vintageWord } from "../service/service-words";

/** Groups in the order a buyer needs them. Nothing here is worked out: rows are sorted by the figures the server sent. */
export const GROUPS = ["none_left", "lasting", "stock_unknown", "not_enough_history", "no_usage"] as const;
export type PurchasingGroup = (typeof GROUPS)[number];
export type PurchasingFilter = "all" | PurchasingGroup | "cost_up";

export type IndexedPurchasingRow = {
  row: PurchasingRow;
  group: PurchasingGroup;
  costUp: boolean;
  fields: readonly string[];
};

export type PurchasingFilterCounts = {
  all: number;
  byGroup: Record<PurchasingGroup, number>;
  costUp: number;
};

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
const exact = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Known to be nothing at all. Unknown stock is never treated as none. */
export const noneOnHand = (row: PurchasingRow) => row.onHand.state === "known" && row.onHand.ml === 0;

/** True when the server included a compared cost movement whose amount increased. */
export function isCostUp(row: PurchasingRow): boolean {
  if (row.cost?.state !== "compared") return false;
  const raw = row.cost.changeMinor.trim();
  if (!/^-?\d+$/.test(raw)) return false;
  return BigInt(raw) > BigInt(0);
}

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

/** Precomputes folded fields, group, and cost-up state once per loaded row list. */
export function indexPurchasingRows(rows: readonly PurchasingRow[]): IndexedPurchasingRow[] {
  return rows.map((row) => ({
    row,
    group: groupOf(row),
    costUp: isCostUp(row),
    fields: [row.producerName, row.wineName, vintageWord(row), `${row.volumeMl}ml`, `${row.volumeMl} ml`].map(foldSearchText),
  }));
}

/** Every word typed must be in the producer, wine, vintage or size. */
export function matchIndexedRows(indexed: readonly IndexedPurchasingRow[], query: string): IndexedPurchasingRow[] {
  const terms = foldSearchText(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...indexed];
  return indexed.filter(({ fields }) => terms.every((term) => fields.some((field) => field.includes(term))));
}

/** Convenience wrapper over pre-indexed search for direct callers and unit tests. */
export function searchRows(rows: readonly PurchasingRow[], query: string): PurchasingRow[] {
  return matchIndexedRows(indexPurchasingRows(rows), query).map(({ row }) => row);
}

export function countPurchasingFilters(entries: readonly IndexedPurchasingRow[]): PurchasingFilterCounts {
  const byGroup: Record<PurchasingGroup, number> = {
    none_left: 0,
    lasting: 0,
    stock_unknown: 0,
    not_enough_history: 0,
    no_usage: 0,
  };
  let costUp = 0;
  for (const entry of entries) {
    byGroup[entry.group] += 1;
    if (entry.costUp) costUp += 1;
  }
  return { all: entries.length, byGroup, costUp };
}

export function filterIndexedRows(entries: readonly IndexedPurchasingRow[], filter: PurchasingFilter): PurchasingRow[] {
  if (filter === "all") return entries.map(({ row }) => row);
  if (filter === "cost_up") return entries.filter((entry) => entry.costUp).map(({ row }) => row);
  return entries.filter((entry) => entry.group === filter).map(({ row }) => row);
}

/** Reconciles persisted search/filter/open state when refreshed or period-changed figures arrive. */
export function reconcilePurchasingView<T extends { query: string; filter: PurchasingFilter; open: string | null }>(
  view: T,
  rows: readonly PurchasingRow[],
): T {
  const hasCostData = rows.some((row) => row.cost !== undefined);
  const filter: PurchasingFilter = view.filter === "cost_up" && rows.length > 0 && !hasCostData ? "all" : view.filter;
  let open = view.open;
  if (open !== null) {
    const visible = filterIndexedRows(matchIndexedRows(indexPurchasingRows(rows), view.query), filter);
    if (!visible.some((row) => row.packageId === open)) open = null;
  }
  if (filter === view.filter && open === view.open) return view;
  return { ...view, filter, open };
}
