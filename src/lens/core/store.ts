import type { StockLot } from "@/domains/custody/stock-read";
import { availableSlots, collectorFixture, countFixture, deliveryFixture, PLACES, shelvesFixture, uid, venueFixture, WINE_LIST } from "./fixtures";
import type { DemoState, Operation, UndoSnapshot } from "./types";

export type { CollectorBottle, CollectorCellar, CountSession, Delivery, DemoState, Operation, Shelf, Slot, UndoSnapshot } from "./types";
export type Refusal = "refused_by_stock" | "out_of_date";
export type ActionResult = { state: DemoState; ok: true; operationId: string } | { state: DemoState; ok: false; refusal: Refusal };

export const UNDO_MS = 10_000;

export function initialState(): DemoState {
  return { version: 1, venue: venueFixture(), shelves: shelvesFixture(), delivery: deliveryFixture(),
    count: countFixture(), collector: collectorFixture(), log: [], undo: null };
}
export function resetDemo(): DemoState { return initialState(); }

const wineName = (wineId: string) => WINE_LIST.find((wine) => wine.wineId === wineId)?.wineName ?? "a wine";
const placeLabel = (placeId: string) => Object.values(PLACES).find((place) => place.id === placeId)?.label ?? "Unknown place";
const refuse = (state: DemoState, refusal: Refusal): ActionResult => ({ state, ok: false, refusal });
const snapshot = (state: DemoState): UndoSnapshot => ({ venue: state.venue, delivery: state.delivery, count: state.count, collector: state.collector });

/** Appends the operation and arms a 10 second undo with the state before the change. */
function commit(state: DemoState, next: Partial<DemoState>, op: Pick<Operation, "kind" | "ref" | "summary" | "cellarBottle">, now: number): ActionResult {
  const operationId = uid(9, state.log.length + 1);
  return { ok: true, operationId, state: { ...state, ...next,
    log: [...state.log, { ...op, operationId, at: now, undone: false }],
    undo: { operationId, before: snapshot(state), expiresAt: now + UNDO_MS } } };
}

export function confirmReceipt(state: DemoState, deliveryId: string, now: number): ActionResult {
  const delivery = state.delivery;
  if (delivery.deliveryId !== deliveryId || delivery.status === "received") return refuse(state, "out_of_date");
  let lots = state.venue.lots;
  for (const line of delivery.lines) {
    const identity = WINE_LIST.find((wine) => wine.wineId === line.wineId);
    if (!identity) return refuse(state, "refused_by_stock");
    const index = lots.findIndex((lot) => lot.identity.wineId === line.wineId && lot.custodyLocationId === line.placeId);
    if (index >= 0) {
      lots = lots.map((lot, i) => i === index ? { ...lot, packageCount: lot.packageCount + line.packages } : lot);
    } else {
      const created: StockLot = { lotId: line.lotId, tenantId: state.venue.scope.tenantId, venueId: state.venue.scope.venueId,
        custodyLocationId: line.placeId, locationLabel: placeLabel(line.placeId), packageCount: line.packages,
        packageVolumeMl: identity.volumeMl, materializedCount: 0, identity };
      lots = [...lots, created];
    }
  }
  const packages = delivery.lines.reduce((sum, line) => sum + line.packages, 0);
  return commit(state, { venue: { ...state.venue, lots }, delivery: { ...delivery, status: "received", receivedAt: now } },
    { kind: "receive", ref: deliveryId, summary: `Received ${packages} packages of ${wineName(delivery.lines[0].wineId)}` }, now);
}

export function declineReceipt(state: DemoState, deliveryId: string): DemoState {
  if (state.delivery.deliveryId !== deliveryId || state.delivery.status === "received") return state;
  return { ...state, delivery: { ...state.delivery, status: "not_now" } };
}

export function openBottle(state: DemoState, lotId: string, placeId: string, now: number): ActionResult {
  const lot = state.venue.lots.find((row) => row.lotId === lotId && row.custodyLocationId === placeId);
  if (!lot || lot.packageCount < 1) return refuse(state, "refused_by_stock");
  const bottleId = uid(5, 0x100 + state.log.length + 1);
  const lots = state.venue.lots.map((row) => row === lot ? { ...row, packageCount: row.packageCount - 1, materializedCount: row.materializedCount + 1 } : row);
  const bottles = [...state.venue.bottles, {
    bottle: { tenantId: lot.tenantId, venueId: lot.venueId, bottleId, lotId, wineId: lot.identity.wineId,
      capturedCapacityMl: lot.packageVolumeMl, remainingMl: lot.packageVolumeMl, stateVersion: 1, status: "open" as const },
    custodyLocationId: placeId, locationLabel: lot.locationLabel, identity: lot.identity,
  }];
  return commit(state, { venue: { ...state.venue, lots, bottles } },
    { kind: "open", ref: bottleId, summary: `Opened ${lot.identity.wineName}` }, now);
}

/** A bottle at 0 ml stays "open" in stock (the schema has no "empty"); selectors read it as empty. */
export function recordPour(state: DemoState, bottleId: string, ml: number, expectedVersion: number, now: number): ActionResult {
  const located = state.venue.bottles.find((row) => row.bottle.bottleId === bottleId);
  if (!located || located.bottle.stateVersion !== expectedVersion) return refuse(state, "out_of_date");
  const { bottle } = located;
  if (!Number.isInteger(ml) || ml < 1 || bottle.status !== "open" || ml > bottle.remainingMl) return refuse(state, "refused_by_stock");
  const bottles = state.venue.bottles.map((row) => row === located
    ? { ...row, bottle: { ...bottle, remainingMl: bottle.remainingMl - ml, stateVersion: bottle.stateVersion + 1 } } : row);
  return commit(state, { venue: { ...state.venue, bottles } },
    { kind: "pour", ref: bottleId, summary: `Logged a ${ml} ml pour from ${located.identity.wineName}` }, now);
}

/** Keep one session per shelf. Older saves only have the active count. */
export function selectShelf(state: DemoState, shelfId: string): DemoState {
  const shelf = state.shelves.find((row) => row.shelfId === shelfId);
  if (!shelf || shelfId === state.count.shelfId) return state;
  const sessions = state.otherCounts ?? [];
  const count = sessions.find((row) => row.shelfId === shelfId) ?? {
    countId: uid(10, state.shelves.indexOf(shelf) + 1), placeId: shelf.placeId, shelfId,
    entries: {}, status: "open" as const, savedAt: null,
  };
  return { ...state, count, otherCounts: [...sessions.filter((row) => row.shelfId !== shelfId), state.count] };
}

/** Draft only: it never changes stock. Null clears the slot. */
export function setCountEntry(state: DemoState, slotId: string, counted: number | null): DemoState {
  const { count } = state;
  const shelf = state.shelves.find((row) => row.shelfId === count.shelfId);
  if (count.status === "saved" || !shelf?.slots.some((slot) => slot.slotId === slotId)) return state;
  if (counted !== null && (!Number.isInteger(counted) || counted < 0)) return state;
  const entries = { ...count.entries };
  if (counted === null) delete entries[slotId];
  else entries[slotId] = counted;
  return { ...state, count: { ...count, entries } };
}

/** Records the count as an observation. It does not rewrite lot balances. */
export function saveCount(state: DemoState, now: number): ActionResult {
  const { count } = state;
  if (count.status === "saved") return refuse(state, "out_of_date");
  const shelf = state.shelves.find((row) => row.shelfId === count.shelfId);
  return commit(state, { count: { ...count, status: "saved", savedAt: now } },
    { kind: "count", ref: count.countId, summary: `Saved the count for ${placeLabel(count.placeId)} · Shelf ${shelf?.label ?? "?"}` }, now);
}

/** The selected position must still be free when the person confirms. */
export function addToCellar(state: DemoState, wineId: string, location: string, now: number): ActionResult {
  const sample = collectorFixture().bottles.find((row) => row.wineId === wineId);
  if (!sample) return refuse(state, "refused_by_stock");
  const slot = availableSlots(state.collector).find((row) => row.label === location);
  if (!slot) return refuse(state, "out_of_date");
  const bottle = { ...sample, bottleId: uid(11, state.log.length + 1), place: slot.place, position: slot.position };
  const bottles = [...state.collector.bottles, bottle];
  return commit(state, { collector: { ...state.collector, bottles } },
    { kind: "add", ref: bottle.bottleId, summary: `Added ${wineName(wineId)}`, cellarBottle: bottle }, now);
}

/** Collector: the bottle leaves the cellar. Refused when it is already gone. */
export function markServed(state: DemoState, bottleId: string, now: number): ActionResult {
  const bottle = state.collector.bottles.find((row) => row.bottleId === bottleId);
  if (!bottle) return refuse(state, "out_of_date");
  const bottles = state.collector.bottles.filter((row) => row !== bottle);
  return commit(state, { collector: { ...state.collector, bottles } },
    { kind: "serve", ref: bottleId, cellarBottle: bottle, summary: `Served ${wineName(bottle.wineId)}` }, now);
}

/** The parts of the state each kind of operation changes. Undo restores only these, so later drafts survive. */
const TOUCHES: Record<Operation["kind"], (keyof UndoSnapshot)[]> = {
  receive: ["venue", "delivery"], open: ["venue"], pour: ["venue"], count: ["count"], serve: ["collector"], add: ["collector"],
};

export function undoLast(state: DemoState, now: number): DemoState {
  const undo = state.undo;
  if (!undo || now >= undo.expiresAt) return state;
  const op = state.log.find((row) => row.operationId === undo.operationId);
  if (!op) return { ...state, undo: null };
  const restored: Partial<UndoSnapshot> = Object.fromEntries(TOUCHES[op.kind].map((key) => [key, undo.before[key]]));
  if (op.kind === "count" && state.count.shelfId !== undo.before.count.shelfId) {
    // Undo the saved shelf without replacing a newer draft on another shelf.
    const otherCounts = state.otherCounts?.map((row) => row.countId === op.ref ? undo.before.count : row);
    return { ...state, otherCounts, undo: null,
      log: state.log.map((row) => row === op ? { ...row, undone: true } : row) };
  }
  if (op.kind === "receive") restored.delivery = { ...undo.before.delivery, status: "undone", receivedAt: null };
  return { ...state, ...restored, undo: null,
    log: state.log.map((row) => row.operationId === undo.operationId ? { ...row, undone: true } : row) };
}
