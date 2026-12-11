import { ReceivingError } from "./errors";
import type { ReversalPosting } from "./ledger-port";
import type { PilotScope } from "./types";

/**
 * Acceptance case 6: a CSV export of ONE permitted scope that reconciles.
 *
 * One row per ledger entry — a `stock_postings` row joined to its movement and
 * receipt — so the export is auditable at the grain the balance is computed
 * from.
 *
 * Every column comes from a relation `authenticated` may actually SELECT:
 * `receipts`, `receipt_lines`, `stock_movements`, `stock_postings`,
 * `stock_accounts`, `stock_lots` and `stock_balances`, granted at 0153 lines
 * 716-718, plus the `stock_cellar` view. `stock_operations` is revoked from
 * every API role (line 712), so `operation_key` — which lives only there — is
 * NOT exportable and is deliberately absent. Producer, wine and vintage come
 * from `receipt_lines.identity_snapshot`, which the RPC writes from the package
 * identity (0153 lines 588-593). Cost columns are omitted: they sit behind the
 * separate `catalog_cost` capability (line 697).
 *
 * Two rules are enforced here rather than trusted upstream:
 *
 *  - scope: rows the port returns for another business or venue are dropped and
 *    counted, never rendered;
 *  - reconciliation: the exported entries must sum, per lot and account, to the
 *    `stock_balances` the ledger holds, and every pair must be present on BOTH
 *    sides. A pair the port omitted a balance for is unreconciled even when the
 *    exported entries happen to sum to zero, and a balance no entry accounts for
 *    is unreconciled even at zero. Either way the export is refused with
 *    STOCK_BALANCE_MISSING_OR_DRIFT rather than published.
 */

export type ReceiptExportEntry = {
  businessId: string;
  venueId: string;
  receiptId: string;
  movementId: string;
  movementKind: "receive" | "reverse";
  occurredAt: string;
  sourceRef: string;
  /** `stock_movements.reason_code`; present only on a reversal. */
  reasonCode: string | null;
  lotId: string;
  accountId: string;
  accountKind: ReversalPosting["accountKind"];
  packageId: string;
  producerName: string;
  wineName: string;
  vintageLabel: string;
  volumeMl: number;
  quantityDelta: number;
};

export type ExportBalance = {
  businessId: string;
  venueId: string;
  lotId: string;
  accountId: string;
  accountKind: ReversalPosting["accountKind"];
  quantity: number;
  postingVersion: number;
};

export type ReceiptExportPort = {
  listEntries(scope: PilotScope): Promise<ReceiptExportEntry[]>;
  listBalances(scope: PilotScope): Promise<ExportBalance[]>;
};

export type ReceiptExportPorts = {
  reports: ReceiptExportPort;
};

export type ReconciliationLine = {
  lotId: string;
  accountId: string;
  /** Sum of the exported entries for this lot and account. */
  exported: number;
  /** `stock_balances.quantity` for the same pair. */
  ledger: number;
  /** The export produced at least one entry for this pair. */
  hasEntries: boolean;
  /** The port returned an explicit balance row for this pair. */
  hasBalance: boolean;
  matches: boolean;
};

export type Reconciliation = {
  balanced: boolean;
  lines: ReconciliationLine[];
};

export type ReceiptExport = {
  csv: string;
  rowCount: number;
  excludedEntryCount: number;
  excludedBalanceCount: number;
  reconciliation: Reconciliation;
};

export const RECEIPT_EXPORT_COLUMNS = [
  "receipt_id",
  "occurred_at",
  "movement_id",
  "movement_kind",
  "source_ref",
  "reason_code",
  "lot_id",
  "account_id",
  "account_kind",
  "package_id",
  "producer_name",
  "wine_name",
  "vintage_label",
  "volume_ml",
  "quantity_delta",
] as const;

function pairKey(lotId: string, accountId: string): string {
  return `${lotId}|${accountId}`;
}

/** Proves the exported entries sum to the ledger balance, lot by account. */
export function reconcileEntriesToBalances(
  entries: ReceiptExportEntry[],
  balances: ExportBalance[],
): Reconciliation {
  const exported = new Map<string, number>();
  const pairs = new Map<string, { lotId: string; accountId: string }>();
  for (const entry of entries) {
    const key = pairKey(entry.lotId, entry.accountId);
    pairs.set(key, { lotId: entry.lotId, accountId: entry.accountId });
    exported.set(key, (exported.get(key) ?? 0) + entry.quantityDelta);
  }
  const ledger = new Map<string, number>();
  for (const balance of balances) {
    const key = pairKey(balance.lotId, balance.accountId);
    pairs.set(key, { lotId: balance.lotId, accountId: balance.accountId });
    ledger.set(key, (ledger.get(key) ?? 0) + balance.quantity);
  }

  const lines = [...pairs.entries()]
    .map(([key, pair]) => {
      const hasEntries = exported.has(key);
      const hasBalance = ledger.has(key);
      const exportedTotal = exported.get(key) ?? 0;
      const ledgerTotal = ledger.get(key) ?? 0;
      return {
        lotId: pair.lotId,
        accountId: pair.accountId,
        exported: exportedTotal,
        ledger: ledgerTotal,
        hasEntries,
        hasBalance,
        // A pair present on only one side is never reconciled, whatever it sums to.
        matches: hasEntries && hasBalance && exportedTotal === ledgerTotal,
      };
    })
    .sort((left, right) =>
      left.lotId.localeCompare(right.lotId) || left.accountId.localeCompare(right.accountId));

  return { balanced: lines.every((line) => line.matches), lines };
}

/**
 * RFC 4180 escaping, plus a spreadsheet formula guard.
 *
 * A cell a spreadsheet would evaluate — one opening with `=`, `+`, `-` or `@` —
 * is prefixed with an apostrophe so it is read as text. The guard is applied to
 * free-text and identifier columns only: the numeric columns are rendered from
 * numbers, where a leading `-` is a negative quantity and quoting it as text
 * would corrupt the figure a reader reconciles against.
 */
export function escapeCsvField(value: string, guardFormula = false): string {
  const guarded = guardFormula && /^[\s\u00a0]*[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(guarded) ? `"${guarded.replaceAll('"', '""')}"` : guarded;
}

function rowOf(entry: ReceiptExportEntry): string {
  return [
    entry.receiptId,
    entry.occurredAt,
    entry.movementId,
    entry.movementKind,
    entry.sourceRef,
    entry.reasonCode ?? "",
    entry.lotId,
    entry.accountId,
    entry.accountKind,
    entry.packageId,
    entry.producerName,
    entry.wineName,
    entry.vintageLabel,
  ].map((field) => escapeCsvField(field, true))
    .concat([String(entry.volumeMl), String(entry.quantityDelta)])
    .join(",");
}

function inScope(row: { businessId: string; venueId: string }, scope: PilotScope): boolean {
  return row.businessId === scope.businessId && row.venueId === scope.venueId;
}

function byOccurrence(left: ReceiptExportEntry, right: ReceiptExportEntry): number {
  return left.occurredAt.localeCompare(right.occurredAt)
    || left.receiptId.localeCompare(right.receiptId)
    || left.movementKind.localeCompare(right.movementKind)
    || left.accountKind.localeCompare(right.accountKind)
    || left.lotId.localeCompare(right.lotId);
}

export async function exportReceiptsCsv(
  scope: PilotScope,
  ports: ReceiptExportPorts,
): Promise<ReceiptExport> {
  const [allEntries, allBalances] = await Promise.all([
    ports.reports.listEntries(scope),
    ports.reports.listBalances(scope),
  ]);

  const entries = allEntries.filter((entry) => inScope(entry, scope));
  const balances = allBalances.filter((balance) => inScope(balance, scope));

  const reconciliation = reconcileEntriesToBalances(entries, balances);
  if (!reconciliation.balanced) throw new ReceivingError("STOCK_BALANCE_MISSING_OR_DRIFT");

  const rows = [...entries].sort(byOccurrence).map(rowOf);
  const csv = [RECEIPT_EXPORT_COLUMNS.join(","), ...rows]
    .map((line) => `${line}\r\n`)
    .join("");

  return {
    csv,
    rowCount: rows.length,
    excludedEntryCount: allEntries.length - entries.length,
    excludedBalanceCount: allBalances.length - balances.length,
    reconciliation,
  };
}
