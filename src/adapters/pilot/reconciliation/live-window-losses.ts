import type { CustodyScope } from "@/domains/custody/contract";
import { micros, type ReconciliationInput } from "@/domains/pilot/reconciliation/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { parseInstant } from "./live-window-assemble";
import { readScopedPages } from "./live-window-read-pages";
import {
  pourCompRowSchema,
  ReconciliationReadError,
  writeOffMovementRowSchema,
  type PhysicalEventRow,
  type RawLiveWindowData,
} from "./live-window-schemas";

type Losses = Pick<RawLiveWindowData, "writeOffs" | "comps">;

/** Write-off reasons and comps recorded in the window. Each names a physical event read elsewhere. */
export async function readWindowLosses(
  client: ReceivingDb,
  scope: CustodyScope,
  window: { openingAt: string; cutoff: string },
): Promise<Losses> {
  const within = (column: string) => ({
    gteFilter: { column, value: window.openingAt }, lteFilter: { column, value: window.cutoff },
  });
  const [writeOffs, comps] = await Promise.all([
    readScopedPages(
      client, "stock_movements", "id,owner_tenant_id,venue_id,kind,reason_code,occurred_at",
      "id", writeOffMovementRowSchema, scope, { eqFilter: { kind: "write_off" }, ...within("occurred_at") },
    ),
    readScopedPages(
      client, "pilot_pour_comps", "id,owner_tenant_id,venue_id,pour_event_id,recorded_at",
      "id", pourCompRowSchema, scope, within("recorded_at"),
    ),
  ]);
  return { writeOffs, comps };
}

/** Ids of the write-offs an undo in this read takes back, with the bottle state the undo restored. */
function undoneWriteOffs(events: readonly PhysicalEventRow[], cutoffMicros: bigint) {
  const undone = new Map<string, PhysicalEventRow>();
  for (const event of events) {
    if (event.event_kind === "undo" && event.reverses_event_id && micros(parseInstant(event.occurred_at)) <= cutoffMicros) {
      undone.set(event.reverses_event_id, event);
    }
  }
  return undone;
}

function restoredOpen(undo: PhysicalEventRow): boolean {
  return (undo.after_state as { status?: unknown } | null)?.status === "open";
}

/**
 * Bottles whose presence in one count and absence from the other a write-off accounts for.
 * `ended`: written off in the window and not taken back, so gone at closing.
 * `restored`: written off before the window and put back open in it, so absent at opening.
 */
export function writeOffTransitions(
  events: readonly PhysicalEventRow[],
  openingMicros: bigint,
  cutoffMicros: bigint,
): { ended: Set<string>; restored: Set<string> } {
  const undone = undoneWriteOffs(events, cutoffMicros);
  const ended = new Set<string>();
  const restored = new Set<string>();
  for (const event of events) {
    if (event.event_kind !== "write_off" || !event.bottle_id) continue;
    const at = micros(parseInstant(event.occurred_at));
    const undo = undone.get(event.id);
    if (at > openingMicros) {
      if (at <= cutoffMicros && !undo) ended.add(event.bottle_id);
    } else if (undo && restoredOpen(undo) && micros(parseInstant(undo.occurred_at)) > openingMicros) {
      restored.add(event.bottle_id);
    }
  }
  return { ended, restored };
}

/**
 * Names the losses in the window. A write-off already leaves both balances as its own event,
 * so its row only says why. A comp is the commercial use of the pour it names.
 * `events` are the domain events already chosen for these packages; nothing else can be named.
 */
export function buildLossMovements(
  raw: RawLiveWindowData,
  events: ReconciliationInput["events"],
  openingMicros: bigint,
): ReconciliationInput["movements"] {
  const chosen = new Map(events.map((event) => [event.id, event]));
  const undone = new Set(events.flatMap((event) => (event.kind === "undo" ? [event.reversesEventId] : [])));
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
    // A pour of another package, or one taken back: nothing was given away here.
    if (!pour || undone.has(pour.id)) continue;
    out.push({
      id: comp.id, packageId: pour.packageId, occurredAt: parseInstant(comp.recorded_at),
      kind: "comp", quantityMl: pour.quantityMl, physicalEventId: pour.id,
    });
  }
  return out;
}
