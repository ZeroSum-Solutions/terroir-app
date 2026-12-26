"use client";

import Image from "next/image";
import { useState } from "react";

import type { ShownPhotos } from "@/domains/pilot/media/port";

/** One photo as an item's own answer lists it: its id, what it shows and its size, so the page keeps the space. */
export type PhotoProps = { photo: ShownPhotos[number] };
export const photoSource = (mediaId: string) => `/api/pilot/media?id=${mediaId}`;

/**
 * One photo of an item, as `item_photos` answers it. It keeps its space while it loads and when it can't be loaded: it may
 * have been deleted since the page was read, or the person may no longer see the item.
 */
export function Photo({ photo }: PhotoProps) {
  const [failed, setFailed] = useState<string | null>(null);
  const { mediaId, width, height, description } = photo;
  return (
    <div className="grid w-full place-items-center overflow-hidden rounded-card bg-surface-sunken" style={{ aspectRatio: `${width} / ${height}` }}>
      {failed === mediaId
        ? <p className="p-sm text-center text-control text-ink-soft">This photo isn’t available.</p>
        : <Image unoptimized width={width} height={height} className="h-full w-full object-contain" src={photoSource(mediaId)}
            alt={description ?? "Photo without a description"} referrerPolicy="no-referrer" onError={() => setFailed(mediaId)} />}
    </div>
  );
}
