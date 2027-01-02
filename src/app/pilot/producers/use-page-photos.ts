"use client";

import { useState } from "react";

import type { AttachedPhotos, ShownPhotos } from "@/domains/pilot/media/port";
import type { ProducerCommand, ProducerRead } from "@/domains/pilot/producers/port";
import type { Refused } from "./producers-api";

type Page = ProducerRead<"page">["page"];
type Save = Extract<ProducerCommand, { kind: "save_page" }>;
type Some = readonly { mediaId: string }[];
/** What the picker last said. Null: it can't be saved now. Undefined, before it says anything: the photos are as they were opened. */
type Picked = AttachedPhotos | null | undefined;

const told = (photos: readonly { mediaId: string; description: string | null }[]) => JSON.stringify(photos.map(({ mediaId, description }) => [mediaId, description]));
export const samePhotos = (some: ShownPhotos, others: ShownPhotos) => told(some) === told(others);
/** The ids of those that the others don't have. */
const missingFrom = (others: Some, some: Some) => some.map(({ mediaId }) => mediaId).filter((mediaId) => !others.some((photo) => photo.mediaId === mediaId));

/**
 * The photos in the form of a page: what the picker says, and what became of those that were there when the form opened.
 * Nobody is told whether a photo that vanished was deleted or is only hidden. So one that the person removes because the form
 * asks for it isn't sent as shown: when it is hidden, it stays on the page. One that they take away by themselves goes.
 */
export function usePagePhotos(page: Page | null, newest: Page | null, problem: (Refused & { command: ProducerCommand }) | null) {
  const [picked, setPicked] = useState<Picked>();
  /** The opened ones that are taken away, and why. It is settled when they go, whatever a later read says of them. */
  const [gone, setGone] = useState<Record<string, "asked" | "own">>({});
  /** While nothing can be saved, the picker doesn't say what is taken away. This is what the form had asked for until then. */
  const [askedFor, setAskedFor] = useState<readonly string[] | null>(null);
  /** The last save that was refused for a photo, and what was known of the page then. */
  const [refusal, setRefusal] = useState<{ save: Save; before: Page | null } | null>(null);
  const refused = problem?.code === "MEDIA_NOT_FOUND" && problem.command.kind === "save_page" ? problem.command : null;
  if (refused && refused !== refusal?.save) setRefusal({ save: refused, before: newest });

  const opened = page?.photos ?? [], sent = refused?.photos?.photos ?? [];
  const lost = refusal && newest ? missingFrom(newest.photos, opened) : [];
  const isNew = refusal !== null && newest !== refusal.before && !sent.some(({ mediaId }) => lost.includes(mediaId));
  // A photo that isn't ready yet is something to save too.
  const isOther = (photos: Picked) => photos !== undefined && (photos === null || told(photos.photos) !== told(opened));
  return {
    picked, /** Whether there is something to save. */ isChanged: isOther(picked),
    /** Opened ones that a save may be refused for. */ lost,
    /** New ones, when one of them was the reason: nobody keeps a photo that nothing uses for longer than a day. */ spent: isNew ? missingFrom(opened, sent) : [],
    /** How many a save deletes. */ deletes: picked ? Object.values(gone).filter((why) => why === "own").length : 0,
    /** What a save sends. */ listed: picked && { ...picked, shown: picked.shown.filter((mediaId) => gone[mediaId] !== "asked") },
    /** Answers whether there is something to save now. */
    pick(photos: AttachedPhotos | null): boolean {
      const asks = askedFor ?? lost;
      setPicked(photos);
      setAskedFor(photos ? null : asks);
      if (photos) setGone((before) => Object.fromEntries(missingFrom(photos.photos, opened).map((mediaId) => [mediaId, before[mediaId] ?? (asks.includes(mediaId) ? "asked" : "own")])));
      return isOther(photos);
    },
    /** The photos are as they were opened, or the form stands on a newer page. */
    startOver() { setPicked(undefined); setGone({}); setRefusal(null); setAskedFor(null); },
  };
}
