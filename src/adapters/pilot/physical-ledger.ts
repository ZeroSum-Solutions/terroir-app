import type { ReceivingDb } from "./receiving-catalog";
import { matchesPhysicalReceipt, physicalRequestSchema, type PhysicalRequest } from "@/domains/custody/physical-request";

export const PHYSICAL_ERRORS = ["PHYSICAL_COMMAND_INVALID", "PHYSICAL_PERMISSION_DENIED", "PHYSICAL_OPERATION_CONFLICT",
  "PHYSICAL_STALE_STATE", "PHYSICAL_INSUFFICIENT_VOLUME", "PHYSICAL_EXPLICIT_WASTE_REQUIRED", "PHYSICAL_REVERSAL_INVALID", "PHYSICAL_COUNT_STALE_CUTOFF", "PHYSICAL_COUNT_STOCK_MOVED", "PHYSICAL_COUNT_SUPERSEDED", "PHYSICAL_COUNT_DELIVERY_REVERSED", "PHYSICAL_IDENTITY_MISMATCH", "PHYSICAL_LOT_UNAVAILABLE",
  "WRITE_OFF_UNAVAILABLE", "POUR_COMP_UNAVAILABLE", "POUR_COMP_UNDONE", "POUR_COMP_EXISTS", "POUR_COMP_LINKED"] as const;
/** Refusals taken only under their own error code and exact words, so no other failure is read as one. */
const EXACT: Readonly<Record<string, string>> = {
  PHYSICAL_IDENTITY_MISMATCH: "22023", PHYSICAL_LOT_UNAVAILABLE: "22023", PHYSICAL_COUNT_DELIVERY_REVERSED: "22023", PHYSICAL_COUNT_STALE_CUTOFF: "PT409", PHYSICAL_COUNT_STOCK_MOVED: "PT409", PHYSICAL_COUNT_SUPERSEDED: "PT409",
};
/** `code` is the message when that says why, and null for PHYSICAL_UNAVAILABLE, so the cause can name the database error. */
export class PhysicalLedgerError extends Error {
  readonly code: string | null;
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PhysicalLedgerError";
    this.code = message === "PHYSICAL_UNAVAILABLE" ? null : message;
  }
}
const RPCS: Record<PhysicalRequest["action"], string> = {
  service: "pilot_commit_physical_service", materialize: "pilot_materialize_bottles",
  begin_count: "pilot_begin_count", count: "pilot_commit_count",
  write_off: "pilot_commit_write_off", comp: "pilot_commit_pour_comp",
};
export async function commitPhysicalRequest(client: ReceivingDb, value: unknown): Promise<unknown> {
  const request = physicalRequestSchema.parse(value);
  const { data, error } = await client.rpc(RPCS[request.action], {
    p_tenant_id: request.scope.tenantId, p_venue_id: request.scope.venueId,
    p_operation_key: request.operationKey, p_command: request.command,
  });
  if (error) {
    const code = PHYSICAL_ERRORS.find((known) => Object.hasOwn(EXACT, known) ? error.code === EXACT[known] && error.message === known : error.message?.includes(known));
    throw new PhysicalLedgerError(code ?? "PHYSICAL_UNAVAILABLE", { cause: error });
  }
  if (!matchesPhysicalReceipt(request, data)) throw new PhysicalLedgerError("PHYSICAL_RECEIPT_MISMATCH");
  return data;
}
