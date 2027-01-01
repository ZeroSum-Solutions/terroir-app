"use client";

import Link from "next/link";
import { useRef } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { OwnBottle } from "@/domains/pilot/bottles/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { choiceTails } from "../collection/choice-names";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { stateWords, vintageWords } from "./history-words";
import { Failed, SignedInOnly } from "./signed-in-only";
import { ToCollection } from "./to-collection";
import { useBottlePages } from "./use-bottle-pages";
import { useGoOn } from "./use-go-on";

const TITLE = "Bottles that left";
const FAILED = "We couldn’t load these bottles. Check the connection, then try again.", OVER = "We couldn’t load more of these bottles. Try again to load them from the start.";

/** The reader's own bottles that are no longer in their collection. No other page has them, so without this one a bottle that turns up again couldn't be put back. */
export function GoneBottles() {
  return <SignedInOnly title={TITLE} back="/pilot/bottles">{(accountId, check) => <Gone key={accountId} accountId={accountId} check={check} />}</SignedInOnly>;
}

function Gone({ accountId, check }: { accountId: string; check: number }) {
  const { held, task, problem, read } = useBottlePages({ view: "gone" }, accountId, check);
  const heading = useRef<HTMLHeadingElement>(null), list = useRef<HTMLUListElement>(null), retry = useRef<HTMLButtonElement>(null);
  const goOn = useGoOn(list, retry, task !== null);
  const isLost = problem?.refused.code === "BOTTLES_REQUEST_INVALID";
  /** Another try can help. After any other refusal it can't, and that says why. */
  const failed = isLost || problem?.refused.code === "unknown" ? problem : null;
  function again(isOnButton: boolean) {
    if (failed === null) return;
    // The button goes while the list is read.
    if (isOnButton && failed.task === "more") goOn(); else if (isOnButton) heading.current?.focus({ preventScroll: true });
    void read(failed.task);
  }
  useRetryOnReconnect(failed !== null, () => again(document.activeElement === retry.current));

  // One that was put back and taken out again while the pages were read can come twice.
  const rows = held ? [...new Map(held.rows.map((bottle) => [bottle.bottleId, bottle])).values()] : [];
  const tailOf = choiceTails(rows.map((bottle) => ({ id: bottle.bottleId, name: Object.values(rowWords(bottle)).join("\n") })));
  return (
    <>
      <h1 ref={heading} tabIndex={-1} className="font-serif focus-ring">{TITLE}</h1>
      <p className="mt-sm text-control">These are no longer in your collection. Open one to see where it has been. A sealed bottle that you took out can be put back there.</p>
      <p className="mt-xs text-control text-ink-soft">Only you can see this.</p>
      <div className="my-md grid justify-items-start gap-md">
        {held === null && task !== null ? <p role="status" className="text-control text-ink-soft">Loading…</p> : null}
        {held !== null && rows.length === 0 ? <p className="text-control">None of your bottles has left.</p> : null}
        {rows.length > 0 ? (
          <ul ref={list} className="w-full">
            {rows.map((bottle) => (
              <li key={bottle.bottleId} tabIndex={-1} className="border-t border-rule focus-ring"><Row bottleId={bottle.bottleId} {...rowWords(bottle)} tail={tailOf(bottle.bottleId)} /></li>
            ))}
          </ul>
        ) : null}
        {held !== null && held.last.next !== null && failed === null ? (
          // While all of it is read again, on a return to the tab, a disabled button would lose the focus.
          <PressButton
            busy={task === "more"} aria-disabled={task === "all" || undefined} className="aria-disabled:cursor-not-allowed aria-disabled:text-ink-disabled"
            onClick={() => { if (task === null) { goOn(); void read("more"); } }}
          >Show more bottles</PressButton>
        ) : null}
        {failed !== null ? <Failed retry={retry} words={isLost && rows.length > 0 ? OVER : FAILED} onRetry={() => again(true)} />
          : problem !== null ? <p role="alert" className="text-control">{problem.refused.words}</p> : null}
        <ToCollection words="Go to your collection" from={null} />
      </div>
    </>
  );
}

/** The page says already that they left. */
const rowWords = ({ wine, ...bottle }: OwnBottle) => ({ what: `${wine.producerName}, ${wine.wineName}, ${vintageWords(wine)}`, now: stateWords({ ...bottle, gone: false }) });

function Row({ bottleId, what, now, tail }: ReturnType<typeof rowWords> & { bottleId: string; /** The end of its id, when another row has the same words. */ tail: string }) {
  const href = `/pilot/bottles?id=${bottleId}`;
  return (
    <Link href={href} prefetch={false} onClick={guarded(href)} className="block min-h-11 py-sm text-control wrap-anywhere focus-ring">
      <span className="font-medium underline">{what}</span>{" "}
      <span className="block text-ink-soft">{now}{tail ? `. Bottle ID ${tail}` : ""}</span>
    </Link>
  );
}
