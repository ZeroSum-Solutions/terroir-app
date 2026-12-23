import { z } from "zod";

import { custodyId } from "@/domains/custody/contract";
import { writeOffReasonSchema } from "@/domains/custody/write-off";
import { posObservationSchema } from "@/domains/pilot/pos/contract";

export type ReconciliationReadErrorCode =
  | "reconciliation_read_unavailable"
  | "reconciliation_scope_mismatch"
  | "reconciliation_cursor_invalid"
  | "reconciliation_limit_exceeded"
  /** Rows kept arriving while they were read, so no complete set was seen. Trying again can help. */
  | "reconciliation_records_changed"
  | "reconciliation_session_unknown";

export class ReconciliationReadError extends Error {
  constructor(readonly code: ReconciliationReadErrorCode, message?: string) {
    super(message ?? code);
    this.name = "ReconciliationReadError";
  }
}

export const sessionRowSchema = z.object({
  id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, operation_id: custodyId, cutoff: z.string(),
});

export const reconciliationRowSchema = z.object({
  session_id: custodyId, operation_id: custodyId, observed_at: z.string(),
});

export const eventRowSchema = z.object({
  id: custodyId, operation_id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId,
  bottle_id: custodyId.nullable(), lot_id: custodyId, custody_location_id: custodyId.optional(),
  event_kind: z.enum(["open", "pour", "waste", "close", "undo", "count", "move", "sealed_count", "write_off"]),
  before_state: z.unknown(), after_state: z.unknown(), occurred_at: z.string(),
  reverses_event_id: custodyId.nullable(), movement_id: custodyId.nullish(),
});

const identitySnapshotSchema = z.object({
  wine_id: custodyId, package_id: custodyId, producer_name: z.string(), wine_name: z.string(),
  vintage_kind: z.enum(["unknown", "non_vintage", "year"]).optional(), vintage_year: z.number().int().nullable(),
});

export const lotRowSchema = z.object({
  id: custodyId, owner_tenant_id: custodyId, package_id: custodyId,
  package_volume_ml: z.number().int().min(1), origin_disposition_id: custodyId,
  disposition: z.object({
    id: custodyId, owner_tenant_id: custodyId, receipt_line_id: custodyId,
    line: z.object({
      id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId,
      received_package_id: custodyId, received_packages: z.number().int().min(1),
      identity_snapshot: identitySnapshotSchema, receipt_id: custodyId,
      receipt: z.object({ id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, received_at: z.string() }),
    }),
  }),
});

export const movementRowSchema = z.object({
  id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, receipt_id: custodyId,
  kind: z.enum(["receive", "reverse"]), occurred_at: z.string(), reverses_movement_id: custodyId.nullable(),
});

/** The ledger movement behind one write-off event; it holds the reason. */
export const writeOffMovementRowSchema = z.object({
  id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId,
  kind: z.literal("write_off"), reason_code: writeOffReasonSchema, occurred_at: z.string(),
});

export const pourCompRowSchema = z.object({
  id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, pour_event_id: custodyId, recorded_at: z.string(),
});

export const observationRowSchema = z.object({
  id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, package_id: custodyId,
  source_system: posObservationSchema.shape.sourceSystem, source_event_id: z.string(),
  source_revision: z.string(), quantity_ml: z.number().int(),
  financial_status: posObservationSchema.shape.financialStatus,
  occurred_at: z.string(), recorded_at: z.string(), source_ref: z.string(),
  provenance: posObservationSchema.shape.provenance,
});

export const linkRowSchema = z.object({
  id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId,
  observation_id: custodyId, physical_event_id: custodyId, linked_at: z.string(),
});

export const catalogRowSchema = z.object({
  approval_id: custodyId, business_id: custodyId, venue_id: custodyId, package_id: custodyId,
  wine_id: custodyId, producer_name: z.string(), wine_name: z.string(),
  vintage_year: z.number().int().nullable(), volume_ml: z.number().int().min(1),
});

export type CountSessionRow = z.infer<typeof sessionRowSchema>;
export type CountReconciliationRow = z.infer<typeof reconciliationRowSchema>;
export type PhysicalEventRow = z.infer<typeof eventRowSchema>;
export type LotHistoryRow = z.infer<typeof lotRowSchema>;
export type StockMovementRow = z.infer<typeof movementRowSchema>;
export type WriteOffMovementRow = z.infer<typeof writeOffMovementRowSchema>;
export type PourCompRow = z.infer<typeof pourCompRowSchema>;
export type PosObservationRow = z.infer<typeof observationRowSchema>;
export type PosLinkRow = z.infer<typeof linkRowSchema>;
export type CatalogLabelRow = z.infer<typeof catalogRowSchema>;

export type RawLiveWindowData = {
  events: PhysicalEventRow[];
  lots: LotHistoryRow[];
  movements: StockMovementRow[];
  writeOffs: WriteOffMovementRow[];
  comps: PourCompRow[];
  observations: PosObservationRow[];
  links: PosLinkRow[];
  catalog: CatalogLabelRow[];
  /** Every sale of a wine with a void or refund was read from here on. An older one may have records that were not. */
  returnsFrom: string;
};
