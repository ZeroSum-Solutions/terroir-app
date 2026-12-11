"use client";

import { MapPin } from "lucide-react";
import { PressButton } from "./press-button";
import type { PreviewWine } from "./wine-card";

export function VenueWineRow({ wine, selected, onSelect }: { wine: PreviewWine; selected: boolean; onSelect: () => void }) {
  return (
    <li className="grid gap-sm border-b border-rule py-md sm:grid-cols-[1fr_auto] sm:items-center">
      <div className="min-w-0">
        <p className="flex items-center gap-xs text-control font-semibold text-mark"><MapPin size={16} strokeWidth={1.75} aria-hidden="true" />{wine.location}</p>
        <h3 className="mt-xs font-serif text-body-lg text-ink">{wine.producer} · {wine.name}</h3>
        <p className="mt-3xs text-control text-ink-soft">{wine.vintage} · {wine.format} · {wine.quantity} sample bottles</p>
      </div>
      <PressButton aria-pressed={selected} onClick={onSelect}>{selected ? "Selected" : "Find this bottle"}</PressButton>
    </li>
  );
}
