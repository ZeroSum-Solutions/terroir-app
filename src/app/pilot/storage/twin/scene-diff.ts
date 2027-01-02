import type { BottleSnapshot, OpeningGeometry, SnappedBottle } from "./scene-types";

/**
 * Reconciles live storage inventory against the last confirmed photograph snapshot,
 * preserving physical depth (`place`: front / middle / back) for ordered slots and
 * unordered identity semantics for piles.
 *
 * Truth guarantees:
 *  - Never displays ghost bottles when `liveCount === 0` after confirmation.
 *  - Never tints an old bottle's photographed pixels as a newly replaced bottle (`replaced`).
 *  - Exposes `confirmedEmptyKeys` so empty-cavity patching ONLY borrows from openings
 *    confirmed empty in the photograph (never from dark occupied bottles).
 */

export type LedgerSyncStatus = "unconfirmed" | "matched" | "moved" | "removed" | "partial" | "added" | "replaced";

export type OpeningLedgerDiff = {
  key: string;
  status: LedgerSyncStatus;
  liveCount: number;
  photoCount: number;
  /** Depth places currently occupied in live inventory (for ordered 1..3-deep rows). */
  occupiedPlaces: readonly number[];
  /** When a bottle here was photographed in another slot of this unit, its source key. */
  movedFromKey: string | null;
  note: string | null;
};

export type LiveBottleEntry = {
  key: string;
  bottleId: string;
  place: number | null;
};

/** Captures a confirmed snapshot of ALL openings (including empty ones) so empty cavities are known. */
export function snapshotFromBottles(
  openings: readonly OpeningGeometry[],
  entries: readonly LiveBottleEntry[],
): BottleSnapshot[] {
  const byKey = new Map<string, SnappedBottle[]>();
  for (const opening of openings) byKey.set(opening.key, []);
  for (const { key, bottleId, place } of entries) {
    const list = byKey.get(key) ?? [];
    list.push({ bottleId, place });
    byKey.set(key, list);
  }
  return [...byKey.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, bottles]) => ({
      key,
      bottles: [...bottles].sort((a, b) => (a.place ?? 99) - (b.place ?? 99) || a.bottleId.localeCompare(b.bottleId)),
    }));
}

/** Returns keys explicitly confirmed as empty when the photograph was taken. */
export function confirmedEmptyKeysFromSnapshot(snapshot: readonly BottleSnapshot[] | null): Set<string> {
  const empty = new Set<string>();
  if (!snapshot) return empty;
  for (const snap of snapshot) {
    if (snap.bottles.length === 0) empty.add(snap.key);
  }
  return empty;
}

export function reconcilePhotoWithLedger(
  openings: readonly OpeningGeometry[],
  liveBottles: readonly LiveBottleEntry[],
  snapshot: readonly BottleSnapshot[] | null,
): Map<string, OpeningLedgerDiff> {
  const liveByKey = new Map<string, SnappedBottle[]>();
  for (const entry of liveBottles) {
    const list = liveByKey.get(entry.key) ?? [];
    list.push({ bottleId: entry.bottleId, place: entry.place });
    liveByKey.set(entry.key, list);
  }

  const out = new Map<string, OpeningLedgerDiff>();
  const placesOf = (items: readonly SnappedBottle[]) =>
    [...new Set(items.map((i) => i.place).filter((p): p is number => p !== null))].sort((a, b) => a - b);

  if (!snapshot) {
    for (const opening of openings) {
      const live = liveByKey.get(opening.key) ?? [];
      out.set(opening.key, {
        key: opening.key,
        status: "unconfirmed",
        liveCount: live.length,
        photoCount: live.length,
        occupiedPlaces: placesOf(live),
        movedFromKey: null,
        note: "Photo not confirmed against cellar yet",
      });
    }
    return out;
  }

  const photoByKey = new Map<string, SnappedBottle[]>();
  const photoOriginOfBottle = new Map<string, { key: string; place: number | null }>();
  for (const snap of snapshot) {
    photoByKey.set(snap.key, snap.bottles);
    for (const b of snap.bottles) photoOriginOfBottle.set(b.bottleId, { key: snap.key, place: b.place });
  }

  for (const opening of openings) {
    const live = liveByKey.get(opening.key) ?? [];
    const photo = photoByKey.get(opening.key) ?? [];
    const occupiedPlaces = placesOf(live);

    const exactMatch = live.length === photo.length && live.every((lb) =>
      photo.some((pb) => pb.bottleId === lb.bottleId && (opening.pile || pb.place === lb.place)),
    );
    if (exactMatch) {
      out.set(opening.key, {
        key: opening.key,
        status: "matched",
        liveCount: live.length,
        photoCount: photo.length,
        occupiedPlaces,
        movedFromKey: null,
        note: null,
      });
      continue;
    }

    if (live.length === 0 && photo.length > 0) {
      out.set(opening.key, {
        key: opening.key,
        status: "removed",
        liveCount: 0,
        photoCount: photo.length,
        occupiedPlaces: [],
        movedFromKey: null,
        note: "Taken out since this photo",
      });
      continue;
    }

    // Check if the same bottle moved depth (front <-> back) within this opening.
    const sameSetDifferentPlace = !opening.pile && live.length === photo.length
      && live.every((lb) => photo.some((pb) => pb.bottleId === lb.bottleId));
    if (sameSetDifferentPlace) {
      out.set(opening.key, {
        key: opening.key,
        status: "moved",
        liveCount: live.length,
        photoCount: photo.length,
        occupiedPlaces,
        movedFromKey: opening.key,
        note: "Moved to another depth inside this slot",
      });
      continue;
    }

    // Check if a bottle currently here was photographed cleanly in another opening.
    const movedSources = live
      .map((lb) => photoOriginOfBottle.get(lb.bottleId)?.key ?? null)
      .filter((src): src is string => src !== null && src !== opening.key);

    if (movedSources.length === live.length && live.length === 1) {
      out.set(opening.key, {
        key: opening.key,
        status: "moved",
        liveCount: live.length,
        photoCount: photo.length,
        occupiedPlaces,
        movedFromKey: movedSources[0],
        note: `Moved here from R${movedSources[0].replace("/", "·C")}`,
      });
      continue;
    }

    // Partial removal: live bottles are a non-empty strict subset of the photographed bottles.
    const allLiveWerePhotographedHere = live.length > 0 && live.length < photo.length
      && live.every((lb) => photo.some((pb) => pb.bottleId === lb.bottleId));
    if (allLiveWerePhotographedHere) {
      out.set(opening.key, {
        key: opening.key,
        status: "partial",
        liveCount: live.length,
        photoCount: photo.length,
        occupiedPlaces,
        movedFromKey: null,
        note: `${photo.length - live.length} bottle(s) removed since this photo`,
      });
      continue;
    }

    if (photo.length === 0 && live.length > 0) {
      out.set(opening.key, {
        key: opening.key,
        status: "added",
        liveCount: live.length,
        photoCount: 0,
        occupiedPlaces,
        movedFromKey: null,
        note: "Placed after this photo",
      });
      continue;
    }

    // Different bottle identity replaced the photographed bottle(s) in this slot.
    out.set(opening.key, {
      key: opening.key,
      status: "replaced",
      liveCount: live.length,
      photoCount: photo.length,
      occupiedPlaces,
      movedFromKey: null,
      note: "Different bottle here than in the photo",
    });
  }

  return out;
}
