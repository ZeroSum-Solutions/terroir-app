"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import type { StorageRead, StorageUnit } from "@/domains/pilot/storage/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { CARD } from "../setup/setup-api";
import { MoreBottles } from "./more-bottles";
import { RackModel } from "./rack-model";
import { SearchField } from "./search-field";
import { byWine, goesOn } from "./slots";
import { count, foundHref, placeWords } from "./unit-words";
import { searchWords, useBottlePages, useSearch } from "./use-bottle-pages";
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
  useEffect(() => { window.history.replaceState({ ...window.history.state, [KEPT]: [of, search] }, ""); }, [of, search]);
  return (
    <section role="search" aria-label="Your bottles" className={`${CARD} grid min-w-0 gap-md`}>
      <SearchField label="Find a bottle" strong hint="Producer, wine or year" value={text} onChange={setText} />
      {search && text.trim() ? <Results cellar={cellar} search={search} typing={searchWords(text) !== search} units={units} /> : null}
    </section>
  );
}

/**
 * What a search found. While the person is `typing` something else, or the account was checked again, it can be the wrong answer or an
 * old place, so then nothing of it shows until the new one is there.
 */
function Results({ cellar, search, typing, units }: { cellar: Cellar; search: string; typing: boolean; units: readonly StorageUnit[] }) {
  const pages = useBottlePages({ view: "find", tenantId: cellar.tenantId, text: search }, cellar);
  const found = useRef<HTMLParagraphElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const { next, old, refused } = pages;
  const rows = typing || old ? null : pages.rows;
  const all = rows ?? [];
  const twice = sameNames(units, all);
  // A line or a button can have the focus when it goes, and then the words that say what happens take it.
  const line = useRef<Element | null>(null);
  useEffect(() => {
    if (!line.current || line.current.isConnected) return;
    line.current = null;
    if (document.activeElement === document.body) found.current?.focus({ preventScroll: true });
  });
  const wines = byWine(all);
  const words = typing ? "Looking…" : rows === null ? (refused ? "" : old ? "Checking where the bottles are…" : "Looking…") : all.length === 0 ? "No sealed bottle in this cellar matches that."
    : `${all.length.toLocaleString("en")}${next === null ? "" : " or more"} ${all.length === 1 && next === null ? "bottle" : "bottles"} found.`;
  return (
    <>
      <p ref={found} tabIndex={-1} role="status" className="text-control text-ink-soft outline-none">{words}</p>
      <div className="grid min-w-0 gap-md" onFocus={({ target }) => { line.current = target; }} onBlur={({ relatedTarget }) => { if (relatedTarget) line.current = null; }}>
        <ul ref={list} className="grid gap-md">
          {wines.map((wine) => {
            const many = (bottles: number) => (next !== null && goesOn(wine.rows, all) ? `${bottles.toLocaleString("en")} or more bottles` : count(bottles, "bottle", "bottles"));
            const without = loose(wine.rows);
            return (
              <li key={wine.packageId} tabIndex={-1} className="focus-ring grid gap-2xs text-control">
                <p className="font-medium wrap-anywhere">{wine.words}</p>
                {inUnits(wine.rows).map(([unitId, slots]) => {
                  const rack = units.find((unit) => unit.unitId === unitId);
                  return (
                    <div key={unitId} className="flex items-start gap-md">
                      {rack ? <span className="block w-16 shrink-0 py-xs"><RackModel rows={rack.rows} lit={slots.map(({ spot }) => spot)} /></span> : null}
                      <ul className="min-w-0">
                        {slots.map(({ spot, place, bottles: [first, ...others] }) => {
                          const href = foundHref(cellar.tenantId, unitId, first);
                          return (
                            <li key={first}>
                              <Link href={href} onClick={guarded(href)} className="inline-flex min-h-11 items-center py-xs underline wrap-anywhere focus-ring">
                                {spot.unitName}{twice.has(spot.unitName) ? ` in ${place}` : ""}: {spot.slotName}{others.length > 0 ? ` (${many(others.length + 1)})` : ""}
                              </Link>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  );
                })}
                {without.length > 0 ? <ul>{without.map(([place, bottles]) => <li key={place} className="flex min-h-11 items-center text-ink-soft wrap-anywhere">{many(bottles)} in {place} without a slot</li>)}</ul> : null}
              </li>
            );
          })}
        </ul>
        <MoreBottles pages={{ ...pages, rows, refused: typing ? null : refused }} count={found} list={list} />
      </div>
    </>
  );
}

/**
 * The names that more than one unit has, so the place has to say which one it is. A unit can have been added or renamed after the
 * `units` were read, or between two pages, so every name that stands somewhere counts.
 */
function sameNames(units: readonly StorageUnit[], rows: readonly Found[]): Set<string> {
  const named = new Map<string, Set<string>>();
  const add = (name: string, unitId: string) => named.set(name, (named.get(name) ?? new Set()).add(unitId));
  for (const { unitId, name } of units) add(name, unitId);
  for (const { spot } of rows) if (spot) add(spot.unitName, spot.unitId);
  return new Set([...named].filter(([, ids]) => ids.size > 1).map(([name]) => name));
}
/** The slots of each unit, from the first to the last. Bottles in one pile are one line. */
function inUnits(rows: readonly Found[]) {
  const slots = new Map<string, { spot: NonNullable<Found["spot"]>; place: string; bottles: string[] }>();
  for (const { spot, place, bottle } of rows) {
    if (!spot) continue;
    const key = `${spot.unitId}/${spot.row}/${spot.column}/${spot.place}`;
    slots.set(key, { spot, place: placeWords(place.path), bottles: [...(slots.get(key)?.bottles ?? []), bottle.bottleId] });
  }
  const lines = [...slots.values()].sort(({ spot: a }, { spot: b }) => a.unitName.localeCompare(b.unitName, "en") || a.unitId.localeCompare(b.unitId) || a.row - b.row || a.column - b.column || (a.place ?? 0) - (b.place ?? 0));
  const units = new Map<string, typeof lines>();
  for (const line of lines) units.set(line.spot.unitId, [...(units.get(line.spot.unitId) ?? []), line]);
  return [...units];
}
function loose(rows: readonly Found[]): [string, number][] {
  const places = new Map<string, number>();
  for (const { spot, place } of rows) if (!spot) places.set(placeWords(place.path), (places.get(placeWords(place.path)) ?? 0) + 1);
  return [...places];
}
