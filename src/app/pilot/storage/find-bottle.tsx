"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import type { StorageRead, StorageUnit } from "@/domains/pilot/storage/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { CARD, INPUT } from "../setup/setup-api";
import { MoreBottles } from "./more-bottles";
import { byWine, goesOn } from "./slots";
import { count, foundHref, placeWords } from "./unit-words";
import { useBottlePages, useSearch } from "./use-bottle-pages";
import type { Cellar } from "./use-storage";

type Found = StorageRead<"find">["rows"][number];

/**
 * What was searched is kept with this page in the browser's history, so it is there again when the person comes back from a slot. It
 * is not in the address, and only the same account in the same cellar gets it back.
 */
const KEPT = "storageSearch";
const whose = ({ accountId, tenantId }: Cellar) => `${accountId}/${tenantId}`;
function lastSearch(cellar: Cellar): string {
  const kept: unknown = window.history.state?.[KEPT];
  return Array.isArray(kept) && kept[0] === whose(cellar) && typeof kept[1] === "string" ? kept[1] : "";
}

/** Searches the sealed bottles of the cellar. Each slot that has one is a link to the unit, where that slot lights up. `units` are all that the cellar has. */
export function FindBottle({ cellar, units }: { cellar: Cellar; units: readonly StorageUnit[] }) {
  const [text, setText] = useState(() => lastSearch(cellar));
  const search = useSearch(text);
  const of = whose(cellar);
  const id = useId();
  useEffect(() => { window.history.replaceState({ ...window.history.state, [KEPT]: [of, search] }, ""); }, [of, search]);
  return (
    <section role="search" aria-label="Your bottles" className={`${CARD} grid min-w-0 gap-md`}>
      <div>
        <label htmlFor={id} className="text-control font-semibold">Find a bottle</label>
        <input
          id={id} type="search" maxLength={100} autoComplete="off" placeholder="Producer, wine or year" className={`${INPUT} placeholder:text-grey`}
          value={text} onChange={({ target }) => setText(target.value)}
        />
      </div>
      {search && text.trim() ? <Results cellar={cellar} search={search} twice={sameNames(units)} /> : null}
    </section>
  );
}

function Results({ cellar, search, twice }: { cellar: Cellar; search: string; twice: Set<string> }) {
  const pages = useBottlePages({ view: "find", tenantId: cellar.tenantId, text: search }, cellar);
  const found = useRef<HTMLParagraphElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const { rows, next, refused } = pages;
  const all = rows ?? [];
  const wines = byWine(all);
  const words = rows === null ? (refused ? "" : "Looking…") : all.length === 0 ? "No sealed bottle in this cellar matches that."
    : `${all.length.toLocaleString("en")}${next === null ? "" : " or more"} ${all.length === 1 && next === null ? "bottle" : "bottles"} found.`;
  return (
    <>
      <p ref={found} tabIndex={-1} role="status" className="text-control text-ink-soft outline-none">{words}</p>
      <ul ref={list} className="grid gap-md">
        {wines.map((wine) => {
          const many = (bottles: number) => (next !== null && goesOn(wine.rows, all) ? `${bottles.toLocaleString("en")} or more bottles` : count(bottles, "bottle", "bottles"));
          return (
            <li key={wine.packageId} tabIndex={-1} className="focus-ring grid gap-2xs text-control">
              <p className="font-medium wrap-anywhere">{wine.words}</p>
              <ul>
                {inSlots(wine.rows).map(({ spot, place, bottles: [first, ...others] }) => {
                  const href = foundHref(cellar.tenantId, spot.unitId, first);
                  return (
                    <li key={first}>
                      <Link href={href} onClick={guarded(href)} className="inline-flex min-h-11 items-center py-xs underline wrap-anywhere focus-ring">
                        {spot.unitName}{twice.has(spot.unitName) ? ` in ${place}` : ""}: {spot.slotName}{others.length > 0 ? ` (${many(others.length + 1)})` : ""}
                      </Link>
                    </li>
                  );
                })}
                {loose(wine.rows).map(([place, bottles]) => <li key={place} className="flex min-h-11 items-center text-ink-soft wrap-anywhere">{many(bottles)} in {place} without a slot</li>)}
              </ul>
            </li>
          );
        })}
      </ul>
      <MoreBottles pages={pages} count={found} list={list} />
    </>
  );
}

/** The names that more than one of the units have, so the place has to say which one it is. */
function sameNames(units: readonly StorageUnit[]): Set<string> {
  const names = units.map(({ name }) => name);
  return new Set(names.filter((name, index) => names.indexOf(name) !== index));
}
/** Bottles in one pile are one line. The lines go by unit, and in a unit from the first slot to the last. */
function inSlots(rows: readonly Found[]) {
  const slots = new Map<string, { spot: NonNullable<Found["spot"]>; place: string; bottles: string[] }>();
  for (const { spot, place, bottle } of rows) {
    if (!spot) continue;
    const key = `${spot.unitId}/${spot.row}/${spot.column}/${spot.place}`;
    slots.set(key, { spot, place: placeWords(place.path), bottles: [...(slots.get(key)?.bottles ?? []), bottle.bottleId] });
  }
  return [...slots.values()].sort(({ spot: a }, { spot: b }) => a.unitName.localeCompare(b.unitName, "en") || a.unitId.localeCompare(b.unitId) || a.row - b.row || a.column - b.column || (a.place ?? 0) - (b.place ?? 0));
}
function loose(rows: readonly Found[]): [string, number][] {
  const places = new Map<string, number>();
  for (const { spot, place } of rows) if (!spot) places.set(placeWords(place.path), (places.get(placeWords(place.path)) ?? 0) + 1);
  return [...places];
}
