import { slotCount, STORAGE_LOOKS, type StorageLook, type StorageUnit } from "@/domains/pilot/storage/port";
import { placeWords } from "./unit-words";

export const UNIT_FILTER_MIN_UNITS = 2;

export type StorageSpaceFilter = "all" | "open" | "full";
export type StorageLookFilter = "all" | StorageLook;
export type StorageSortOrder = "added" | "open" | "filled";
export type StoragePlaceChoice = { placeId: string; label: string };

export type IndexedStorageUnit = {
  unit: StorageUnit;
  index: number;
  total: number;
  filled: number;
  open: number;
  isFull: boolean;
  fillPercent: number;
  placeLabel: string;
};

export type StorageCapacityTotals = {
  unitCount: number;
  filledSlots: number;
  totalSlots: number;
  openSlots: number;
  meterMax: number;
  fillPercent: number;
  anyOpen: boolean;
  anyFull: boolean;
};

export type StorageFilterCriteria = {
  space: StorageSpaceFilter;
  look: StorageLookFilter;
  place: StoragePlaceChoice | null;
};

export type StorageFilterMetadata = {
  spaceCounts: { all: number; open: number; full: number };
  lookOptions: { look: StorageLook; label: string; count: number }[];
  lookAllCount: number;
  placeOptions: { placeId: string; label: string; count: number }[];
  placeAllCount: number;
  showSpaceChips: boolean;
  showLookChips: boolean;
  showPlaceSelect: boolean;
};

const LOOK_ORDER = Object.keys(STORAGE_LOOKS) as StorageLook[];
export const STORAGE_SORT_OPTIONS: readonly [StorageSortOrder, string][] = [
  ["added", "Default order"],
  ["open", "Most open slots"],
  ["filled", "Most filled"],
];
export const isStorageSortOrder = (value: string): value is StorageSortOrder =>
  STORAGE_SORT_OPTIONS.some(([order]) => order === value);

/** Computes slot counts, open capacity, fill percent, and place label once per loaded unit list. */
export function indexStorageUnits(units: readonly StorageUnit[]): IndexedStorageUnit[] {
  return units.map((unit, index) => {
    const total = slotCount(unit.rows);
    const filled = unit.filled;
    const open = Math.max(0, total - filled);
    const meterMax = Math.max(total, filled);
    return {
      unit,
      index,
      total,
      filled,
      open,
      isFull: filled >= total,
      fillPercent: meterMax > 0 ? Math.min(100, Math.round((filled / meterMax) * 100)) : 0,
      placeLabel: placeWords(unit.place.path),
    };
  });
}

/** Summarizes slot occupancy across all units in one pass. */
export function summarizeStorageCapacity(indexed: readonly IndexedStorageUnit[]): StorageCapacityTotals {
  let filledSlots = 0;
  let totalSlots = 0;
  let openSlots = 0;
  let anyOpen = false;
  let anyFull = false;
  for (const item of indexed) {
    filledSlots += item.filled;
    totalSlots += item.total;
    openSlots += item.open;
    if (item.isFull) anyFull = true;
    else anyOpen = true;
  }
  const meterMax = Math.max(totalSlots, filledSlots);
  const fillPercent = meterMax > 0 ? Math.min(100, Math.round((filledSlots / meterMax) * 100)) : 0;
  return {
    unitCount: indexed.length,
    filledSlots,
    totalSlots,
    openSlots,
    meterMax,
    fillPercent,
    anyOpen,
    anyFull,
  };
}

const matchesSpace = (item: IndexedStorageUnit, space: StorageSpaceFilter) =>
  space === "all" || (space === "open" ? !item.isFull : item.isFull);

const matchesLook = (item: IndexedStorageUnit, look: StorageLookFilter) =>
  look === "all" || item.unit.look === look;

const matchesPlace = (item: IndexedStorageUnit, place: StoragePlaceChoice | null) =>
  place === null || item.unit.place.placeId === place.placeId;

/** Computes cross-filtered counts and visible control dimensions for the current unit list. */
export function buildStorageFilterMetadata(
  indexed: readonly IndexedStorageUnit[],
  summary: StorageCapacityTotals,
  criteria: StorageFilterCriteria,
): StorageFilterMetadata {
  const presentLooks = new Set<StorageLook>();
  const presentPlaces = new Map<string, string>();
  const placeUnitNames = new Map<string, string[]>();
  const spaceCounts = { all: 0, open: 0, full: 0 };
  const lookCounts = new Map<StorageLook, number>();
  let lookAllCount = 0;
  const placeCounts = new Map<string, number>();
  let placeAllCount = 0;

  for (const item of indexed) {
    presentLooks.add(item.unit.look);
    const { placeId } = item.unit.place;
    if (!presentPlaces.has(placeId)) {
      presentPlaces.set(placeId, item.placeLabel);
    }
    const names = placeUnitNames.get(placeId);
    if (names) names.push(item.unit.name);
    else placeUnitNames.set(placeId, [item.unit.name]);

    const okSpace = matchesSpace(item, criteria.space);
    const okLook = matchesLook(item, criteria.look);
    const okPlace = matchesPlace(item, criteria.place);

    if (okLook && okPlace) {
      spaceCounts.all += 1;
      if (item.isFull) spaceCounts.full += 1;
      else spaceCounts.open += 1;
    }
    if (okSpace && okPlace) {
      lookAllCount += 1;
      lookCounts.set(item.unit.look, (lookCounts.get(item.unit.look) ?? 0) + 1);
    }
    if (okSpace && okLook) {
      placeAllCount += 1;
      placeCounts.set(placeId, (placeCounts.get(placeId) ?? 0) + 1);
    }
  }

  const orderedLooks = LOOK_ORDER.filter((look) => presentLooks.has(look) || criteria.look === look);
  const lookOptions = orderedLooks.map((look) => ({
    look,
    label: STORAGE_LOOKS[look],
    count: lookCounts.get(look) ?? 0,
  }));

  const stalePlaceId = criteria.place && !presentPlaces.has(criteria.place.placeId) ? criteria.place.placeId : null;
  if (criteria.place && stalePlaceId) {
    presentPlaces.set(criteria.place.placeId, criteria.place.label);
  }

  const labelFrequency = new Map<string, number>();
  for (const label of presentPlaces.values()) {
    labelFrequency.set(label, (labelFrequency.get(label) ?? 0) + 1);
  }

  const formatPlaceLabel = (placeId: string, baseLabel: string): string => {
    if ((labelFrequency.get(baseLabel) ?? 0) < 2) return baseLabel;
    if (placeId === stalePlaceId) return `${baseLabel} — no units`;
    const names = placeUnitNames.get(placeId) ?? [];
    if (names.length === 0) return `${baseLabel} — no units`;
    const preview = names.length <= 2 ? names.join(", ") : `${names[0]}, ${names[1]} +${names.length - 2} more`;
    return `${baseLabel} — ${preview}`;
  };

  const rawPlaceOptions = [...presentPlaces.entries()]
    .map(([placeId, baseLabel]) => ({
      placeId,
      label: formatPlaceLabel(placeId, baseLabel),
      count: placeCounts.get(placeId) ?? 0,
    }))
    .sort((a, b) => a.label.localeCompare(b.label, "en") || a.placeId.localeCompare(b.placeId));

  const finalLabelCounts = new Map<string, number>();
  for (const option of rawPlaceOptions) {
    finalLabelCounts.set(option.label, (finalLabelCounts.get(option.label) ?? 0) + 1);
  }
  const seenFinalLabels = new Map<string, number>();
  const placeOptions = rawPlaceOptions.map((option) => {
    if ((finalLabelCounts.get(option.label) ?? 0) < 2) return option;
    const index = (seenFinalLabels.get(option.label) ?? 0) + 1;
    seenFinalLabels.set(option.label, index);
    return { ...option, label: `${option.label} #${index}` };
  });

  return {
    spaceCounts,
    lookOptions,
    lookAllCount,
    placeOptions,
    placeAllCount,
    showSpaceChips: (summary.anyOpen && summary.anyFull) || criteria.space !== "all",
    showLookChips: presentLooks.size >= 2 || criteria.look !== "all",
    showPlaceSelect: presentPlaces.size >= 2 || criteria.place !== null,
  };
}

/** Filters and deterministically sorts indexed storage units (preserving original order on ties). */
export function selectStorageUnits(
  indexed: readonly IndexedStorageUnit[],
  criteria: StorageFilterCriteria,
  sortOrder: StorageSortOrder,
): IndexedStorageUnit[] {
  const filtered = indexed.filter(
    (item) => matchesSpace(item, criteria.space) && matchesLook(item, criteria.look) && matchesPlace(item, criteria.place),
  );
  if (sortOrder === "open") {
    filtered.sort((a, b) => b.open - a.open || a.index - b.index);
  } else if (sortOrder === "filled") {
    filtered.sort((a, b) => b.filled - a.filled || a.index - b.index);
  }
  return filtered;
}
