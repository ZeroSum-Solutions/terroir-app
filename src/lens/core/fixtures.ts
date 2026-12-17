import type { LocatedBottle, StockIdentity, StockLot, StockWorkspace } from "@/domains/custody/stock-read";
import type { CollectorBottle, CollectorCellar, CountSession, Delivery, Shelf } from "./types";

/** Sample data only. Every name is invented; every id is a fixed lowercase UUID. */
export const uid = (group: number, n: number) => `00000000-0000-4000-8000-${(group * 0x10000 + n).toString(16).padStart(12, "0")}`;

/** The demo calendar year. Drinking windows are read against it, never against the device clock. */
export const DEMO_YEAR = 2026;
export const VENUE_NAME = "Sample House";
export const BUSINESS_NAME = "Sample Hospitality";

export const SCOPE = { actorId: uid(0, 3), tenantId: uid(0, 1), venueId: uid(0, 2) };
export const PLACES = {
  coolRoom: { id: uid(1, 1), label: "Cool room" },
  mainCellar: { id: uid(1, 2), label: "Main cellar" },
  bar: { id: uid(1, 3), label: "Bar" },
} as const;
type PlaceKey = keyof typeof PLACES;

const wine = (n: number, producerName: string, wineName: string, vintageYear: number | null): StockIdentity => ({
  wineId: uid(2, n), packageId: uid(3, n), producerName, wineName,
  vintageKind: vintageYear === null ? "non_vintage" : "year", vintageYear, volumeMl: 750,
});
/** One identity object per wine, reused everywhere: rows that differ in any field conflict. */
export const WINES = {
  chardonnay: wine(1, "Meridian Estate", "Coastal Chardonnay", 2022),
  pinot: wine(2, "Northline Cellars", "Hillside Pinot Noir", 2021),
  brut: wine(3, "Stillwater House", "Reserve Brut", null),
  syrah: wine(4, "Ashgrove Vineyards", "Granite Syrah", 2019),
  grenache: wine(5, "Calder Ridge", "Old Vine Grenache", 2020),
  riesling: wine(6, "Lumen Coast", "Dry Riesling", 2023),
  rose: wine(7, "Fennwick Estate", "Harbour Rosé", 2023),
  cabernet: wine(8, "Orchard Hill", "Gravel Bench Cabernet", 2018),
} as const;
type WineKey = keyof typeof WINES;
export const WINE_LIST: StockIdentity[] = Object.values(WINES);

const LOT_NUMBER: Record<WineKey, number> = { chardonnay: 1, pinot: 2, brut: 3, syrah: 4, grenache: 5, riesling: 6, rose: 7, cabernet: 8 };
export const lotIdFor = (key: WineKey) => uid(4, LOT_NUMBER[key]);

const lot = (key: WineKey, place: PlaceKey, packageCount: number): StockLot => ({
  lotId: lotIdFor(key), tenantId: SCOPE.tenantId, venueId: SCOPE.venueId,
  custodyLocationId: PLACES[place].id, locationLabel: PLACES[place].label,
  packageCount, packageVolumeMl: 750, materializedCount: 0, identity: WINES[key],
});
const openBottle = (n: number, key: WineKey, place: PlaceKey, remainingMl: number, stateVersion: number): LocatedBottle => ({
  bottle: { tenantId: SCOPE.tenantId, venueId: SCOPE.venueId, bottleId: uid(5, n), lotId: lotIdFor(key), wineId: WINES[key].wineId,
    capturedCapacityMl: 750, remainingMl, stateVersion, status: "open" },
  custodyLocationId: PLACES[place].id, locationLabel: PLACES[place].label, identity: WINES[key],
});

export const BOTTLES = { chardonnay: uid(5, 1), pinot: uid(5, 2), brut: uid(5, 3) } as const;
/**
 * When each sample open bottle was opened, as a local time of day. Display only: it is not an
 * operation, so the log starts empty and undo and reset are unchanged. A bottle opened in the demo
 * shows its own log time instead.
 */
export const SAMPLE_OPENED: Readonly<Record<string, { hour: number; minute: number }>> = {
  [BOTTLES.chardonnay]: { hour: 17, minute: 30 }, [BOTTLES.pinot]: { hour: 18, minute: 5 }, [BOTTLES.brut]: { hour: 18, minute: 40 },
};

/** An open bottle's place always has a lot row for its wine (zero is fine), so sealed counts stay known. */
export function venueFixture(): StockWorkspace {
  return {
    actorUserId: uid(0, 4), scope: { ...SCOPE },
    context: { businessName: BUSINESS_NAME, venueName: VENUE_NAME },
    lots: [
      lot("chardonnay", "coolRoom", 8), lot("chardonnay", "bar", 0),
      lot("pinot", "mainCellar", 6), lot("pinot", "bar", 0),
      lot("brut", "coolRoom", 10), lot("brut", "bar", 0),
      lot("syrah", "mainCellar", 4), lot("grenache", "mainCellar", 3),
      lot("riesling", "coolRoom", 5), lot("rose", "bar", 2),
    ],
    bottles: [
      openBottle(1, "chardonnay", "bar", 600, 2),
      openBottle(2, "pinot", "bar", 450, 1),
      openBottle(3, "brut", "bar", 500, 1),
    ],
    observation: { startedAt: "2026-12-15T00:38:00.000Z", completedAt: "2026-12-15T00:38:01.000Z", consistency: "multiquery" },
  };
}

const LAYOUT: Record<PlaceKey, [(WineKey | null)[], (WineKey | null)[]]> = {
  coolRoom: [["chardonnay", "chardonnay", "brut", "brut", "riesling", null], ["riesling", "brut", null, "chardonnay", null, null]],
  mainCellar: [["syrah", "syrah", "grenache", null, "pinot", "pinot"], ["pinot", "pinot", "pinot", "syrah", "grenache", null]],
  bar: [["chardonnay", "pinot", "brut", "rose", "rose", null], ["rose", null, null, null, null, null]],
};
export const shelfIdFor = (place: PlaceKey, shelf: 0 | 1) => uid(7, 0x10 + Object.keys(PLACES).indexOf(place) * 2 + shelf);

export function shelvesFixture(): Shelf[] {
  return (Object.keys(PLACES) as PlaceKey[]).flatMap((place, p) => LAYOUT[place].map((slots, s) => {
    const label = s === 0 ? "A" : "B";
    return { shelfId: shelfIdFor(place, s as 0 | 1), placeId: PLACES[place].id, label,
      slots: slots.map((key, i) => ({ slotId: uid(6, p * 0x100 + s * 0x10 + i + 1), label: `${label}${i + 1}`, wineId: key ? WINES[key].wineId : null })) };
  }));
}

export const DELIVERY_ID = uid(7, 1);
export function deliveryFixture(): Delivery {
  return { deliveryId: DELIVERY_ID, reference: "D-1042", supplier: "Sample Wine Supply", status: "waiting", receivedAt: null,
    lines: [{ lineId: uid(7, 2), wineId: WINES.pinot.wineId, lotId: lotIdFor("pinot"), placeId: PLACES.mainCellar.id,
      packages: 12, vintage: { stated: 2021, uncertain: true } }] };
}

export function countFixture(): CountSession {
  return { countId: uid(7, 3), placeId: PLACES.mainCellar.id, shelfId: shelfIdFor("mainCellar", 1), entries: {}, status: "open", savedAt: null };
}

const cb = (n: number, key: WineKey, place: string, from: number, to: number, source: string, styles: string[]): CollectorBottle => ({
  bottleId: uid(8, n), wineId: WINES[key].wineId, place, window: { from, to, source, sourceDate: "2025-09" }, styles,
});
export function collectorFixture(): CollectorCellar {
  return { ownerLabel: "Sample cellar", bottles: [
    cb(1, "cabernet", "Rack 1", 2024, 2032, "Producer note", ["red", "bold"]),
    cb(2, "cabernet", "Rack 1", 2024, 2032, "Producer note", ["red", "bold"]),
    cb(3, "syrah", "Rack 2", 2022, 2026, "Sample tasting guide", ["red", "bold", "savoury"]),
    cb(4, "pinot", "Rack 2", 2023, 2027, "Producer note", ["red", "light"]),
    cb(5, "chardonnay", "Wine fridge", 2024, 2026, "Sample tasting guide", ["white", "rich"]),
    cb(6, "riesling", "Wine fridge", 2024, 2030, "Producer note", ["white", "crisp"]),
    cb(7, "brut", "Wine fridge", 2023, 2027, "Producer note", ["sparkling", "crisp"]),
    cb(8, "grenache", "Rack 2", 2023, 2028, "Sample tasting guide", ["red", "light"]),
    cb(9, "rose", "Wine fridge", 2024, 2025, "Producer note", ["pink", "crisp"]),
    cb(10, "syrah", "Rack 2", 2025, 2030, "Sample tasting guide", ["red", "bold", "savoury"]),
  ] };
}

// Fixed positions keep each sample bottle in the same slot after a serve or undo.
// The keys also work with cellars saved before positions were displayed.
const positions = new Map([
  [uid(8, 1), "A1"], [uid(8, 2), "A2"],
  [uid(8, 3), "A1"], [uid(8, 4), "A2"],
  [uid(8, 5), "A1"], [uid(8, 6), "A2"], [uid(8, 7), "B1"],
  [uid(8, 8), "B1"], [uid(8, 9), "B2"], [uid(8, 10), "B2"],
]);

export function cellarPosition(bottle: CollectorBottle) {
  const position = bottle.position ?? positions.get(bottle.bottleId);
  return position ? { shelf: position[0], slot: position.slice(1) } : null;
}

export function cellarLocation(bottle: CollectorBottle) {
  const position = cellarPosition(bottle);
  return position ? `${bottle.place} · Shelf ${position.shelf} · Slot ${position.slot}` : bottle.place;
}

export const cellarSlots = ["Rack 1", "Rack 2", "Wine fridge"].flatMap((place) =>
  ["A1", "A2", "A3", "B1", "B2", "B3"].map((position) => ({ place, position, label: `${place} · Shelf ${position[0]} · Slot ${position[1]}` })));

export function availableSlots(cellar: CollectorCellar) {
  const occupied = new Set(cellar.bottles.map(cellarLocation));
  return cellarSlots.filter((slot) => !occupied.has(slot.label));
}
