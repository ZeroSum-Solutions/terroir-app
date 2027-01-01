"use client";

import { useEffect, useRef, useState, type Ref } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { POST_WINES_MAX } from "@/domains/pilot/feed/port";
import { focusIsFree, useFocusTrail } from "../people/use-focus-trail";
import type { ChosenWine } from "../inbox/wine-choice";

/** What became of the last choice: the wine is in the post now, or it was there already. */
export type Chosen = { wine: ChosenWine; isNew: boolean };
export const isSameWine = (one: ChosenWine, other: ChosenWine) => one.wineId === other.wineId && one.editionId === other.editionId;

/** The wines of a post that is being written, in the order its readers will see. */
export function ChosenWines({ wines, disabled, chosen: last, opener, onAdd, onChange }: {
  wines: readonly ChosenWine[]; disabled: boolean;
  chosen: Chosen | null;
  /** For the sheet that finds a wine, which gives the focus back to the button. */ opener: Ref<HTMLButtonElement>;
  onAdd: () => void; onChange: (wines: ChosenWine[]) => void;
}) {
  const isFull = wines.length === POST_WINES_MAX, wasFull = useRef(isFull), full = useRef<HTMLParagraphElement>(null);
  // The sheet gives the focus back to the button, which goes with the last wine.
  useEffect(() => {
    if (isFull && !wasFull.current && focusIsFree()) full.current?.focus();
    wasFull.current = isFull;
  }, [isFull]);
  // Somebody can have cleared the whole form since.
  const chosen = last && wines.some((one) => isSameWine(one, last.wine)) ? last : null;
  const trail = useFocusTrail(), again = chosen?.isNew === false ? chosen.wine : null;
  /** What the last press did, for somebody who can't see the list change. */
  const [done, setDone] = useState("");
  function moveUp(at: number) {
    const next = [...wines];
    [next[at - 1], next[at]] = [next[at], next[at - 1]];
    setDone(`${wines[at].words} is number ${at} of ${wines.length} now.`);
    onChange(next);
  }
  function takeOut(at: number) {
    setDone(`${wines[at].words} is taken out.`);
    onChange(wines.filter((_, index) => index !== at));
  }
  return (
    <section aria-label="Wines in your post" tabIndex={-1} {...trail} className="grid gap-sm text-control outline-none">
      {wines.length > 0 ? (
        <ol tabIndex={-1} className="grid outline-none">
          {wines.map((wine, at) => (
            <li key={`${wine.wineId} ${wine.editionId}`} tabIndex={-1} className="flex flex-wrap items-center justify-between gap-x-md gap-y-xs border-b border-rule py-sm outline-none">
              <span dir="auto" className="min-w-0 flex-[1_1_12rem] wrap-anywhere">{wine.words}</span>
              <span className="flex flex-wrap gap-xs">
                {at > 0 ? <PressButton type="button" size="sm" disabled={disabled} aria-label={`Move ${wine.words} up`} onClick={() => moveUp(at)}>Move up</PressButton> : null}
                <PressButton type="button" size="sm" disabled={disabled} aria-label={`Take out ${wine.words}`} onClick={() => takeOut(at)}>Take out</PressButton>
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      <p role="status" className={again ? "text-ink-soft" : "sr-only"}>{again ? `${again.words} is in your post already.` : chosen ? `${chosen.wine.words} is in your post now.` : done}</p>
      {isFull ? <p ref={full} tabIndex={-1} className="text-ink-soft focus-ring">A post can name {POST_WINES_MAX} wines. Take one out to add another.</p>
        : <PressButton ref={opener} type="button" disabled={disabled} className="justify-self-start" aria-haspopup="dialog" onClick={() => { setDone(""); onAdd(); }}>{wines.length === 0 ? "Add a wine" : "Add another wine"}</PressButton>}
    </section>
  );
}
