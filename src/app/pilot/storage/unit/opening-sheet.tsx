"use client";

import type { ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { slotName, type Address, type StorageRead } from "@/domains/pilot/storage/port";
import { cn } from "@/lib/utils";
import type { Opening } from "../slot-grid";
import { addressOf, byWine, depthName, freeFrom, inOpening, isDeep, openingName, roomIn, shortWords, wineWords, type InSlot, type Move } from "../slots";
import styles from "../storage.module.css";
import { count } from "../unit-words";
import type { Cellar } from "../use-storage";
import { LooseBottles } from "./loose-bottles";
import { Sheet } from "./sheet";

/**
 * What is in one opening. Each bottle can be moved or taken out, and a bottle without a slot can go where there is room. While a bottle
 * is being moved, it asks which slot of a deep opening that one goes to. While what was read is `old` nothing can be done, and `failed`
 * says that it couldn't be read again.
 */
export function OpeningSheet({ cellar, opened: { unit, bottles }, at, moving, place, busy, old, failed, trouble, arrange, onMove, onPut, onReload, onClose }: {
  cellar: Cellar; opened: StorageRead<"unit">; at: Opening; moving: InSlot | null; place: string; busy: boolean; old: boolean; failed: boolean; trouble: ReactNode;
  arrange: (moves: Move[], words: string) => void; onMove: (bottle: InSlot) => void; onPut: (to: Address) => void; onReload: () => void; onClose: () => void;
}) {
  const row = unit.rows[at.row - 1];
  const { pile, holds } = row;
  const here = inOpening(bottles, at);
  const room = roomIn(unit.rows, bottles, at);
  // Nobody can tell the bottles of one wine in a pile apart, so they are one line there.
  const lines = pile ? byWine(here).map(({ words, rows }) => ({ words, bottle: rows[0], about: count(rows.length, "bottle", "bottles") }))
    : here.map((one) => ({ words: wineWords(one.bottle), bottle: one, about: holds > 1 ? depthName(unit.rows, one) : null }));
  const takeOut = ({ bottle }: (typeof lines)[number]) => arrange(
    [{ bottleId: bottle.bottle.bottleId, from: { unitId: unit.unitId, ...addressOf(bottle) }, to: null }], `${shortWords(bottle)} is out of its slot.`,
  );
  const inside = lines.length === 0 ? <p className="text-control text-ink-soft">{holds > 1 ? `Empty. It holds ${count(holds, "bottle", "bottles")}.` : "Empty."}</p> : (
    <ul className="grid gap-md">
      {lines.map((line) => {
        // The same wine can be in front and at the back.
        const name = `${line.words}${line.about && !pile ? `, ${line.about.toLowerCase()}` : ""}`;
        return (
          <li key={line.bottle.bottle.bottleId} className="grid gap-xs">
            <p className="text-control font-medium wrap-anywhere">{line.words}</p>
            {line.about ? <p className="text-control text-ink-soft">{line.about}</p> : null}
            <div className="flex flex-wrap gap-xs">
              <PressButton size="sm" aria-label={`${pile ? "Move one:" : "Move"} ${name}`} onClick={() => onMove(line.bottle)}>{pile ? "Move one" : "Move"}</PressButton>
              <PressButton size="sm" aria-label={`${pile ? "Take one out:" : "Take out"} ${name}`} onClick={() => takeOut(line)}>{pile ? "Take one out" : "Take out"}</PressButton>
            </div>
          </li>
        );
      })}
    </ul>
  );

  return (
    <Sheet title={openingName(at)} busy={busy} check={cellar.check} onClose={onClose}>
      {trouble}
      {failed && !trouble && !busy ? (
        <div className="grid justify-items-start gap-sm rounded-md bg-risk-wash p-sm text-control text-risk-ink">
          <p role="alert">We couldn’t load this slot again. Check the connection.</p>
          <PressButton size="sm" onClick={({ currentTarget }) => { currentTarget.closest("dialog")?.querySelector<HTMLElement>("h2")?.focus(); onReload(); }}>Try again</PressButton>
        </div>
      ) : null}
      <fieldset disabled={busy || old || trouble !== null} className="grid min-w-0 gap-lg">
        {moving ? (
          <>
            <p className="text-control wrap-anywhere">Moving {wineWords(moving.bottle)} from {slotName(unit.rows, moving)}. Where does it go?</p>
            <ul className="grid gap-md">
              {Array.from({ length: holds }, (_, index) => ({ ...at, place: index + 1 })).map((to) => {
                const other = here.find((one) => one.place === to.place);
                const [name, words] = [depthName(unit.rows, to), other ? "Change places" : "Put it here"];
                return (
                  <li key={to.place} className="flex flex-wrap items-center justify-between gap-sm">
                    <div className="min-w-0 flex-1 basis-48 text-control">
                      <p className="font-medium">{name}</p>
                      <p className="text-ink-soft wrap-anywhere">{other ? wineWords(other.bottle) : "Empty"}</p>
                    </div>
                    {other === moving ? <p className="text-control">It is here now.</p> : <PressButton size="sm" aria-label={`${words}: ${name}`} onClick={() => onPut(to)}>{words}</PressButton>}
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          <>
            {inside}
            {room.length > 0 ? (
              <LooseBottles
                cellar={cellar} unit={unit} place={place} free={freeFrom(unit.rows, bottles, at)} arrange={arrange}
                deep={isDeep(row) ? room.map((slot) => ({ slot, name: depthName(unit.rows, slot) })) : []}
              />
            ) : null}
          </>
        )}
      </fieldset>
      {/* The list above can be long, and what is being sent always shows. */}
      <div className={cn("flex flex-wrap items-center gap-md", busy && styles.sending)}>
        <PressButton disabled={busy} onClick={onClose}>Close</PressButton>
        <p role="status" className="text-control text-ink-soft">{busy ? "Saving…" : old && !failed && !trouble ? "Loading what is saved…" : ""}</p>
      </div>
    </Sheet>
  );
}
