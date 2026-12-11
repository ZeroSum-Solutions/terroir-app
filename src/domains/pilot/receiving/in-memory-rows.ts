import type { OperationResult } from "./ledger-port";

/**
 * Row shapes the in-memory ledger records, named after the 0153 tables they
 * stand in for. Test scaffolding only — no adapter uses these.
 */

/** The canonical command's fields, read the way the RPC reads `p_command`. */
export type CommandFields = {
  kind: "receive" | "reverse";
  sourceRef: string;
  approvalId: string;
  packageId: string;
  packageCount: number;
  cost: { costMinor: string; currency: string } | null;
  receiptId: string;
  reason: string | null;
};

export function readCommand(command: unknown): CommandFields {
  const source = command as Record<string, unknown>;
  const cost = source.cost as { cost_minor?: string; currency?: string } | null | undefined;
  return {
    kind: source.kind === "reverse" ? "reverse" : "receive",
    sourceRef: String(source.source_ref ?? ""),
    approvalId: String(source.approval_id ?? ""),
    packageId: String(source.package_id ?? ""),
    packageCount: Number(source.package_count ?? 0),
    cost: cost === null || cost === undefined
      ? null
      : { costMinor: String(cost.cost_minor), currency: String(cost.currency) },
    receiptId: String(source.receipt_id ?? ""),
    reason: source.reason === undefined ? null : String(source.reason),
  };
}

export type LotRow = {
  lotId: string;
  packageId: string;
  packageVolumeMl: number;
  conditionState: "sound";
};

export type BalanceRow = {
  lotId: string;
  accountId: string;
  accountKind: "available_sealed" | "external_receipt";
  quantity: number;
  postingVersion: number;
};

export type PostingRow = {
  movementId: string;
  lotId: string;
  accountId: string;
  accountKind: "available_sealed" | "external_receipt";
  quantityDelta: number;
  postingOrdinal: number;
};

export type MovementRow = {
  movementId: string;
  receiptId: string;
  kind: "receive" | "reverse";
  occurredAt: string;
  sourceRef: string;
  reversesMovementId: string | null;
  reasonCode: string | null;
};

export type ReceiptRow = {
  receiptId: string;
  businessId: string;
  venueId: string;
  sourceSystem: "manual_pilot";
  sourceRef: string;
  receivedByActorId: string;
  receivedAt: string;
  lotId: string;
  approvalId: string;
  packageId: string;
  packageCount: number;
  packageVolumeMl: number;
};

export type MoneyRow = {
  receiptId: string;
  componentKind: "product";
  amountMinor: string;
  sourceAmountText: string;
  currency: string;
  basis: "per_package";
  normalizationStatus: "normalized";
  normalizationVersion: "minor_integer_v1";
  recordedAt: string;
};

export type OperationRow = {
  operationId: string;
  operationKey: string;
  businessId: string;
  venueId: string;
  kind: "receive" | "reverse";
  payloadSha256: string;
  result: OperationResult;
};

export type LedgerSnapshot = {
  operations: OperationRow[];
  receipts: ReceiptRow[];
  money: MoneyRow[];
  lots: LotRow[];
  movements: MovementRow[];
  postings: PostingRow[];
  balances: BalanceRow[];
};
