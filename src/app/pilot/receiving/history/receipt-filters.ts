import { receiptsOf, type HistoryReceipt } from "@/domains/pilot/receiving/history-groups";

import type { HistoryView } from "./history-view";

export type ReceiptStatusFilter = "all" | "active" | "reversed" | "replacement" | "no_cost";

export type ReceiptStatusOption = {
  id: Exclude<ReceiptStatusFilter, "all">;
  label: string;
  count: number;
};

const LABELS: Record<Exclude<ReceiptStatusFilter, "all">, string> = {
  active: "Active",
  reversed: "Reversed",
  replacement: "Replacements",
  no_cost: "No cost",
};

export function receiptFilterLabel(filter: Exclude<ReceiptStatusFilter, "all">): string {
  return LABELS[filter];
}

export function matchesReceiptFilter(
  receipt: HistoryReceipt,
  view: HistoryView,
  filter: ReceiptStatusFilter,
): boolean {
  const [first] = receipt.lines;
  if (!first) return false;
  switch (filter) {
    case "all":
      return true;
    case "active":
      return !first.reversed;
    case "reversed":
      return first.reversed;
    case "replacement":
      return Boolean(first.correctsReceiptId);
    case "no_cost": {
      if (!view.costs) return false;
      const known = view.costs.get(receipt.receiptId);
      return Array.isArray(known) && known.length === 0;
    }
  }
}

/**
 * Returns status filter options that actually narrow the loaded receipts (plus any
 * currently selected option, except `no_cost` when cost visibility is absent).
 */
export function availableReceiptFilters(
  view: HistoryView,
  selected: ReceiptStatusFilter,
): { total: number; options: ReceiptStatusOption[] } {
  const loaded = receiptsOf(view.rows);
  const total = loaded.length;
  if (total < 2 && selected === "all") return { total, options: [] };

  const candidates: Exclude<ReceiptStatusFilter, "all">[] = view.costs
    ? ["active", "reversed", "replacement", "no_cost"]
    : ["active", "reversed", "replacement"];

  const options: ReceiptStatusOption[] = [];
  for (const id of candidates) {
    let count = 0;
    for (const receipt of loaded) {
      if (matchesReceiptFilter(receipt, view, id)) count += 1;
    }
    const narrows = total >= 2 && count > 0 && count < total;
    if (narrows || id === selected) {
      options.push({ id, label: LABELS[id], count });
    }
  }
  return { total, options };
}

/** Filters `view.rows` to whole receipts matching `filter`. */
export function filterHistoryView(view: HistoryView, filter: ReceiptStatusFilter): HistoryView {
  if (filter === "all") return view;
  const keep = new Set(
    receiptsOf(view.rows)
      .filter((receipt) => matchesReceiptFilter(receipt, view, filter))
      .map((receipt) => receipt.receiptId),
  );
  return { ...view, rows: view.rows.filter((row) => keep.has(row.receiptId)) };
}
