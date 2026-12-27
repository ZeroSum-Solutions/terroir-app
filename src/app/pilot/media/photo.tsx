"use client";

import Image from "next/image";
import { useState } from "react";

import type { ShownPhotos } from "@/domains/pilot/media/port";

/** One photo as an item's own answer lists it: its id, what it shows and its size, so the page keeps the space. */
export type PhotoProps = { photo: ShownPhotos[number] };
export const photoSource = (mediaId: string) => `/api/pilot/media?id=${mediaId}`;

/**
 * One photo of an item, as `item_photos` answers it. It keeps its space while it loads and when it can't be loaded: it may
 * have been deleted since the page was read, the person may no longer see the item, or the connection failed. A very tall
 * photo is fitted into most of the screen's height. The words of a lost photo share a cell with the empty part that keeps
 * the space, so the box grows with them, however long they are. A taller neighbour in a row doesn't stretch it.
 */
export function Photo({ photo }: PhotoProps) {
  const [failed, setFailed] = useState<string | null>(null);
  const { mediaId, width, height, description } = photo;
  const isLost = failed === mediaId;
  return (
    <div className="relative grid h-fit w-full place-items-center overflow-hidden rounded-card bg-surface-sunken">
      <div className="col-start-1 row-start-1 max-h-[70dvh] w-full" style={{ aspectRatio: `${width} / ${height}` }} />
      {isLost
        ? <p className="col-start-1 row-start-1 wrap-anywhere p-sm text-center text-control text-ink-soft">This photo can’t be shown right now.{description && ` ${description}`}</p>
        : <Image unoptimized width={width} height={height} className="absolute inset-0 h-full w-full object-contain" src={photoSource(mediaId)}
            alt={description ?? "Photo without a description"} referrerPolicy="no-referrer" onError={() => setFailed(mediaId)} />}
    </div>
  );
}
