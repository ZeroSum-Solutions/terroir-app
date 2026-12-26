"use client";

import Link from "next/link";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentType } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { BottlesRead, OwnBottle } from "@/domains/pilot/bottles/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { CARD } from "../setup/setup-api";
import type { WinePanelProps } from "../shell/wine-panels";
import { placeWords, stateWords, vintageWords } from "./history-words";
import { Failed } from "./signed-in-only";
import { useBottlePages } from "./use-bottle-pages";
import { useGoOn } from "./use-go-on";

/** The reader's own bottles of this wine, each with the way to its history. Takes no room for a visitor or for somebody who has none. */
export const WinePanel: ComponentType<WinePanelProps> = ({ wineId, editionId, accountId }) =>
  (accountId === null ? null : <YourBottles key={editionId} wineId={wineId} editionId={editionId} accountId={accountId} />);

function YourBottles({ wineId, editionId, accountId }: WinePanelProps & { accountId: string }) {
  const [check, setCheck] = useState(0);
  const { held: found, task, problem, read } = useBottlePages({ view: "wine", wineId, ...(editionId !== null && { editionId }) }, accountId, check);
  const held = found !== null && found.rows.length > 0 ? found : null;
  /** These rows were read before it was last in doubt who is here. */
  const isHeld = held !== null && held.check !== check;
  const place = useRef<HTMLDivElement>(null), focused = useRef<HTMLElement | null>(null);
  // Someone else may have signed in, so each time that is in doubt the server is asked again, and names the account it answers for.
  // Only the rows are hidden, and at once. Their room is kept, so nothing on the wine page moves, and the reader can go on with it.
  useEffect(() => {
    const again = () => {
      const rows = place.current, room = rows?.parentElement, focus = document.activeElement;
      if (rows && room && !rows.hidden) {
        room.style.minHeight = `${room.offsetHeight}px`;
        focused.current = focus instanceof HTMLElement && rows.contains(focus) ? focus : null;
        rows.hidden = true; rows.inert = true;
      }
      setCheck((count) => count + 1);
    };
    window.addEventListener("terroir:session-changed", again);
    return () => window.removeEventListener("terroir:session-changed", again);
  }, []);
  useLayoutEffect(() => {
    if (isHeld) return;
    const row = focused.current;
    focused.current = null;
    if (row?.isConnected && document.activeElement === document.body) row.focus({ preventScroll: true });
  }, [isHeld]);
  const title = useId();
  const list = useRef<HTMLUListElement>(null);
  const heading = useRef<HTMLHeadingElement>(null), retry = useRef<HTMLButtonElement>(null);
  const goOn = useGoOn(list, retry, task !== null);
  /** The check for which the reader pressed "Try again", so they see that something is on its way. */
  const [retried, setRetried] = useState<number | null>(null);

  // Silence would say that they have none, so a failure is told. A refusal isn't about this wine: the page itself says it.
  const words = problem?.refused.code === "unknown" ? "We couldn’t load your bottles of this wine. Check the connection, then try again." : null;
  // A failure is said in a card of its own size, so the reader sees it.
  useLayoutEffect(() => { if (!isHeld || words !== null) place.current?.parentElement?.style.removeProperty("min-height"); }, [isHeld, words]);
  const isRetrying = held === null && task !== null && retried === check;
  if (held === null && words === null && !isRetrying) return null;
  const rows = held ? newest(held.rows) : [];
  return (
    <section aria-labelledby={title} className={CARD}>
      <h2 ref={heading} id={title} tabIndex={-1} className="font-serif text-heading-sm focus-ring">Your bottles</h2>
      <p className="mt-xs text-control text-ink-soft">Only you can see this.</p>
      <div className="mt-sm grid content-start gap-md">
        {isRetrying ? <p role="status" className="text-control text-ink-soft">Loading your bottles…</p> : null}
        {isHeld && words === null ? <p role="status" className="text-control text-ink-soft">Checking your account…</p> : null}
        {held === null ? null : (
          <div ref={place} hidden={isHeld} inert={isHeld}>
            <p className="text-control font-semibold">{countWords(held.last.counts)}</p>
            <ul ref={list} className="mt-xs">
              {rows.map((bottle) => <li key={bottle.bottleId} tabIndex={-1} className="border-t border-rule focus-ring"><Row bottle={bottle} hasVintage={editionId === null} /></li>)}
            </ul>
            {held.last.next !== null && words === null
              ? <PressButton className="mt-sm" busy={task === "more"} disabled={task !== null} onClick={() => { goOn(); void read("more"); }}>Show more bottles</PressButton> : null}
          </div>
        )}
        {words !== null && problem !== null ? (
          <Failed
            retry={retry} words={words}
            onRetry={() => {
              // This button goes while the list is read.
              setRetried(check);
              if (problem.task === "more") goOn(); else heading.current?.focus({ preventScroll: true });
              void read(problem.task);
            }}
          />
        ) : null}
      </div>
    </section>
  );
}

/** One row for each bottle. One that changed while the pages were read can come twice, and the later answer is the newer one. */
function newest(rows: readonly OwnBottle[]): OwnBottle[] {
  const found = new Map<string, OwnBottle>();
  for (const bottle of rows) found.set(bottle.bottleId, bottle);
  return [...found.values()];
}

const countWords = ({ sealed, open, closed }: BottlesRead<"wine">["counts"]) =>
  [[sealed, "sealed"], [open, "open"], [closed, "finished"]].filter(([count]) => count !== 0).map(([count, state]) => `${count} ${state}`).join(", ");

function Row({ bottle, hasVintage }: { bottle: OwnBottle; /** The page shows all vintages, so each row says its own. */ hasVintage: boolean }) {
  const { bottleId, wine, place, slot } = bottle;
  const href = `/pilot/bottles?id=${bottleId}`;
  return (
    <Link href={href} onClick={guarded(href)} className="block min-h-11 py-sm text-control wrap-anywhere focus-ring">
      <span className="font-medium underline">{hasVintage ? `${vintageWords(wine)}. ` : ""}{stateWords(bottle)}</span>{" "}
      <span className="block text-ink-soft">{placeWords(place)}{slot ? `: ${slot.unitName}, ${slot.slotName}` : ""}</span>
    </Link>
  );
}
