"use client";

import type { ReactNode } from "react";
import type { LocatedBottle } from "@/domains/custody/stock-read";
import { INPUT } from "./service-bottle-card";
import { MoreSection } from "./service-more";
import { vintageWord } from "./service-words";

const normalize = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase();
const searchText = (row: LocatedBottle) => normalize(`${row.identity.producerName} ${row.identity.wineName} ${vintageWord(row.identity)} ${row.identity.vintageYear ?? ""} ${row.locationLabel} ${row.bottle.bottleId}`);

/** Open bottles first, then sealed bottles behind a closed section. Finished bottles only show when chosen. */
export function ServiceBottleList({ bottles, selected, hasDraft, query, onQuery, setupWaiting, renderCard }: {
  bottles: LocatedBottle[]; selected: LocatedBottle | null; hasDraft: boolean; query: string; onQuery: (value: string) => void;
  setupWaiting: boolean; renderCard: (row: LocatedBottle) => ReactNode;
}) {
  const term = normalize(query.trim());
  const visible = bottles.filter(row => row.bottle.status !== "closed" && (!term || searchText(row).includes(term)));
  const selectedHidden = !!selected && !visible.some(row => row.bottle.bottleId === selected.bottle.bottleId);
  const open = visible.filter(row => row.bottle.status === "open");
  const sealed = visible.filter(row => row.bottle.status === "sealed");
  if (selectedHidden && selected.bottle.status === "open") open.push(selected);
  if (selectedHidden && selected.bottle.status === "sealed") sealed.push(selected);
  const setupHint = setupWaiting ? " Received bottles may need setting up under “Set up received bottles” below." : "";
  const message = selectedHidden
    ? selected.bottle.status === "closed"
      ? `${!visible.length ? term ? "No other bottles match this search. " : "No other open or sealed bottles." : ""}The chosen bottle is finished. It stays here so you can check it.${hasDraft ? " Its unsent entry is still here." : ""}`
      : `${!visible.length ? "No bottles match this search. " : ""}The chosen bottle stays visible${hasDraft ? " with its unsent entry" : ""}, even though it doesn’t match the search.`
    : !visible.length ? term ? `No bottles match “${query.trim()}”.` : `No open or sealed bottles here yet.${setupHint}` : "";
  return <section aria-label="Bottles" className="space-y-md">
    <label className="block text-control font-medium">Find a bottle
      <span className="block text-ink-soft font-normal">Wine, producer, place or bottle number</span>
      <input type="search" maxLength={200} className={`${INPUT} mt-xs`} value={query} onChange={event => onQuery(event.target.value)} /></label>
    <div>
      <h3 className="font-serif text-subheading">Open bottles <span className="text-control text-ink-soft">({open.length})</span></h3>
      {open.length ? <ul aria-label="Open bottles" className="mt-sm grid gap-sm sm:grid-cols-2">{open.map(renderCard)}</ul>
        : <p className="mt-xs text-control text-ink-soft">{term ? "No open bottles match." : "No bottles are open right now. Open one from the sealed bottles below."}</p>}
    </div>
    {selected?.bottle.status === "closed" ? <div>
      <h3 className="font-serif text-subheading">Finished bottle</h3>
      <ul aria-label="Finished bottle" className="mt-sm grid gap-sm sm:grid-cols-2">{renderCard(selected)}</ul>
    </div> : null}
    <MoreSection title={`Sealed bottles ready to open (${sealed.length})`} hint="Open the next one, or record one as written off or sold whole." forceOpen={!!term || selected?.bottle.status === "sealed"}>
      {sealed.length ? <ul aria-label="Sealed bottles" className="grid gap-sm sm:grid-cols-2">{sealed.map(renderCard)}</ul>
        : <p className="text-control text-ink-soft">{term ? "No sealed bottles match." : `No sealed bottles here.${setupHint}`}</p>}
    </MoreSection>
    <p role="status" aria-label="Bottle search results" aria-atomic="true" className="text-control text-ink-soft">{message}</p>
  </section>;
}
