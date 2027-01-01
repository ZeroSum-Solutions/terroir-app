"use client";

import Link from "next/link";
import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { BottlesRead, OwnBottle } from "@/domains/pilot/bottles/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { choiceTails } from "../collection/choice-names";
import { useFocusTrail } from "../people/use-focus-trail";
import { CARD, useSessionRevision } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import type { WinePanelProps } from "../shell/wine-panels";
import { useLinkChanges } from "../wines/use-link-changes";
import { placeWords, stateWords, vintageWords } from "./history-words";
import { Failed } from "./signed-in-only";
import { useBottlePages } from "./use-bottle-pages";
import { useGoOn } from "./use-go-on";

/** How many are there at first, so the rest of the wine page isn't far below. */
const FIRST = 3;
const FAILED = "We couldn’t load your bottles of this wine. Check the connection, then try again.", OVER = "We couldn’t load more of your bottles. Try again to load them from the start.";

/** The reader's own bottles of this wine, each with the way to its history. Takes no room for a visitor or for somebody who has none. */
export function WinePanel({ wineId, editionId, accountId }: WinePanelProps) {
  return accountId === null ? null : <YourBottles key={editionId} wineId={wineId} editionId={editionId} accountId={accountId} />;
}

/** The wine page hides this while it isn't known who is here, and takes it away when that is somebody else. */
function YourBottles({ wineId, editionId, accountId }: WinePanelProps & { accountId: string }) {
  // Both only grow: a return to the tab, and a wine that was linked or unlinked on this page.
  const check = useSessionRevision().checks + useLinkChanges();
  const { held, task, problem, read } = useBottlePages({ view: "wine", wineId, ...(editionId !== null && { editionId }) }, accountId, check);
  const [isOpen, setOpen] = useState(false);
  /** They were told of a failure, so they hear what came of it, also that there are none. */
  const [isTold, setTold] = useState(false);
  const title = useId();
  const heading = useRef<HTMLHeadingElement>(null), list = useRef<HTMLUListElement>(null), retry = useRef<HTMLButtonElement>(null);
  const goOn = useGoOn(list, retry, task !== null);

  // Silence would say that they have none, so a failure is told. A refusal isn't about this wine: the page itself says it.
  const isLost = problem?.refused.code === "BOTTLES_REQUEST_INVALID", failed = isLost || problem?.refused.code === "unknown" ? problem : null;
  if (failed !== null && !isTold) setTold(true);
  useRetryOnReconnect(failed !== null, () => {
    if (failed === null) return;
    // Whoever is on the button goes on at the first new row, as after a press.
    if (failed.task === "more" && document.activeElement === retry.current) goOn();
    void read(failed.task);
  });
  // After the effects that move the focus themselves. "Try again" goes also when a return to the tab reads again.
  const trail = useFocusTrail();
  const rows = held ? newest(held.rows) : [], isReading = task !== null;
  const isWaiting = isTold && rows.length === 0 && isReading, isNone = isTold && rows.length === 0 && held !== null && !isReading && failed === null;
  if (rows.length === 0 && failed === null && !isWaiting && !isNone) return null;
  const isMore = isOpen || rows.length <= FIRST;
  const wordsOf = (bottle: OwnBottle) => rowWords(bottle, editionId === null);
  // Two bottles can be told apart by nothing else than the end of their ids, which the collection shows too.
  const tailOf = choiceTails(rows.map((bottle) => ({ id: bottle.bottleId, name: Object.values(wordsOf(bottle)).join("\n") })));
  function showAll() {
    flushSync(() => setOpen(true));
    (list.current?.children[FIRST] as HTMLElement | undefined)?.focus({ preventScroll: true });
  }
  return (
    <section aria-labelledby={title} tabIndex={-1} className={`${CARD} focus-ring`} {...trail}>
      <h2 ref={heading} id={title} tabIndex={-1} className="font-serif text-heading-sm font-bold focus-ring">Your bottles</h2>
      <p className="mt-xs text-control text-ink-soft">Only you can see this.</p>
      <div className="mt-sm grid justify-items-start gap-sm">
        {isWaiting ? <p role="status" className="text-control text-ink-soft">Loading your bottles…</p> : null}
        {isNone ? <p role="status" className="text-control">None of your bottles is linked to this {editionId === null ? "wine" : "vintage"}.</p> : null}
        {held !== null && rows.length > 0 ? (
          <>
            <p className="text-control font-semibold">{countWords(held.last.counts)}</p>
            <ul ref={list} className="w-full">
              {rows.slice(0, isMore ? undefined : FIRST).map((bottle) => (
                <li key={bottle.bottleId} tabIndex={-1} className="border-t border-rule focus-ring"><Row bottleId={bottle.bottleId} {...wordsOf(bottle)} tail={tailOf(bottle.bottleId)} /></li>
              ))}
            </ul>
            {!isMore ? <PressButton onClick={showAll}>Show more bottles</PressButton>
              : held.last.next !== null && failed === null ? (
                // While all of it is read again, on a return to the tab, a disabled button would lose the focus.
                <PressButton
                  busy={task === "more"} aria-disabled={task === "all" || undefined} className="aria-disabled:cursor-not-allowed aria-disabled:text-ink-disabled"
                  onClick={() => { if (!isReading) { goOn(); void read("more"); } }}
                >Show more bottles</PressButton>
              ) : null}
          </>
        ) : null}
        {failed === null ? null : (
          <Failed
            retry={retry} words={isLost && rows.length > 0 ? OVER : FAILED}
            onRetry={() => {
              // This button goes while the list is read.
              if (failed.task === "more") goOn(); else heading.current?.focus({ preventScroll: true });
              void read(failed.task);
            }}
          />
        )}
      </div>
    </section>
  );
}

/** One row for each bottle. One that changed while the pages were read can come twice, and the later answer is the newer one. */
const newest = (rows: readonly OwnBottle[]) => [...new Map(rows.map((bottle) => [bottle.bottleId, bottle])).values()];

const countWords = ({ sealed, open, closed }: BottlesRead<"wine">["counts"]) =>
  ([[open, "open"], [sealed, "sealed"], [closed, "finished"]] as const).filter(([count]) => count !== 0).map(([count, state]) => `${count} ${state}`).join(", ");

/** `hasVintage`: the page shows all vintages, so each row says its own. */
const rowWords = ({ wine, place, slot, ...bottle }: OwnBottle, hasVintage: boolean) => ({
  what: `${hasVintage ? `${vintageWords(wine)}. ` : ""}${stateWords(bottle)}`, where: `${placeWords(place)}${slot ? `: ${slot.unitName}, ${slot.slotName}` : ""}`,
});

function Row({ bottleId, what, where, tail }: ReturnType<typeof rowWords> & { bottleId: string; /** The end of its id, when another row has the same words. */ tail: string }) {
  const href = `/pilot/bottles?id=${bottleId}`;
  return (
    <Link href={href} prefetch={false} onClick={guarded(href)} className="block min-h-11 py-sm text-control wrap-anywhere focus-ring">
      <span className="font-medium underline">{what}</span>{" "}
      <span className="block text-ink-soft">{where}{tail ? `. Bottle ID ${tail}` : ""}</span>
    </Link>
  );
}
