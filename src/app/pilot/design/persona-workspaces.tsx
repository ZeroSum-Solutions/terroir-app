"use client";

import { useId, useState } from "react";
import { CellarExplorer, SAMPLE_SHELVES } from "@/components/terroir-ui/cellar-explorer";
import { PressButton } from "@/components/terroir-ui/press-button";
import { VenueWineRow } from "@/components/terroir-ui/venue-wine-row";
import { WineCard, type PreviewWine } from "@/components/terroir-ui/wine-card";
import { startSurface, type PersonaPreference } from "@/domains/personas/preferences";
import { SAMPLE_WINES } from "./sample-data";

type Props = { wines: PreviewWine[]; selected: string | null; onSelect: (wine: PreviewWine) => boolean };

export function ServiceWorkspace({ wines, selected, onSelect }: Props) {
  return (
    <section aria-label="Service workspace">
      <div className="mb-md flex flex-wrap justify-between gap-sm"><h2 className="font-serif text-heading-sm text-ink">At the venue</h2><p className="text-control text-grey">Location comes first</p></div>
      {wines.length ? <ul>{wines.map((wine) => <VenueWineRow key={wine.id} wine={wine} selected={selected === wine.id} onSelect={() => onSelect(wine)} />)}</ul> : <EmptySearch />}
    </section>
  );
}

export function CollectorWorkspace({ wines, selected, onSelect, preference }: Props & { preference: PersonaPreference }) {
  const initial = startSurface(preference);
  const [view, setView] = useState(initial === "cellar" ? "cellar" : initial === "comparison" ? "comparison" : "gallery");
  return (
    <section aria-label="Collector workspace">
      <div className="mb-lg flex flex-wrap items-start justify-between gap-md">
        <h2 className="font-serif text-heading-sm text-ink">The collection</h2>
        <div role="group" aria-label="Collection view" className="flex flex-wrap gap-xs">
          {(["gallery", "cellar", "comparison"] as const).map((option) => <PressButton key={option} aria-pressed={view === option} onClick={() => setView(option)}>{option === "gallery" ? "Bottles" : option === "cellar" ? "Cellar" : "Compare"}</PressButton>)}
        </div>
      </div>
      {view === "gallery" ? <WineGallery wines={wines} selected={selected} onSelect={onSelect} /> : view === "cellar" ? <CellarExplorer shelves={SAMPLE_SHELVES} wines={SAMPLE_WINES} onSelect={onSelect} /> : (
        <div className="rounded-card border border-edge bg-surface p-lg">
          <h3 className="font-serif text-subheading text-ink">A comparison needs a source</h3>
          <p className="mt-sm text-control text-ink-soft">Show the wine, vintage, format, seller, currency and observation date together. These sample bottles have no verified price or rarity records.</p>
          <PressButton className="mt-md" disabled>Compare verified offers</PressButton>
        </div>
      )}
    </section>
  );
}

export function DiscoveryWorkspace({ wines, selected, onSelect, preference }: Props & { preference: PersonaPreference }) {
  const [meal, setMeal] = useState("all");
  const [occasion, setOccasion] = useState("all");
  const mealId = useId();
  const occasionId = useId();
  const matching = wines.filter((wine) => (meal === "all" || wine.meal === meal) && (occasion === "all" || wine.occasion === occasion));
  const mealControl = <label htmlFor={mealId} className="text-control text-ink-soft">Meal<select id={mealId} className="mt-xs block min-h-11 w-full rounded-md border border-edge bg-surface px-sm text-control text-ink focus-ring" value={meal} onChange={(event) => setMeal(event.target.value)}><option value="all">Any meal</option><option value="fish">Fish</option><option value="pasta">Pasta</option></select></label>;
  const occasionControl = <label htmlFor={occasionId} className="text-control text-ink-soft">Occasion<select id={occasionId} className="mt-xs block min-h-11 w-full rounded-md border border-edge bg-surface px-sm text-control text-ink focus-ring" value={occasion} onChange={(event) => setOccasion(event.target.value)}><option value="all">Any occasion</option><option value="dinner">Dinner</option><option value="weekend">Weekend</option><option value="celebration">Celebration</option></select></label>;
  return (
    <section aria-label="Discovery workspace">
      <h2 className="font-serif text-heading-sm text-ink">What is the occasion?</h2>
      <p className="mt-xs text-control text-ink-soft">Sample tags demonstrate the filters. They are not sourced pairing recommendations.</p>
      <div className="my-lg grid gap-md sm:grid-cols-2">{preference.goal === "occasion" ? <>{occasionControl}{mealControl}</> : <>{mealControl}{occasionControl}</>}</div>
      <WineGallery wines={matching} selected={selected} onSelect={onSelect} />
      <div className="mt-lg flex flex-wrap items-center gap-md rounded-card border border-rule bg-surface p-md"><PressButton disabled>Continue to seller</PressButton><p className="text-control text-ink-soft">Checkout is unavailable in this preview. No offers or sellers are connected.</p></div>
    </section>
  );
}

function WineGallery({ wines, selected, onSelect }: Props) {
  return wines.length ? <div className="grid gap-lg sm:grid-cols-2 lg:grid-cols-3">{wines.map((wine) => <WineCard key={wine.id} wine={wine} selected={selected === wine.id} onSelect={() => onSelect(wine)} />)}</div> : <EmptySearch />;
}

function EmptySearch() {
  return <p role="status" className="rounded-card border border-rule bg-surface p-lg text-control text-ink-soft">No sample wines match. Try a different name, location or filter.</p>;
}
