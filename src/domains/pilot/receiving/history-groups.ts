import type { ReceiptHistoryRow } from "./history";

export type HistoryReceipt = { receiptId: string; lines: ReceiptHistoryRow[] };
export type HistoryGroup = { key: string; sourceRef: string; day: string; receipts: HistoryReceipt[] };

/** Newest first, then the wines of one receipt in a fixed order: the order the pages are read in. */
function newestFirst(a: ReceiptHistoryRow, b: ReceiptHistoryRow): number {
  // Past the millisecond the database's own text decides: it is always UTC and drops trailing zeros.
  return Date.parse(b.receivedAt) - Date.parse(a.receivedAt)
    || (a.receivedAt === b.receivedAt ? 0 : a.receivedAt < b.receivedAt ? 1 : -1)
    || (a.receiptId === b.receiptId ? 0 : a.receiptId < b.receiptId ? 1 : -1)
    || (a.packageId < b.packageId ? -1 : a.packageId > b.packageId ? 1 : 0);
}

/** Adds receipts to a list. A receipt read again replaces the earlier copy whole, so a reversal shows and nothing doubles. */
export function mergeReceiptRows(rows: readonly ReceiptHistoryRow[], fresh: readonly ReceiptHistoryRow[]): ReceiptHistoryRow[] {
  const replaced = new Set(fresh.map((row) => row.receiptId));
  return [...rows.filter((row) => !replaced.has(row.receiptId)), ...fresh].sort(newestFirst);
}

export function receiptsOf(rows: readonly ReceiptHistoryRow[]): HistoryReceipt[] {
  const receipts = new Map<string, ReceiptHistoryRow[]>();
  for (const row of rows) {
    const lines = receipts.get(row.receiptId);
    if (lines) lines.push(row); else receipts.set(row.receiptId, [row]);
  }
  return [...receipts].map(([receiptId, lines]) => ({ receiptId, lines }));
}

/** The calendar day of a moment on the reader’s clock, as YYYY-MM-DD. */
function localDay(iso: string, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

/**
 * Receipts that share an invoice reference and a received day, in the order of
 * their newest receipt. A group says only that: the same reference on one day
 * is not proof of one delivery or one supplier.
 */
export function groupByInvoice(rows: readonly ReceiptHistoryRow[], timeZone?: string): HistoryGroup[] {
  const groups = new Map<string, HistoryGroup>();
  for (const receipt of receiptsOf(rows)) {
    const { sourceRef, receivedAt } = receipt.lines[0];
    const day = localDay(receivedAt, timeZone), key = JSON.stringify([day, sourceRef]);
    const group = groups.get(key);
    if (group) group.receipts.push(receipt); else groups.set(key, { key, sourceRef, day, receipts: [receipt] });
  }
  return [...groups.values()];
}

/** "Mon 21 Dec 2026" for a YYYY-MM-DD day. */
export function dayWords(day: string, locale?: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" })
    .format(new Date(Date.UTC(year, month - 1, date)));
}

/** The moment a YYYY-MM-DD day starts on this device’s clock, `plusDays` later. Null when it is not a day. */
export function startOfLocalDay(day: string, plusDays = 0): string | null {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!parts || Number(parts[1]) < 1000) return null;
  const start = new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]) + plusDays);
  return Number.isNaN(start.getTime()) ? null : start.toISOString();
}
