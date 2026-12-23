import type { Operation } from "./load-stats";
import { MARKERS, receiptCount, wineLines, type TenantName, type TenantSize } from "./load-plan";

/** The receipts one page of the paged receipt screen holds. */
export const RECEIPT_PAGE = 50;

type Row = Record<string, unknown>;
const rowsOf = (answer: unknown, key?: string): Row[] | null => {
  const value = key === undefined ? answer : (answer as Row | null)?.[key];
  return Array.isArray(value) ? (value as Row[]) : null;
};

/**
 * What is missing from one answer, or null when it holds what was seeded: the
 * fewest rows it can have and one record known by name. Without this an empty
 * or cut answer would count as a fast one. The bounds hold for every version of
 * a screen's read: with finished bottles or without, by page or the whole list.
 */
export function shortAnswer(tenant: TenantName, size: TenantSize): (operation: Operation, n: number, answer: unknown) => string | null {
  const marker = MARKERS[tenant], [first] = wineLines(tenant, 1);
  const holds = (what: string, rows: Row[] | null, least: number): string | null =>
    rows === null ? `no list of ${what}` : rows.length < least ? `${rows.length} ${what}, expected at least ${least}` : null;
  const has = (what: string, rows: Row[] | null, known: (row: Row) => boolean) => (rows?.some(known) ? null : `${what} is not in it`);
  const totals = { lots: receiptCount(size), live: size.tracked.receipts * size.tracked.packages - size.poured - size.wasted };
  const checks: Record<Operation, (answer: unknown, n: number) => (string | null)[]> = {
    stock: (answer) => {
      const lots = rowsOf(answer, "lots"), bottles = rowsOf(answer, "bottles");
      const known = ({ identity }: Row) => (identity as Row | undefined)?.producerName === first.producer && (identity as Row).wineName === first.wine;
      return [holds("lots", lots, totals.lots), holds("bottles", bottles, totals.live), has(`${first.producer} ${first.wine}`, lots, known)];
    },
    sales: (answer) => {
      const sales = rowsOf(answer, "observations");
      return [holds("sales", sales, size.sales), holds("pours", rowsOf(answer, "events"), size.poured + size.open), holds("matches", rowsOf(answer, "links"), size.matched),
        // The wines a sale can be matched to: without them the screen is of no use, however fast.
        has(`${first.producer} ${first.wine} to sell`, rowsOf(answer, "packages"), (row) => String(row.label).startsWith(`${first.producer} · ${first.wine} · `)),
        has(`${marker} check 1`, sales, (row) => row.sourceRef === `${marker} check 1`)];
    },
    receipts: (answer) => {
      const paged = !Array.isArray(answer), rows = rowsOf(answer, paged ? "rows" : undefined);
      const planned = receiptCount(size);
      return [holds("receipt lines", rows, paged ? Math.min(planned, RECEIPT_PAGE) : planned),
        has(`a ${marker} delivery`, rows, (row) => new RegExp(`^${marker} delivery \\d+$`).test(String(row.sourceRef)))];
    },
    assistant: (answer, n) => {
      const text = String((answer as Row | null)?.text ?? "");
      // Every first question asks for one wine by name.
      const wanted = n === 0 ? `${first.producer} · ${first.wine}` : marker;
      return [text.includes(wanted) ? null : `${wanted} is not in it`, holds("cited records", rowsOf(answer, "evidence"), 1)];
    },
  };
  return (operation, n, answer) => checks[operation](answer, n).find((problem) => problem !== null) ?? null;
}
