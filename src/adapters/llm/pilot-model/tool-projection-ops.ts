import { everyRow, asArray, copyEvidenceIds, copyPrimitive, copyRef, isRecord, registerEvidenceIds, registerId, sanitizePrivateTitle, type Obj, type Scrubber } from "./title-sanitize";
import type { RefRegistry } from "./ref-map";

/**
 * What a live model is shown of the losses, open-bottle-age and venue-overview tools. Each field is named: a field a tool
 * adds later is not sent until it is added here. Record ids become `ref_N` tokens, names go through the scrubber
 * and the private-title filter. What a person typed with a loss is never sent, only that there is a note.
 */
export const OPS_TOOLS: ReadonlySet<string> = new Set(["losses_summary", "open_bottle_age", "venue_overview", "venue_places", "venue_settings"]);

const copyAll = (out: Obj, src: Obj, keys: readonly string[], scrub: Scrubber, nullable: ReadonlySet<string> = new Set()) => {
  for (const key of keys) copyPrimitive(out, src, key, scrub, nullable.has(key));
};

export function collectOpsRefs(toolName: string, data: Obj, registry: RefRegistry, privateIds: ReadonlySet<string>): void {
  if (toolName === "losses_summary") {
    for (const row of everyRow(data.totals)) if (isRecord(row)) registerEvidenceIds(row.evidenceIds, registry, privateIds);
    for (const row of everyRow(data.entries)) {
      if (!isRecord(row)) continue;
      registerId(row.bottleId, registry, privateIds);
      registerEvidenceIds(row.evidenceIds, registry, privateIds);
    }
  } else if (toolName === "open_bottle_age") {
    for (const row of everyRow(data.bottles)) {
      if (!isRecord(row)) continue;
      registerId(row.bottleId, registry, privateIds);
      registerEvidenceIds(row.evidenceIds, registry, privateIds);
    }
  } else if (toolName === "venue_settings") {
    registerEvidenceIds(data.evidenceIds, registry, privateIds);
  } else if (toolName === "venue_places") {
    for (const row of everyRow(data.places)) {
      if (!isRecord(row)) continue;
      registerId(row.placeId, registry, privateIds);
      registerId(row.parentId, registry, privateIds);
      registerEvidenceIds(row.evidenceIds, registry, privateIds);
    }
  } else if (toolName === "venue_overview") {
    for (const section of [data.places, data.stock]) if (isRecord(section)) registerEvidenceIds(section.evidenceIds, registry, privateIds);
    if (isRecord(data.places)) {
      for (const room of everyRow(data.places.rooms)) {
        if (!isRecord(room)) continue;
        registerId(room.placeId, registry, privateIds);
        registerEvidenceIds(room.evidenceIds, registry, privateIds);
      }
    }
  }
}

/** The count of bottles the read could not see, null included: it means "not counted". */
function copyUncounted(out: Obj, data: Obj, scrub: Scrubber): void {
  if (!isRecord(data.uncountedBottles)) return;
  const uncounted: Obj = {};
  copyPrimitive(uncounted, data.uncountedBottles, "count", scrub, true);
  out.uncountedBottles = uncounted;
}

function projectLosses(data: Obj, registry: RefRegistry, scrub: Scrubber): Obj {
  const out: Obj = {};
  copyAll(out, data, ["asOf", "from", "to", "entryCount"], scrub);
  out.totals = asArray(data.totals).filter(isRecord).map((row) => {
    const item: Obj = {};
    copyAll(item, row, ["kind", "reason", "entries", "wholeBottles", "volumeMl"], scrub, new Set(["reason"]));
    copyEvidenceIds(item, row, scrub);
    return item;
  });
  out.entries = asArray(data.entries).filter(isRecord).map((row) => {
    const item: Obj = {};
    copyRef(item, row, "bottleId", registry);
    copyAll(item, row, ["kind", "reason", "occurredAt", "volumeMl", "wholeBottle"], scrub, new Set(["reason"]));
    if (typeof row.wine === "string") item.wine = sanitizePrivateTitle(scrub(row.wine));
    if (row.hasNote === true) item.hasNote = true;
    copyEvidenceIds(item, row, scrub);
    return item;
  });
  return out;
}

function projectOpenBottles(data: Obj, registry: RefRegistry, scrub: Scrubber): Obj {
  const out: Obj = {};
  copyAll(out, data, ["asOf", "coverageScope", "checkAfterDays"], scrub);
  copyUncounted(out, data, scrub);
  if (isRecord(data.totals)) {
    const totals: Obj = {};
    copyAll(totals, data.totals, ["openBottles", "check", "recent", "unknown"], scrub);
    out.totals = totals;
  }
  out.bottles = asArray(data.bottles).filter(isRecord).map((row) => {
    const item: Obj = {};
    copyRef(item, row, "bottleId", registry);
    copyAll(item, row, ["remainingMl", "capacityMl", "openedAt", "daysOpen", "state"], scrub, new Set(["openedAt", "daysOpen"]));
    if (typeof row.place === "string") item.place = sanitizePrivateTitle(scrub(row.place));
    if (typeof row.wine === "string") item.wine = sanitizePrivateTitle(scrub(row.wine));
    copyEvidenceIds(item, row, scrub);
    return item;
  });
  return out;
}

function projectOverview(data: Obj, registry: RefRegistry, scrub: Scrubber): Obj {
  const out: Obj = {};
  copyPrimitive(out, data, "asOf", scrub);
  copyUncounted(out, data, scrub);
  if (isRecord(data.places)) {
    const places: Obj = {};
    copyAll(places, data.places, ["complete", "reason", "activeRooms", "activeBins"], scrub);
    const sentRooms = asArray(data.places.rooms).length;
    const allRooms = everyRow(data.places.rooms).length;
    // Rooms the domain left out and rooms this projection cuts are both said, so a short list is never read as the whole.
    const notShown = (typeof data.places.roomsNotShown === "number" ? data.places.roomsNotShown : 0) + (allRooms - sentRooms);
    if (notShown > 0) places.roomsNotShown = notShown;
    copyEvidenceIds(places, data.places, scrub);
    // A section that could not be totalled has no list: an empty one would read as "no rooms".
    if (Array.isArray(data.places.rooms)) places.rooms = asArray(data.places.rooms).filter(isRecord).map((room) => {
      const item: Obj = {};
      copyRef(item, room, "placeId", registry);
      copyAll(item, room, ["activeBins"], scrub);
      if (typeof room.name === "string") item.name = sanitizePrivateTitle(scrub(room.name));
      copyEvidenceIds(item, room, scrub);
      return item;
    });
    out.places = places;
  }
  if (isRecord(data.stock)) {
    const stock: Obj = {};
    copyAll(stock, data.stock, ["complete", "reason", "coverageScope", "sealedPackages", "openBottles", "openRemainingMl", "wines"], scrub);
    copyEvidenceIds(stock, data.stock, scrub);
    out.stock = stock;
  }
  return out;
}

function projectPlaces(data: Obj, registry: RefRegistry, scrub: Scrubber): Obj {
  const out: Obj = {};
  copyPrimitive(out, data, "asOf", scrub);
  if (isRecord(data.youCan)) {
    const youCan: Obj = {};
    copyAll(youCan, data.youCan, ["addPlaces", "moveSealedBottles"], scrub);
    out.youCan = youCan;
  }
  out.places = asArray(data.places).filter(isRecord).map((row) => {
    const item: Obj = {};
    copyRef(item, row, "placeId", registry);
    copyRef(item, row, "parentId", registry);
    copyAll(item, row, ["kind"], scrub);
    if (typeof row.name === "string") item.name = sanitizePrivateTitle(scrub(row.name));
    copyEvidenceIds(item, row, scrub);
    return item;
  });
  return out;
}

function projectSettings(data: Obj, scrub: Scrubber): Obj {
  const out: Obj = {};
  copyAll(out, data, ["asOf", "timeZone", "dayStartHour", "youCanEdit"], scrub, new Set(["timeZone", "dayStartHour"]));
  out.notChosen = asArray(data.notChosen).filter((item): item is string => typeof item === "string").map((item) => scrub(item));
  copyEvidenceIds(out, data, scrub);
  return out;
}

export function projectOpsData(toolName: string, data: Obj, registry: RefRegistry, scrub: Scrubber): Obj {
  if (toolName === "venue_places") return projectPlaces(data, registry, scrub);
  if (toolName === "venue_settings") return projectSettings(data, scrub);
  if (toolName === "losses_summary") return projectLosses(data, registry, scrub);
  if (toolName === "open_bottle_age") return projectOpenBottles(data, registry, scrub);
  return projectOverview(data, registry, scrub);
}
