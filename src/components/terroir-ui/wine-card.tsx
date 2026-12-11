"use client";

import Image from "next/image";
import { useState } from "react";
import { PressButton } from "./press-button";

export type PreviewWine = { id: string; producer: string; name: string; vintage: string; region: string; format: string; location: string; quantity: number; style: string; meal: string; occasion: string; image?: { src: string; alt: string } };

export function WineCard({ wine, selected = false, onSelect }: { wine: PreviewWine; selected?: boolean; onSelect: () => void }) {
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const hasImage = wine.image && wine.image.src !== failedImage;
  return (
    <article className="overflow-hidden rounded-card border border-rule bg-surface">
      <div className="relative flex aspect-[3/4] items-center justify-center bg-surface-raised p-lg">
        {hasImage && wine.image ? <Image src={wine.image.src} alt={wine.image.alt} fill loading="lazy" sizes="(max-width: 640px) 90vw, 360px" className="object-contain p-lg" onError={() => setFailedImage(wine.image!.src)} /> : (
          <div className="w-full border-y border-rule py-xl text-center">
            <p className="font-serif text-heading text-ink">{wine.producer}</p>
            <p className="mt-sm text-body text-ink-soft">{wine.name}</p>
            <p className="mt-xl text-control text-grey">{wine.image ? "Photograph unavailable" : "Portrait photograph pending"}</p>
          </div>
        )}
        <span className="absolute start-sm top-sm rounded-pill bg-surface px-sm py-3xs text-ledger text-ink-soft">Sample bottle</span>
      </div>
      <div className="p-md">
        <p className="text-control text-grey">{wine.producer}</p>
        <h3 className="mt-3xs font-serif text-subheading text-ink">{wine.name}</h3>
        <p className="mt-xs text-control text-ink-soft">{wine.vintage} · {wine.region} · {wine.format}</p>
        <p className="mt-xs text-control text-ink-soft">{wine.location}</p>
        <p className="mt-sm text-control text-grey">Price and rarity: no sourced data</p>
        <PressButton className="mt-md w-full" aria-pressed={selected} onClick={onSelect}>{selected ? "Selected bottle" : "View sample bottle"}</PressButton>
      </div>
    </article>
  );
}
