type Row = Record<string, unknown>;
type Tables = Record<string, { data: unknown; error: unknown }>;

const DEFAULT_PLACE = "00000000-0000-4000-8000-000000000801";
/** Events a bottle's own states describe in full: written off, sold whole, or either of those taken back. */
const changesBottleState = (row: Row) => row.event_kind === "write_off"
  || (row.event_kind === "pour" && field(row.before_state, "status") === "sealed")
  || (row.event_kind === "undo" && field(row.before_state, "status") === "closed");
const field = (value: unknown, key: string) => (value as Row | null)?.[key];

/**
 * Today's stock for a set of synthetic tables, the way the database would hold it: every
 * delivery, opening, move, count, write-off, whole-bottle sale, undo and reversal in them, applied in order. A lot lands at the
 * place its first event names. Tables a test supplies itself are left alone.
 */
export function currentStockTables(tables: Tables, scope: { tenantId: string; venueId: string }): Tables {
  const rowsOf = (name: string) => (Array.isArray(tables[name]?.data) ? tables[name].data as Row[] : []);
  const scoped = { owner_tenant_id: scope.tenantId, venue_id: scope.venueId };
  const reversedReceives = new Set(rowsOf("stock_movements").map((row) => row.reverses_movement_id).filter(Boolean));
  const reversedReceipts = new Set(rowsOf("stock_movements").filter((row) => reversedReceives.has(row.id)).map((row) => row.receipt_id));
  const events = [...rowsOf("physical_stock_events")].sort((a, b) =>
    String(a.occurred_at).localeCompare(String(b.occurred_at)) || String(a.id).localeCompare(String(b.id)));
  const cellar: Row[] = [];
  const openBottles: Row[] = [];
  for (const lot of rowsOf("stock_lots")) {
    const line = field(lot.disposition, "line") as Row;
    if (reversedReceipts.has(line.receipt_id)) continue;
    const own = events.filter((row) => row.lot_id === lot.id && (row.event_kind !== "pour" || changesBottleState(row)));
    const placeOf = (row?: Row) => String(field(row?.before_state, "custodyLocationId") ?? row?.custody_location_id ?? DEFAULT_PLACE);
    const sealed = new Map<string, number>([[placeOf(own[0]), Number(line.received_packages)]]);
    const add = (place: string, count: number) => sealed.set(place, (sealed.get(place) ?? 0) + count);
    const open = new Set<string>();
    for (const row of own) {
      const place = String(row.custody_location_id ?? DEFAULT_PLACE);
      if (row.event_kind === "sealed_count") sealed.set(place, Number(field(row.after_state, "packageCount")));
      if (row.event_kind === "count" || row.event_kind === "open") open.add(String(row.bottle_id));
      if (row.event_kind === "open") add(place, -1);
      if (row.event_kind === "close") open.delete(String(row.bottle_id));
      if (changesBottleState(row)) {
        const before = field(row.before_state, "status");
        const after = field(row.after_state, "status");
        if (before === "sealed") add(place, -1);
        if (after === "sealed") add(place, 1);
        if (before === "open") open.delete(String(row.bottle_id));
        if (after === "open") open.add(String(row.bottle_id));
      }
      if (row.event_kind === "move") { add(placeOf(row), -1); add(place, 1); }
    }
    for (const [place, count] of sealed) {
      if (count > 0) cellar.push({ ...scoped, lot_id: lot.id, custody_location_id: place, package_count: count });
    }
    for (const bottle of open) openBottles.push({ ...scoped, lot_id: lot.id, bottle_id: bottle, status: "open" });
  }
  return { stock_cellar: { data: cellar, error: null }, pilot_stock_bottles: { data: openBottles, error: null } };
}
