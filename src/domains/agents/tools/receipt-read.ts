import type { ToolScope } from "./context";
import { ToolRefusal } from "./contract";
import { assertScoped, type ReceiptBound, type ReceiptLineRow, type ToolPorts } from "./ports";

const ATTEMPTS = 2;

/** Every field a count or a reversal depends on, in a fixed order. */
function fingerprint(rows: readonly ReceiptLineRow[]): string {
  return JSON.stringify([...rows]
    .map((row) => [row.receiptId, row.packageId, row.packageCount, row.receivedAt, row.correctsReceiptId,
      row.reversed, row.reversedAt, row.correctionEventId])
    .sort((a, b) => `${a[0]}:${a[1]}`.localeCompare(`${b[0]}:${b[1]}`)));
}

/**
 * A replacement receipt and its original are written in one operation, so a
 * read that shows the replacement next to an original that is still active saw
 * two moments. So does a reversal without its time or event.
 */
function coherent(rows: readonly ReceiptLineRow[]): boolean {
  const active = new Set(rows.filter((row) => !row.reversed).map((row) => row.receiptId));
  return rows.every((row) => (row.correctsReceiptId === null || !active.has(row.correctsReceiptId))
    && (row.reversed ? row.reversedAt !== null && row.correctionEventId !== null
      : row.reversedAt === null && row.correctionEventId === null));
}

/**
 * The venue's receipt lines in `bound`, read twice and compared (reversal state included)
 * the way the physical-stock read is: a pair that differs, or a read that is
 * not coherent, is discarded and read again once. A second failure refuses
 * with `unavailable` rather than count an original and its replacement both.
 */
export async function readReceiptsConsistently(ports: ToolPorts, scope: ToolScope, bound: ReceiptBound) {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const first = await ports.receiving.readReceiptLines(scope, bound);
    assertScoped(scope, first.rows);
    const second = await ports.receiving.readReceiptLines(scope, bound);
    assertScoped(scope, second.rows);
    if (fingerprint(first.rows) === fingerprint(second.rows) && coherent(second.rows)) return second;
  }
  throw new ToolRefusal("unavailable", "Receiving records changed during the read. Ask again.");
}
