import type { CustodyScope } from "@/domains/custody/contract";
import { micros, type ReconciliationInput } from "@/domains/pilot/reconciliation/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { parseInstant } from "./live-window-assemble";
import type { ReadQuery } from "./live-window-complete-read";
import { readScopedPages } from "./live-window-read-pages";
import {
  pourCompRowSchema,
  ReconciliationReadError,
  writeOffMovementRowSchema,
  type RawLiveWindowData,
} from "./live-window-schemas";

type Losses = Pick<RawLiveWindowData, "writeOffs" | "comps">;

/** Comps never outnumber pours; this only bounds memory when a report reaches far back. */
const MAX_LOSSES = 50_000;

/** Write-off reasons and comps recorded in the whole read span. Each names a physical event read elsewhere. */
export async function readWindowLosses(
  client: ReceivingDb, scope: CustodyScope, bounds: { openingAt: string; cutoff: string },
): Promise<Losses> {
  const within = (query: ReadQuery, column: string) => query.gte(column, bounds.openingAt).lte(column, bounds.cutoff);
  const [writeOffs, comps] = await Promise.all([
    readScopedPages(
      client, "stock_movements", "id,owner_tenant_id,venue_id,kind,reason_code,occurred_at",
      "id", writeOffMovementRowSchema, scope, { narrow: (query) => within(query.eq("kind", "write_off"), "occurred_at"), maxRows: MAX_LOSSES },
    ),
    readScopedPages(
      client, "pilot_pour_comps", "id,owner_tenant_id,venue_id,pour_event_id,recorded_at",
      "id", pourCompRowSchema, scope, { narrow: (query) => within(query, "recorded_at"), maxRows: MAX_LOSSES },
    ),
  ]);
  return { writeOffs, comps };
}

/**
 * Names the losses in one window; `raw` holds only that window's rows. A write-off already leaves
 * both balances as its own event, so its row only says why. A comp is the commercial use of the
 * pour it names.
 * `events` are the domain events already chosen for these packages; nothing else can be named.
 */
export function buildLossMovements(
  raw: RawLiveWindowData,
  events: ReconciliationInput["events"],
  openingMicros: bigint,
  cutoffMicros: bigint,
): ReconciliationInput["movements"] {
  const chosen = new Map(events.map((event) => [event.id, event]));
  const undone = new Set(events.flatMap((event) =>
    (event.kind === "undo" && micros(event.occurredAt) <= cutoffMicros ? [event.reversesEventId] : [])));
  const readIds = new Set(raw.events.map((event) => event.id));
  const reasons = new Map(raw.writeOffs.map((row) => [row.id, row]));
  const out: ReconciliationInput["movements"] = [];

  for (const row of raw.events) {
    const event = chosen.get(row.id);
    if (row.event_kind !== "write_off" || !event || micros(event.occurredAt) <= openingMicros) continue;
    const movement = row.movement_id ? reasons.get(row.movement_id) : undefined;
    if (!movement) throw new ReconciliationReadError("reconciliation_read_unavailable", "write_off_reason_missing");
    out.push({
      id: movement.id, packageId: event.packageId, occurredAt: event.occurredAt,
      kind: movement.reason_code === "broken" ? "breakage" : "waste",
      quantityMl: event.quantityMl, physicalEventId: event.id,
    });
  }
  for (const comp of raw.comps) {
    if (!readIds.has(comp.pour_event_id)) {
      throw new ReconciliationReadError("reconciliation_read_unavailable", "comp_pour_missing");
    }
    const pour = chosen.get(comp.pour_event_id);
    // A pour of another package, or one taken back by then: nothing was given away here.
    if (!pour || undone.has(pour.id)) continue;
    out.push({
      id: comp.id, packageId: pour.packageId, occurredAt: parseInstant(comp.recorded_at),
      kind: "comp", quantityMl: pour.quantityMl, physicalEventId: pour.id,
    });
  }
  return out;
}
