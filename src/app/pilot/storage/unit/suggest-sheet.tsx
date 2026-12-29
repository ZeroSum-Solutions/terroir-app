"use client";

import { useEffect, useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { slotName, STORAGE_ARRANGE_MAX, type StorageRead } from "@/domains/pilot/storage/port";
import { slotCount } from "@/domains/pilot/storage/rules";
import { suggestPlacesInTurns, type Place, type suggestPlaces } from "@/domains/pilot/storage/suggest";
import { cn } from "@/lib/utils";
import { useSettledPress } from "../../safety/settled-press";
import { byWine, type Move } from "../slots";
import styles from "../storage.module.css";
import { count } from "../unit-words";
import { useBottlePages } from "../use-bottle-pages";
import type { Cellar } from "../use-storage";
import { Sheet } from "./sheet";

const WRONG = "grid justify-items-start gap-sm rounded-md bg-risk-wash p-sm text-control text-risk-ink";

/** "Row 1, column 3; 4 in Row 5, column 1". Only a pile takes more than one in the same slot. */
function slotWords(names: readonly string[]): string {
  return [...new Set(names)].map((name) => {
    const same = names.filter((one) => one === name).length;
    return same > 1 ? `${same} in ${name}` : name;
  }).join("; ");
}

/**
 * Where each bottle without a slot could go. Nothing is saved until the person says so, and then it is one `arrange` like any other,
 * with the same way back. When the slots or the bottles are read again and are otherwise, it is worked out again.
 */
export function SuggestSheet({ cellar, opened: { unit, bottles, loose: total }, place, busy, old, failed, trouble, arrange, onReload, onClose }: {
  cellar: Cellar; opened: StorageRead<"unit">; place: string; busy: boolean; old: boolean; failed: boolean; trouble: ReactNode;
  arrange: (moves: Move[], words: string) => void; onReload: () => void; onClose: () => void;
}) {
  const pages = useBottlePages({ view: "loose", tenantId: cellar.tenantId, id: unit.unitId }, cellar);
  const { rows, next, loading, more, refused, retry } = pages;
  const short = rows !== null && next !== null && rows.length < STORAGE_ARRANGE_MAX;
  useEffect(() => { if (short && !loading && !refused) more(); });
  const loose = rows === null || short || pages.old ? null : rows.slice(0, STORAGE_ARRANGE_MAX);

  /** What a suggestion is about. The same slots with the same bottles have the same one. */
  const about = loose && !old ? JSON.stringify([unit.rows, bottles, loose.map(({ bottle }) => bottle)]) : null;
  const [made, setMade] = useState<{ about: string; places: Place[]; again: boolean } | null>(null);
  const known = made !== null && made.about === about;
  useEffect(() => {
    if (about === null || known) return;
    const stop = new AbortController();
    const [theirs, there, free] = JSON.parse(about) as Parameters<typeof suggestPlaces>;
    void suggestPlacesInTurns(stop.signal, theirs, there, free).then((places) => {
      if (places) setMade((last) => ({ about, places, again: last !== null && (last.again || last.about !== about) }));
    });
    return () => stop.abort();
  }, [about, known]);
  const ready = known ? made : null;
  // Another suggestion can come under a finger that was about to confirm the one before.
  const settled = useSettledPress(ready?.about);

  const places = ready?.places ?? [];
  const going = new Map(places.map(({ bottleId, to }) => [bottleId, to]));
  const wines = byWine((loose ?? []).filter(({ bottle }) => going.has(bottle.bottleId)));
  const amount = count(places.length, "bottle", "bottles");
  // The bottles were read after the slots, so when all of them are here they are counted themselves.
  const left = (next === null ? rows?.length ?? 0 : Math.max(total, rows?.length ?? 0)) - places.length;
  const room = slotCount(unit.rows) - bottles.length > places.length;
  const confirm = () => arrange(places.map(({ bottleId, to }) => ({ bottleId, from: null, to })), `${amount} ${places.length === 1 ? "has" : "have"} a slot now.`);

  return (
    <Sheet title="Suggested places" busy={busy} check={cellar.check} onClose={onClose}>
      {trouble}
      {(failed || refused) && !trouble && !busy ? (
        <div className={WRONG}>
          <p role="alert">{failed ? "We couldn’t load the slots again. Check the connection." : refused!.words}</p>
          <PressButton size="sm" onClick={({ currentTarget }) => {
            currentTarget.closest("dialog")?.querySelector<HTMLElement>("h2")?.focus();
            if (failed) onReload();
            if (refused) retry();
          }}>Try again</PressButton>
        </div>
      ) : null}
      <p role="status" className="text-control text-ink-soft">
        {trouble ? "" : ready ? `${ready.again ? "Something was changed meanwhile, so this is a new suggestion. " : ""}${places.length === 0 ? `No bottle in ${place} can go in a free slot here.` : "Nothing is saved until you confirm."}`
          : failed || refused ? "" : "Looking for good places…"}
      </p>
      {places.length === 0 ? null : (
        <fieldset disabled={busy || old || trouble !== null} className="grid min-w-0 gap-lg" onClickCapture={settled}>
          <div><PressButton tone="primary" onClick={confirm}>Put {amount} there</PressButton></div>
          {left > 0 ? (
            <p className="text-control text-ink-soft">
              {count(left, "bottle stays", "bottles stay")} without a slot, because {room ? `one suggestion has up to ${STORAGE_ARRANGE_MAX} bottles` : "there is no more room"}.
            </p>
          ) : null}
          <ul className="grid gap-md text-control">
            {wines.map((wine) => (
              <li key={wine.packageId} className="wrap-anywhere">
                <p className="font-medium">{wine.words}</p>
                <p className="text-ink-soft">{slotWords(places.filter(({ bottleId }) => wine.rows.some(({ bottle }) => bottle.bottleId === bottleId)).map(({ to }) => slotName(unit.rows, to)))}</p>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
      <p role="status" className={cn("text-control text-ink-soft", busy && styles.sending)}>{busy ? "Saving…" : ""}</p>
    </Sheet>
  );
}
