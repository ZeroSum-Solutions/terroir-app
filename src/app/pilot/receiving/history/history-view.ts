import type { ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import { mergeReceiptRows } from "@/domains/pilot/receiving/history-groups";
import { receiptsWithCorrections, type ReceiptCorrection } from "@/domains/pilot/receiving/receipt-corrections";
import type { HistoryFilter, ReceiptCostView, ReceiptHistoryPage } from "@/domains/pilot/receiving/history-page";

/** The costs of one receipt as this person sees them. "unread" means they may see costs, but these could not be read. */
export type KnownCosts = ReceiptCostView[] | "unread";

/** What is known of one receipt's correction, and of the count it took over. "unread" means it could not be read. */
export type KnownCorrection = { correction: ReceiptCorrection | null; carriedPackages: number | null } | "unread";

/** The receipts on screen: every page read so far for one search. Costs live here, in memory, and nowhere else. */
export type HistoryView = {
  filter: HistoryFilter;
  rows: ReceiptHistoryRow[];
  /** Receipt id to the id of the receipt that replaced it. */
  replacedBy: Map<string, string>;
  permissions: ReceiptHistoryPage["permissions"];
  /** Null for a person who may not see costs. */
  costs: Map<string, KnownCosts> | null;
  /** For receipts that were corrected, or that replaced another. */
  corrections: Map<string, KnownCorrection>;
  nextCursor: string | null;
};

const idsOf = (rows: readonly ReceiptHistoryRow[]) => new Set(rows.map((row) => row.receiptId));

function costsOf(page: ReceiptHistoryPage): HistoryView["costs"] {
  if (page.costs === undefined) return null;
  const costs = new Map<string, KnownCosts>();
  for (const id of idsOf(page.rows)) costs.set(id, page.costs === null ? "unread" : page.costs.filter((cost) => cost.receiptId === id));
  return costs;
}

function correctionsOf({ rows, corrections }: ReceiptHistoryPage): HistoryView["corrections"] {
  return new Map(receiptsWithCorrections(rows).map((id) => [id, corrections ? {
    correction: corrections.corrections.find((item) => item.receiptId === id) ?? null,
    carriedPackages: corrections.carried.find((item) => item.receiptId === id)?.countedPackages ?? null } : "unread"]));
}

export function firstView(filter: HistoryFilter, page: ReceiptHistoryPage): HistoryView {
  return { filter, rows: page.rows, replacedBy: new Map(page.replacements.map((link) => [link.receiptId, link.replacedBy])),
    permissions: page.permissions, costs: costsOf(page), corrections: correctionsOf(page), nextCursor: page.nextCursor };
}

/** Takes every amount off the view: the person no longer has the right to see them. */
export function withoutCosts<View extends HistoryView | null>(view: View): View {
  return view?.costs ? { ...view, costs: null } : view;
}
/** The same, when any of these answers came without costs. */
export function withoutLostCosts(view: HistoryView, answers: readonly (ReceiptHistoryPage | null)[]): HistoryView {
  return answers.some((answer) => answer && answer.costs === undefined) ? withoutCosts(view) : view;
}

/** The rights of a newer answer over receipts it did not read again. */
export function withRightsOf(view: HistoryView, answer: ReceiptHistoryPage): HistoryView {
  return { ...withoutLostCosts(view, [answer]), permissions: answer.permissions };
}

/** Lays newer reads over the view. Rights come from the newest read, so a lost cost right removes every amount already shown. */
function overlay(view: HistoryView, page: ReceiptHistoryPage): HistoryView {
  const fresh = firstView(view.filter, page);
  return { ...view, rows: mergeReceiptRows(view.rows, page.rows), replacedBy: new Map([...view.replacedBy, ...fresh.replacedBy]),
    permissions: page.permissions, costs: fresh.costs && new Map([...(view.costs ?? []), ...fresh.costs]),
    corrections: new Map([...view.corrections, ...fresh.corrections]) };
}

export function withOlderPage(view: HistoryView, page: ReceiptHistoryPage): HistoryView {
  return { ...overlay(view, page), nextCursor: page.nextCursor };
}

/**
 * The view after a correction: the newest page again and the corrected receipt
 * itself, which may be far down the list. When the newest page no longer meets
 * what was loaded, receipts between them were never read, so the list starts
 * again from the newest page and "Show older receipts" goes on from there.
 */
export function refreshedView(view: HistoryView, newest: ReceiptHistoryPage, corrected: ReceiptHistoryPage | null): HistoryView {
  const loaded = idsOf(view.rows), meets = newest.nextCursor === null || newest.rows.some((row) => loaded.has(row.receiptId));
  const next = meets ? overlay(view, newest) : firstView(view.filter, newest);
  return corrected && idsOf(next.rows).has(corrected.rows[0]?.receiptId) ? overlay(next, corrected) : next;
}
