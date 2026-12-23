import type { LiveReconciliationView } from "./index";
import { id, lotRow, SCOPE, UNDONE_LIST_RPC, type TableMap } from "./live-window.fixtures.test-helper";

type Counted = { lot: number; place?: number; bottle?: number; before?: number; after: number };
type Row = Record<string, unknown>;

/** `at(20, "16:00")` is 16:00 UTC on 20 December 2026. */
export const at = (day: number, time: string) => `2026-12-${String(day).padStart(2, "0")}T${time}:00.000000Z`;
export const CELLAR = 801;
export const BAR = 802;

/** Builds one synthetic venue week, row by row, in the shapes the reader parses. */
export function venueWeek() {
  const rows: Record<string, Row[]> = {
    pilot_count_sessions: [], pilot_count_reconciliations: [], stock_lots: [], stock_movements: [],
    physical_stock_events: [], pilot_pos_observations: [], pilot_pos_links: [], pilot_v1_approved_catalog: [],
    pilot_pour_comps: [],
    [UNDONE_LIST_RPC]: [],
  };
  const scoped = { owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId };
  let next = 100_000;
  const fresh = () => id(next++);

  const week = {
    /** A lot of wine `wine`, received whole on one receipt. `recorded: false` leaves out the receive movement. */
    lot(lot: number, wine: number, receivedAt: string, packages: number, options: { recorded?: boolean } = {}) {
      const receipt = fresh(); const line = fresh(); const disposition = fresh(); const movement = fresh();
      const row = lotRow(id(lot), id(wine), id(wine + 5000), `Cuvee ${wine}`, receipt);
      row.origin_disposition_id = disposition;
      row.disposition.id = disposition;
      row.disposition.receipt_line_id = line;
      row.disposition.line.id = line;
      row.disposition.line.received_packages = packages;
      row.disposition.line.receipt.received_at = receivedAt;
      rows.stock_lots.push(row);
      if (options.recorded !== false) {
        rows.stock_movements.push({ id: movement, ...scoped, receipt_id: receipt, kind: "receive", occurred_at: receivedAt, reverses_movement_id: null });
      }
      return { receipt, movement };
    },
    reverse(receive: { receipt: string; movement: string }, when: string) {
      rows.stock_movements.push({ id: fresh(), ...scoped, receipt_id: receive.receipt, kind: "reverse", occurred_at: when, reverses_movement_id: receive.movement });
      return week;
    },
    /** One committed count session. `before` defaults to what was counted: records and count agree. */
    count(session: number, cutoff: string, items: Counted[]) {
      const operation = fresh();
      rows.pilot_count_sessions.push({ id: id(session), ...scoped, operation_id: fresh(), cutoff });
      rows.pilot_count_reconciliations.push({ session_id: id(session), operation_id: operation, observed_at: cutoff });
      for (const item of items) {
        const unit = item.bottle === undefined ? "packageCount" : "remainingMl";
        rows.physical_stock_events.push({
          id: fresh(), ...scoped, operation_id: operation, bottle_id: item.bottle === undefined ? null : id(item.bottle),
          lot_id: id(item.lot), custody_location_id: id(item.place ?? CELLAR), event_kind: item.bottle === undefined ? "sealed_count" : "count",
          before_state: { [unit]: item.before ?? item.after }, after_state: { [unit]: item.after }, occurred_at: cutoff, reverses_event_id: null,
        });
      }
      return week;
    },
    service(kind: "open" | "pour" | "waste" | "close", when: string, lot: number, bottle: number, before: number, after: number, place = CELLAR) {
      rows.physical_stock_events.push({
        id: fresh(), ...scoped, operation_id: fresh(), bottle_id: id(bottle), lot_id: id(lot), custody_location_id: id(place),
        event_kind: kind, before_state: { remainingMl: before }, after_state: { remainingMl: after }, occurred_at: when, reverses_event_id: null,
      });
      return week;
    },
    /** Writes off all that is left of a bottle, or (`pour`) sells a sealed one whole. Both end it in one event. */
    dispose(kind: "write_off" | "pour", when: string, lot: number, bottle: number, from: "sealed" | "open", ml = 750, place = CELLAR) {
      const movement = fresh();
      rows.physical_stock_events.push({
        id: fresh(), ...scoped, operation_id: fresh(), bottle_id: id(bottle), lot_id: id(lot), custody_location_id: id(place), event_kind: kind,
        before_state: { status: from, remainingMl: ml }, after_state: { status: "closed", remainingMl: 0 },
        occurred_at: when, reverses_event_id: null, movement_id: movement,
      });
      if (kind === "write_off") {
        rows.stock_movements.push({ id: movement, ...scoped, kind, reason_code: "corked", occurred_at: when });
      }
      return week;
    },
    /** Takes back the last pour, waste or write-off of a bottle, which returns as it was. `original` names another event instead. */
    takeBack(when: string, bottle: number, original?: unknown) {
      const last = rows.physical_stock_events.filter((row) => row.bottle_id === id(bottle)
        && ["pour", "waste", "write_off"].includes(String(row.event_kind))).at(-1)!;
      rows.physical_stock_events.push({
        ...last, id: fresh(), operation_id: fresh(), event_kind: "undo", before_state: last.after_state, after_state: last.before_state,
        occurred_at: when, reverses_event_id: original ?? last.id, movement_id: fresh(),
      });
      return week;
    },
    /** Gives away the last pour of a bottle. */
    comp(when: string, bottle: number) {
      const pour = rows.physical_stock_events.filter((row) => row.bottle_id === id(bottle) && row.event_kind === "pour").at(-1)!;
      rows.pilot_pour_comps.push({ id: fresh(), ...scoped, pour_event_id: pour.id, recorded_at: when });
      return week;
    },
    /** Moves one sealed bottle, as the placement command records it. */
    move(when: string, lot: number, bottle: number, from: number, to: number) {
      rows.physical_stock_events.push({
        id: fresh(), ...scoped, operation_id: fresh(), bottle_id: id(bottle), lot_id: id(lot), custody_location_id: id(to), event_kind: "move",
        before_state: { custodyLocationId: id(from) }, after_state: { custodyLocationId: id(to) }, occurred_at: when, reverses_event_id: null,
      });
      return week;
    },
    sale(when: string, wine: number, quantityMl: number, event = `sale-${next}`, revision = "r1", status: "sale" | "void" | "refund" = "sale") {
      rows.pilot_pos_observations.push({
        id: fresh(), ...scoped, package_id: id(wine), source_system: "synthetic_csv_v2", source_event_id: event, source_revision: revision,
        quantity_ml: quantityMl, financial_status: status, occurred_at: when, recorded_at: when, source_ref: "Check", provenance: "synthetic",
      });
      return week;
    },
    refund: (when: string, wine: number, quantityMl: number) => week.sale(when, wine, quantityMl, undefined, undefined, "refund"),
    /** Matches the last sale line `event` to the last pour of a bottle. */
    match(when: string, event: string, bottle: number) {
      const pour = rows.physical_stock_events.filter((row) => row.bottle_id === id(bottle) && row.event_kind === "pour").at(-1)!;
      const sale = rows.pilot_pos_observations.filter((row) => row.source_event_id === event).at(-1)!;
      rows.pilot_pos_links.push({ id: fresh(), ...scoped, observation_id: sale.id, physical_event_id: pour.id, linked_at: when });
      return week;
    },
    /** The count proposal behind a session: standing, or undone by the compensating session. */
    proposal(session: number | null, undoneBy: number | null = null) {
      rows[UNDONE_LIST_RPC].push({
        kind: "count.commit", undoState: undoneBy === null ? "not_undone" : "undone",
        result: session === null ? null : { sessionId: id(session) }, undoResult: undoneBy === null ? null : { sessionId: id(undoneBy) },
      });
      return week;
    },
    tables: (): TableMap => Object.fromEntries(Object.entries(rows).map(([name, data]) => [name, { data: [...data], error: null }])),
  };
  return week;
}

export const rowFor = (view: LiveReconciliationView, wine: number) => view.packages.find((row) => row.packageId === id(wine));
