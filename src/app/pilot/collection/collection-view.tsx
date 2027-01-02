"use client";
import Image from "next/image";
import { useState, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CollectionWorkspace } from "@/domains/pilot/collection/contract";
import styles from "../service/pilot-flow.module.css";
import { vintageWords } from "./choice-names";
import { HistoryLink } from "./history-link";
import { ListLink } from "./list-link";

type Bottle = CollectionWorkspace["bottles"][number];
type Photo = CollectionWorkspace["photos"][number];

/** How many bottles there are, large enough to read from across the room. */
export function CollectionHead({ data }: { data: CollectionWorkspace }) {
  const bottles = data.bottles.length, places = data.locations.length;
  return (
    <header>
      <h1 className="font-serif">Your collection</h1>
      <p className="mt-sm"><span aria-hidden="true" className={`block font-serif ${bottles < 1000 ? "text-[clamp(7rem,42vw,16rem)]" : "text-[clamp(4rem,24vw,12rem)]"} font-extrabold leading-[0.8] tracking-[-0.06em] tabular-nums text-ink`}>{bottles}</span>
        <span className="mt-md block text-body-lg font-semibold">{bottles} recorded {bottles === 1 ? "bottle" : "bottles"} · {places} confirmed {places === 1 ? "place" : "places"}</span></p>
      <p className="text-control text-ink-soft">{data.tenantName} · private to you</p>
    </header>
  );
}

const PRIORITY = { exact_bottle: 0, label: 1, representative: 2 };

const STATUS: Record<Bottle["status"], string> = { sealed: "Sealed", open: "Open", closed: "Closed" };

/** One bottle as words, with its photograph when its owner took one. What can be done with it opens underneath. */
export function BottleRow({ bottle, data, place, tail, locked, selected, onChoose, primaryPhoto, children }: {
  bottle: Bottle; data: CollectionWorkspace; place: string; tail: string; locked: boolean; selected: boolean; onChoose: () => void; primaryPhoto?: Photo | null; children?: ReactNode;
}) {
  const photo = primaryPhoto !== undefined
    ? (primaryPhoto ?? undefined)
    : data.photos.filter((item) => item.bottleId === bottle.id)
      .sort((a, b) => PRIORITY[a.semantics] - PRIORITY[b.semantics] || b.recordedAt.localeCompare(a.recordedAt) || b.id.localeCompare(a.id))[0];
  const action = bottle.status === "sealed" ? "Move or add a photo" : "Add a photo";
  const about = [bottle.identity.producer_name, bottle.identity.wine_name, vintageWords(bottle.identity), `${bottle.identity.volume_ml} ml`, place, tail].filter(Boolean).join(", ");
  return (
    <article className="grid gap-sm py-lg">
      <CollectionPhoto key={photo?.id ?? bottle.id} photo={photo} bottle={bottle} tenantId={data.scope.tenantId} />
      <h3 className="break-words font-serif text-[1.75rem] font-bold leading-[1.05] tracking-tight">{bottle.identity.wine_name}</h3>
      <p className="text-control">{bottle.identity.producer_name} · {vintageWords(bottle.identity)} · {bottle.identity.volume_ml} ml · {STATUS[bottle.status]}</p>
      <p className="text-control font-semibold">{place}</p>
      <div className="flex flex-wrap items-start justify-between gap-sm">
        {selected ? null : <PressButton disabled={locked} data-choose="" aria-label={`${action}, ${about}`} onClick={onChoose}>{action}</PressButton>}
        <HistoryLink bottleId={bottle.id} tenantId={data.scope.tenantId} about={about} />
        <ListLink bottle={bottle} about={about} />
        <details className="min-w-0 border-0 pt-0 text-caption text-ink-soft"><summary className="py-sm focus-ring">Full bottle ID{tail && <span className={`${styles.mono} ml-xs`}>{tail}</span>}</summary><p className={`${styles.mono} break-all`}>{bottle.id}</p></details>
      </div>
      {children}
    </article>
  );
}

const SHOWS: Record<Photo["semantics"], { caption: string; alt: string }> = {
  exact_bottle: { caption: "Exact bottle photograph", alt: "Photograph of this bottle" },
  label: { caption: "Label photograph", alt: "Label photograph" },
  representative: { caption: "Representative image, not this exact bottle", alt: "Representative owner photograph" },
};

function CollectionPhoto({ photo, bottle, tenantId }: { photo: Photo | undefined; bottle: Bottle; tenantId: string }) {
  const [failed, setFailed] = useState(false);
  // No photograph is the usual case, so it takes no space and needs no words.
  if (!photo) return null;
  if (failed) return <figure><figcaption className={`${styles.photoCaption} text-caption text-ink-soft`}>Photograph unavailable</figcaption></figure>;
  return (
    <figure>
      <div className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded-card bg-surface">
        <Image unoptimized width={800} height={600} className="h-full w-full object-contain" src={`/api/pilot/collection/photo?tenantId=${tenantId}&photoId=${photo.id}`} alt={`${SHOWS[photo.semantics].alt}: ${bottle.identity.producer_name} ${bottle.identity.wine_name}`} referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      </div>
      <figcaption className={`${styles.photoCaption} pt-xs text-caption text-ink-soft`}>{SHOWS[photo.semantics].caption} · captured {new Date(photo.capturedAt).toLocaleDateString()}</figcaption>
    </figure>
  );
}
