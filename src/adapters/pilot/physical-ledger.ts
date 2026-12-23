import type { ReceivingDb } from "./receiving-catalog";
import { matchesPhysicalReceipt, physicalRequestSchema, type PhysicalRequest } from "@/domains/custody/physical-request";

/** Every code a command can refuse with. Each one rolls the command back, so nothing was recorded; a code missing here is answered as "may have been". */
export const PHYSICAL_ERRORS = ["PHYSICAL_COMMAND_INVALID", "PHYSICAL_PERMISSION_DENIED", "PHYSICAL_OPERATION_CONFLICT",
  "PHYSICAL_STALE_STATE", "PHYSICAL_INSUFFICIENT_VOLUME", "PHYSICAL_EXPLICIT_WASTE_REQUIRED", "PHYSICAL_REVERSAL_INVALID", "PHYSICAL_COUNT_STALE_CUTOFF","PHYSICAL_IDENTITY_MISMATCH",
  "WRITE_OFF_UNAVAILABLE", "POUR_COMP_UNAVAILABLE", "POUR_COMP_UNDONE", "POUR_COMP_EXISTS", "POUR_COMP_LINKED", "PHYSICAL_LOT_UNAVAILABLE", "PHYSICAL_BOTTLE_NOT_SEALED", "PHYSICAL_BOTTLE_NOT_OPEN"] as const;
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
    const code = PHYSICAL_ERRORS.find((known) => known==="PHYSICAL_IDENTITY_MISMATCH"?error.code==="22023"&&error.message===known:error.message?.includes(known));
    throw new PhysicalLedgerError(code ?? "PHYSICAL_UNAVAILABLE", { cause: error });
  }
  if (!matchesPhysicalReceipt(request, data)) throw new PhysicalLedgerError("PHYSICAL_RECEIPT_MISMATCH");
  return data;
}
