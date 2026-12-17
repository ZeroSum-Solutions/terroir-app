import type { AvailabilityRow } from "./availability";
import type { StockIdentity } from "./stock-read";

export type VenueWinePlace = { custodyLocationId: string; label: string };
/** One wine in one bottle format, rolled up from observed package/place availability. Read-only. */
export type VenueWine = {
  packageId: string; identity: StockIdentity; places: VenueWinePlace[];
  sealedPackages: number | null; preparedSealed: number; unpreparedPackages: number | null;
  openBottles: number; remainingOpenMl: number; conflicting: boolean; onHand: number | null;
};
export type VenueWineOrder = "name" | "quantity" | "vintage";
export type VenuePlaceOption = { id: string; label: string; text: string };
export type VenueWineTotals = { wines: number; sealedPackages: number | null; openBottles: number; remainingOpenMl: number };

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
const compareId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const add = (left: number, right: number) => {
  const result = left + right;
  if (!Number.isSafeInteger(result)) throw new Error("venue_wine_quantity_overflow");
  return result;
};
const addKnown = (left: number | null, right: number | null) => left === null || right === null ? null : add(left, right);
const byLabel = (a: VenueWinePlace, b: VenueWinePlace) => collator.compare(a.label, b.label) || compareId(a.custodyLocationId, b.custodyLocationId);
const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export const vintageText = (identity: StockIdentity) =>
  identity.vintageKind === "non_vintage" ? "NV" : identity.vintageYear === null ? "Vintage unknown" : String(identity.vintageYear);
/** A known zero with nothing open is not stock in that place. Unknown and conflicting rows always count. */
export const holdsStock = (row: AvailabilityRow) => row.conflicting || row.sealedPackages !== 0 || row.openBottles !== 0;

/** Rolls package/place rows up to one row per package. With placeId, only that place contributes. */
export function summarizeVenueWines(rows: AvailabilityRow[], placeId?: string): VenueWine[] {
  const identities = new Map<string, string>();
  for (const row of rows) {
    const identity = JSON.stringify(row.identity);
    const previous = identities.get(row.packageId);
    // The same package must describe the same wine in every place; never merge two descriptions.
    if (previous !== undefined && previous !== identity) throw new Error("venue_wine_identity_conflict");
    identities.set(row.packageId, identity);
  }
  const wines = new Map<string, VenueWine>();
  for (const row of rows) {
    if (!holdsStock(row) || (placeId !== undefined && row.custodyLocationId !== placeId)) continue;
    const wine = wines.get(row.packageId) ?? { packageId: row.packageId, identity: row.identity, places: [],
      sealedPackages: 0, preparedSealed: 0, unpreparedPackages: 0, openBottles: 0, remainingOpenMl: 0, conflicting: false, onHand: null };
    wines.set(row.packageId, wine);
    if (!wine.places.some((place) => place.custodyLocationId === row.custodyLocationId)) {
      wine.places.push({ custodyLocationId: row.custodyLocationId, label: row.locationLabel });
    }
    wine.conflicting ||= row.conflicting;
    wine.sealedPackages = addKnown(wine.sealedPackages, row.sealedPackages);
    wine.unpreparedPackages = addKnown(wine.unpreparedPackages, row.unmaterializedPackages);
    wine.preparedSealed = add(wine.preparedSealed, row.preparedSealed);
    wine.openBottles = add(wine.openBottles, row.openBottles);
    wine.remainingOpenMl = add(wine.remainingOpenMl, row.remainingOpenMl);
  }
  const result: VenueWine[] = [];
  for (const wine of wines.values()) {
    if (wine.conflicting) { wine.sealedPackages = null; wine.unpreparedPackages = null; }
    wine.onHand = wine.sealedPackages === null ? null : add(wine.sealedPackages, wine.openBottles);
    // A known zero with nothing open is not stock; an unknown quantity stays visible.
    if (wine.sealedPackages === 0 && wine.openBottles === 0) continue;
    wine.places.sort(byLabel);
    result.push(wine);
  }
  return sortVenueWines(result, "name");
}

/** Every white-space separated term must match producer, wine, vintage, format (ml) or a place label. */
export function filterVenueWines(wines: VenueWine[], query: string): VenueWine[] {
  const terms = fold(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...wines];
  return wines.filter((wine) => {
    const fields = [wine.identity.producerName, wine.identity.wineName, vintageText(wine.identity),
      `${wine.identity.volumeMl}ml`, ...wine.places.map((place) => place.label)].map(fold);
    return terms.every((term) => fields.some((field) => field.includes(term)));
  });
}

const vintageRank = (identity: StockIdentity) => identity.vintageKind === "year" && identity.vintageYear !== null ? identity.vintageYear : null;
const compareName = (a: VenueWine, b: VenueWine) => {
  const left = vintageRank(a.identity), right = vintageRank(b.identity);
  const vintage = left === right ? 0 : left === null ? 1 : right === null ? -1 : left - right;
  return collator.compare(a.identity.producerName, b.identity.producerName)
    || collator.compare(a.identity.wineName, b.identity.wineName) || vintage || compareId(a.packageId, b.packageId);
};
/** Larger first; null (unknown) always after every known value. */
const compareDescending = (left: number | null, right: number | null) =>
  left === right ? 0 : left === null ? 1 : right === null ? -1 : right - left;

/** Returns a new array; the input is not changed. */
export function sortVenueWines(wines: VenueWine[], order: VenueWineOrder): VenueWine[] {
  const compare = order === "quantity" ? (a: VenueWine, b: VenueWine) => compareDescending(a.onHand, b.onHand) || compareName(a, b)
    : order === "vintage" ? (a: VenueWine, b: VenueWine) => compareDescending(vintageRank(a.identity), vintageRank(b.identity)) || compareName(a, b)
    : compareName;
  return [...wines].sort(compare);
}

export function venueWineTotals(wines: VenueWine[]): VenueWineTotals {
  return wines.reduce<VenueWineTotals>((total, wine) => ({ wines: total.wines + 1,
    sealedPackages: addKnown(total.sealedPackages, wine.sealedPackages),
    openBottles: add(total.openBottles, wine.openBottles), remainingOpenMl: add(total.remainingOpenMl, wine.remainingOpenMl) }),
  { wines: 0, sealedPackages: 0, openBottles: 0, remainingOpenMl: 0 });
}

/** Options for places that hold stock, unique by ID. Shared labels gain the last six ID characters, or the whole ID when those also match. */
export function venuePlaces(rows: AvailabilityRow[]): VenuePlaceOption[] {
  const places = new Map<string, VenueWinePlace>();
  for (const row of rows) {
    if (holdsStock(row) && !places.has(row.custodyLocationId)) places.set(row.custodyLocationId, { custodyLocationId: row.custodyLocationId, label: row.locationLabel });
  }
  const sorted = [...places.values()].sort(byLabel);
  const short = (place: VenueWinePlace) => `${place.label} · …${place.custodyLocationId.slice(-6)}`;
  const count = new Map<string, number>();
  for (const place of sorted) for (const text of [place.label, short(place)]) count.set(text, (count.get(text) ?? 0) + 1);
  return sorted.map((place) => ({ id: place.custodyLocationId, label: place.label, text: count.get(place.label) === 1 ? place.label
    : count.get(short(place)) === 1 ? short(place) : `${place.label} · ${place.custodyLocationId}` }));
}
