"use client";

import Image from "next/image";
import { useState } from "react";

import type { ShownPhotos } from "@/domains/pilot/media/port";
import { cn } from "@/lib/utils";

/** One photo as an item's own answer lists it: its id, what it shows and its size, so the page keeps the space. */
export type PhotoProps = { photo: ShownPhotos[number] };
export const photoSource = (mediaId: string) => `/api/pilot/media?id=${mediaId}`;

/**
 * One photo of an item, as `item_photos` answers it. It keeps its space while it loads and when it can't be loaded: it may
 * have been deleted since the page was read, the person may no longer see the item, or the connection failed. A very tall
 * photo is fitted into most of the screen's height. The words of a lost photo make a small box grow.
 */
export function Photo({ photo }: PhotoProps) {
  const [failed, setFailed] = useState<string | null>(null);
  const { mediaId, width, height, description } = photo;
  const isLost = failed === mediaId;
  return (
    <div className={cn("relative grid max-h-[70dvh] w-full place-items-center rounded-card bg-surface-sunken", !isLost && "overflow-hidden")} style={{ aspectRatio: `${width} / ${height}` }}>
      {isLost
        ? <p className="p-sm text-center text-control text-ink-soft">This photo can’t be shown right now.{description && ` ${description}`}</p>
        : <Image unoptimized width={width} height={height} className="absolute inset-0 h-full w-full object-contain" src={photoSource(mediaId)}
            alt={description ?? "Photo without a description"} referrerPolicy="no-referrer" onError={() => setFailed(mediaId)} />}
    </div>
  );
}
