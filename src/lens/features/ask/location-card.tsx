"use client";

import { useEffect, useRef, useState } from "react";
import type { CardOf } from "@/lens/core/cards";
import { openBottlesOf, placeLabel, whereIs, wineById } from "@/lens/core/selectors";
import type { DemoState } from "@/lens/core/types";
import { useDemoStore } from "@/lens/core/use-demo-store";
import { vintageText } from "@/domains/custody/venue-wines";
import { ServiceRecordCard } from "@/lens/features/service/cards";
import { CardFrame } from "@/lens/ui/card-frame";
import { Button, useReducedMotion } from "@/lens/ui/kit";
import { BottleStand } from "@/lens/ui/photo";
import { RackMap } from "@/lens/ui/rack-map";

/** The usual glass for a pour started from the location card. */
export const DEFAULT_POUR_ML = 150;

const known = (value: number | null | undefined) => (value === null || value === undefined ? "Unknown" : String(value));

type Proposal = CardOf<"service.record">;

/** The lot to open from: the lit slot's place when it holds a sealed package, else the first place that does. */
function openProposal(state: DemoState, card: CardOf<"location">, litPlaceId: string | undefined, placeId?: string): Proposal | null {
  const where = whereIs(state, card.wineId, placeId);
  const places = (where?.places ?? []).filter((place) => place.sealed !== null && place.sealed > 0);
  const place = places.find((row) => row.placeId === litPlaceId) ?? places[0];
  const lot = place && state.venue.lots.find((row) => row.identity.wineId === card.wineId && row.custodyLocationId === place.placeId);
  if (!place || !lot) return null;
  return { id: `${card.id}-open-${lot.lotId}`, kind: "service.record", source: { kind: "suggested", why: `You asked to open a bottle from ${place.label}.` },
    action: "open", bottleId: null, lotId: lot.lotId, placeId: place.placeId, ml: 0, expectedVersion: 0 };
}

/** The open bottle to pour from: one in the lit slot's place first, and only in the chosen place when one is set. */
function pourProposal(state: DemoState, card: CardOf<"location">, litPlaceId: string | undefined, placeId?: string): Proposal | null {
  const candidates = openBottlesOf(state, card.wineId, placeId);
  const located = candidates.find((row) => row.custodyLocationId === litPlaceId) ?? candidates[0];
  if (!located) return null;
  return { id: `${card.id}-pour-${located.bottle.bottleId}`, kind: "service.record", source: { kind: "suggested", why: `You asked to log a ${DEFAULT_POUR_ML} ml pour from the open bottle.` },
    action: "pour", bottleId: located.bottle.bottleId, lotId: null, placeId: null, ml: DEFAULT_POUR_ML, expectedVersion: located.bottle.stateVersion };
}

function Figure({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-caption font-semibold text-ink-mute">{label}</dt>
      <dd className="font-figure text-body-lg tabular text-ink">{value}{unit && value !== "Unknown" ? <span className="text-body-sm text-ink-soft"> {unit}</span> : null}</dd>
    </div>
  );
}

/** location: where one wine is, with the lit slot on its shelf. Its actions put a service.record proposal below the card.
 *  With a placeId, figures, places and proposal candidates are for that place only. */
export function LocationCard({ card, placeId }: { card: CardOf<"location">; placeId?: string }) {
  const { state } = useDemoStore();
  const [proposal, setProposal] = useState<{ card: Proposal; nonce: number } | null>(null);
  const reduced = useReducedMotion();
  const proposalRef = useRef<HTMLDivElement>(null);
  // A new proposal sits below the card, often below the fold of the answer: bring it into view.
  useEffect(() => {
    if (proposal) proposalRef.current?.scrollIntoView?.({ block: "nearest", behavior: reduced ? "instant" : "smooth" });
  }, [proposal, reduced]);
  const wine = wineById(card.wineId);
  const where = whereIs(state, card.wineId, placeId);
  const lit = where?.slots.find((slot) => slot.slotId === card.litSlotId);
  const shelf = lit ? state.shelves.find((row) => row.shelfId === lit.shelfId) : undefined;
  const slotLabel = lit ? shelf?.slots.find((slot) => slot.slotId === lit.slotId)?.label : undefined;
  const noneInStock = where !== null && where.sealed === 0 && where.open === 0;
  const toOpen = openProposal(state, card, lit?.placeId, placeId);
  const toPour = pourProposal(state, card, lit?.placeId, placeId);
  const here = placeId ? ` in ${placeLabel(placeId)}` : "";
  const propose = (next: Proposal | null) => { if (next) setProposal((prev) => ({ card: next, nonce: (prev?.nonce ?? 0) + 1 })); };

  return (
    <div className="grid min-w-0 gap-sm">
      <CardFrame card={card} caption="Location">
        <div className="flex gap-sm">
          <div className="min-w-0 flex-1">
            <p className="truncate text-body-sm text-ink-soft">{wine?.producerName ?? "Unknown"}</p>
            <h3 className="font-display text-subheading text-ink">{wine?.wineName ?? "Unknown wine"}</h3>
            <p className="font-figure text-body-sm tabular text-ink-soft">{wine ? `${vintageText(wine)} · ${wine.volumeMl} ml` : "Unknown"}</p>

            <div className="mt-sm flex flex-wrap items-center gap-xs">
              {lit ? (
                <>
                  <span className="text-body font-semibold text-mark">{placeLabel(lit.placeId)} · Shelf {shelf?.label ?? "Unknown"}</span>
                  <span data-testid="location-bin" className="tag-well font-figure tabular text-ink">Bin {slotLabel ?? "Unknown"}</span>
                </>
              ) : <span className="text-body-sm text-ink-soft">No shelf slot on record</span>}
            </div>
          </div>
          <BottleStand wineId={card.wineId} className="h-32" />
        </div>
        {shelf ? <div className="mt-sm"><RackMap shelves={[shelf]} litSlotId={card.litSlotId} placeLabel={lit?.label} wineId={card.wineId} /></div> : null}

        {noneInStock ? (
          <p data-testid="location-none" className="mt-sm text-body font-semibold text-ink">None in stock</p>
        ) : (
          <>
            <dl className="mt-sm grid grid-cols-3 gap-sm border-t border-rule pt-sm">
              <Figure label="Sealed" value={known(where?.sealed)} />
              <Figure label="Open" value={known(where?.open)} />
              <Figure label="Left" value={known(where?.ml)} unit="ml" />
            </dl>
            {where && where.places.length > 0 ? (
              <ul aria-label="By place" className="mt-sm grid gap-3xs text-body-sm">
                {where.places.map((place) => (
                  <li key={place.placeId} className="flex flex-wrap justify-between gap-x-sm">
                    <span className="text-mark">{place.label}</span>
                    <span className="font-figure tabular text-ink-soft">{known(place.sealed)} sealed · {place.open} open</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}

        <div className="mt-md flex flex-wrap justify-end gap-xs">
          <Button data-testid="location-open" disabled={!toOpen} onClick={() => propose(toOpen)}>Open bottle</Button>
          <Button data-testid="location-pour" tone="primary" disabled={!toPour} onClick={() => propose(toPour)}>Log a pour</Button>
        </div>
        {!noneInStock && (!toOpen || !toPour) ? (
          <p className="mt-xs text-end text-body-sm text-ink-soft">{!toOpen && !toPour ? `Nothing to open or pour${here}.` : !toOpen ? `No sealed bottle to open${here}.` : `No open bottle to pour from${here}.`}</p>
        ) : null}
      </CardFrame>
      {proposal ? <div ref={proposalRef} className="min-w-0"><ServiceRecordCard key={proposal.nonce} card={proposal.card} /></div> : null}
    </div>
  );
}
