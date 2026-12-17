import { describe, expect, it } from "vitest";
import { summarizeAvailability } from "@/domains/custody/availability";
import { parseStockWorkspace } from "@/domains/custody/stock-read";
import { BOTTLES, DELIVERY_ID, lotIdFor, PLACES, WINES } from "./fixtures";
import { addToCellar, confirmReceipt, declineReceipt, initialState, markServed, openBottle, recordPour, resetDemo, saveCount, setCountEntry, undoLast, type ActionResult, type DemoState } from "./store";
import { parseDemoState } from "./types";

const NOW = 1_800_000_000_000;
const ok = (result: ActionResult) => { expect(result.ok).toBe(true); return result.state; };
const pinotCellar = (state: DemoState) => state.venue.lots.find((lot) => lot.identity.wineId === WINES.pinot.wineId && lot.custodyLocationId === PLACES.mainCellar.id);
const bottle = (state: DemoState, id: string) => state.venue.bottles.find((row) => row.bottle.bottleId === id)!.bottle;

describe("initial state", () => {
  it("is a valid demo state with a valid venue workspace", () => {
    const state = initialState();
    expect(() => parseStockWorkspace(state.venue)).not.toThrow();
    expect(parseDemoState(JSON.parse(JSON.stringify(state)))).not.toBeNull();
    expect(state.delivery.status).toBe("waiting");
    expect(bottle(state, BOTTLES.chardonnay).remainingMl).toBe(600);
    expect(resetDemo()).toEqual(state);
  });
  it("keeps every sealed count known", () => {
    expect(summarizeAvailability(initialState().venue).every((row) => row.sealedPackages !== null && !row.conflicting)).toBe(true);
  });
});

describe("receive", () => {
  it("adds 12 packages to the Main cellar lot and arms a 10 second undo", () => {
    const before = initialState();
    const result = confirmReceipt(before, DELIVERY_ID, NOW);
    const state = ok(result);
    expect(pinotCellar(state)!.packageCount).toBe(18);
    expect(pinotCellar(before)!.packageCount).toBe(6);
    expect(state.delivery.status).toBe("received");
    expect(state.undo?.expiresAt).toBe(NOW + 10_000);
    expect(state.log).toHaveLength(1);
    expect(confirmReceipt(state, DELIVERY_ID, NOW)).toMatchObject({ ok: false, refusal: "out_of_date" });
  });
  it("creates the lot when the wine has none in that place", () => {
    const base = initialState();
    const withoutLot = { ...base, venue: { ...base.venue, lots: base.venue.lots.filter((lot) => lot !== pinotCellar(base)) } };
    const state = ok(confirmReceipt(withoutLot, DELIVERY_ID, NOW));
    expect(pinotCellar(state)).toMatchObject({ lotId: lotIdFor("pinot"), packageCount: 12, locationLabel: "Main cellar" });
  });
  it("Not now changes only the delivery status", () => {
    const base = initialState();
    const state = declineReceipt(base, DELIVERY_ID);
    expect(state.delivery.status).toBe("not_now");
    expect(state.venue).toBe(base.venue);
  });
  it("Undo restores stock, marks the operation and reads Undone; it is a no-op after 10 seconds", () => {
    const received = ok(confirmReceipt(initialState(), DELIVERY_ID, NOW));
    const undone = undoLast(received, NOW + 9_999);
    expect(pinotCellar(undone)!.packageCount).toBe(6);
    expect(undone.delivery.status).toBe("undone");
    expect(undone.log[0].undone).toBe(true);
    expect(undone.undo).toBeNull();
    expect(undoLast(received, NOW + 10_000)).toBe(received);
  });
});

describe("service", () => {
  const { chardonnay } = BOTTLES;
  it("refuses a stale version and a pour larger than the bottle", () => {
    const state = initialState();
    expect(recordPour(state, chardonnay, 150, 1, NOW)).toMatchObject({ ok: false, refusal: "out_of_date" });
    expect(recordPour(state, chardonnay, 601, 2, NOW)).toMatchObject({ ok: false, refusal: "refused_by_stock" });
  });
  it("lowers ml, raises the version and can pour to exactly zero", () => {
    const poured = ok(recordPour(initialState(), chardonnay, 150, 2, NOW));
    expect(bottle(poured, chardonnay)).toMatchObject({ remainingMl: 450, stateVersion: 3, status: "open" });
    const empty = ok(recordPour(poured, chardonnay, 450, 3, NOW));
    expect(bottle(empty, chardonnay).remainingMl).toBe(0);
    expect(bottle(undoLast(empty, NOW), chardonnay).remainingMl).toBe(450);
  });
  it("opens a sealed package into a new open bottle", () => {
    const base = initialState();
    const state = ok(openBottle(base, lotIdFor("riesling"), PLACES.coolRoom.id, NOW));
    expect(state.venue.bottles).toHaveLength(base.venue.bottles.length + 1);
    expect(state.venue.lots.find((lot) => lot.lotId === lotIdFor("riesling"))!.packageCount).toBe(4);
    expect(openBottle(base, lotIdFor("pinot"), PLACES.bar.id, NOW)).toMatchObject({ ok: false, refusal: "refused_by_stock" });
  });
});

describe("count", () => {
  it("keeps drafts out of stock and saves once", () => {
    const base = initialState();
    const slot = base.shelves.find((shelf) => shelf.shelfId === base.count.shelfId)!.slots[0].slotId;
    const draft = setCountEntry(base, slot, 2);
    expect(draft.count.entries[slot]).toBe(2);
    expect(draft.venue).toBe(base.venue);
    expect(setCountEntry(base, "not-a-slot", 2)).toBe(base);
    expect(setCountEntry(draft, slot, null).count.entries).toEqual({});
    const saved = ok(saveCount(draft, NOW));
    expect(saved.count.status).toBe("saved");
    expect(saveCount(saved, NOW)).toMatchObject({ ok: false, refusal: "out_of_date" });
  });
});

describe("collector", () => {
  it("serves a bottle once, refuses the second time, and undo puts it back", () => {
    const start = initialState();
    const id = start.collector.bottles[0].bottleId;
    const served = ok(markServed(start, id, NOW));
    expect(served.collector.bottles.some((row) => row.bottleId === id)).toBe(false);
    expect(markServed(served, id, NOW)).toMatchObject({ ok: false, refusal: "out_of_date" });
    expect(undoLast(served, NOW + 1).collector.bottles).toEqual(start.collector.bottles);
  });
});

describe("undo restores only what the operation changed", () => {
  it("keeps count draft entries made after an unrelated pour", () => {
    const poured = ok(recordPour(initialState(), BOTTLES.chardonnay, 150, 2, NOW));
    const slot = poured.shelves.find((shelf) => shelf.shelfId === poured.count.shelfId)!.slots[0].slotId;
    const drafted = setCountEntry(poured, slot, 1);
    const undone = undoLast(drafted, NOW + 1_000);
    expect(bottle(undone, BOTTLES.chardonnay).remainingMl).toBe(600);
    expect(undone.count.entries[slot]).toBe(1);
  });
  it("keeps a Not now on the delivery made after an unrelated pour", () => {
    const poured = ok(recordPour(initialState(), BOTTLES.chardonnay, 150, 2, NOW));
    const undone = undoLast(declineReceipt(poured, DELIVERY_ID), NOW + 1_000);
    expect(undone.delivery.status).toBe("not_now");
  });
  it("still restores the count draft when the count save itself is undone", () => {
    const base = initialState();
    const slot = base.shelves.find((shelf) => shelf.shelfId === base.count.shelfId)!.slots[0].slotId;
    const saved = ok(saveCount(setCountEntry(base, slot, 1), NOW));
    const undone = undoLast(saved, NOW + 1_000);
    expect(undone.count).toMatchObject({ status: "open", entries: { [slot]: 1 } });
  });
});

describe("venue stays a valid StockWorkspace after every action", () => {
  it("parses after each step of a long sequence, including refusals and undo", () => {
    const steps: ((state: DemoState, at: number) => DemoState)[] = [
      (s, at) => confirmReceipt(s, DELIVERY_ID, at).state,
      (s, at) => undoLast(s, at),
      (s) => declineReceipt(s, DELIVERY_ID),
      (s, at) => confirmReceipt(s, DELIVERY_ID, at).state,
      (s, at) => recordPour(s, BOTTLES.chardonnay, 600, 2, at).state,
      (s, at) => recordPour(s, BOTTLES.pinot, 9_999, 1, at).state,
      (s, at) => openBottle(s, lotIdFor("syrah"), PLACES.mainCellar.id, at).state,
      (s, at) => openBottle(s, lotIdFor("brut"), PLACES.bar.id, at).state,
      (s, at) => undoLast(s, at),
      (s) => setCountEntry(s, s.shelves.find((shelf) => shelf.shelfId === s.count.shelfId)!.slots[1].slotId, 3),
      (s, at) => saveCount(s, at).state,
      (s, at) => undoLast(s, at),
    ];
    let state = initialState();
    steps.forEach((step, index) => {
      state = step(state, NOW + index);
      expect(() => parseStockWorkspace(state.venue)).not.toThrow();
      expect(() => summarizeAvailability(state.venue)).not.toThrow();
      expect(parseDemoState(JSON.parse(JSON.stringify(state)))).not.toBeNull();
    });
  });
});

it("keeps cellar positions unique across adds, reloads and undo", () => {
  const state = initialState();
  const slot = "Rack 1 · Shelf A · Slot 3";
  const next = ok(addToCellar(state, WINES.pinot.wineId, slot, NOW));
  expect(next.venue).toBe(state.venue);
  expect(parseDemoState(JSON.parse(JSON.stringify(next)))).toEqual(next);
  expect(addToCellar(next, WINES.brut.wineId, slot, NOW + 1)).toMatchObject({ ok: false, refusal: "out_of_date" });
  expect(undoLast(next, NOW + 2).collector).toEqual(state.collector);
});
