"use client";

import Link from "next/link";
import { useRef } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { OwnBottle } from "@/domains/pilot/bottles/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { choiceTails } from "../collection/choice-names";
import { useFocusTrail } from "../people/use-focus-trail";
import { useRetryOnReconnect } from "../shell/connection-notice";
import type { Refused } from "./bottles-api";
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

/** Refusals that another try can't change. After any other it can: it also asks again who is here. */
const FINAL: ReadonlySet<string> = new Set<Refused["code"]>(["not_ready", "SETUP_ACTOR_DISABLED"]);

function Gone({ accountId, check }: { accountId: string; check: number }) {
  const { held, task, problem, read } = useBottlePages({ view: "gone" }, accountId, check);
  const heading = useRef<HTMLHeadingElement>(null), list = useRef<HTMLUListElement>(null), retry = useRef<HTMLButtonElement>(null);
  const goOn = useGoOn(list, retry, task !== null);
  const isFinal = problem !== null && FINAL.has(problem.refused.code), failed = isFinal ? null : problem;
  function again(isOnButton: boolean) {
    if (failed === null) return;
    // The button goes while the list is read.
    if (isOnButton && failed.task === "more") goOn(); else if (isOnButton) heading.current?.focus({ preventScroll: true });
    void read(failed.task);
  }
  useRetryOnReconnect(failed !== null, () => again(document.activeElement === retry.current));
  // After the effects that move the focus themselves. A return to the tab reads again, and then "Try again" goes, or a row that was put back elsewhere.
  const trail = useFocusTrail();

  const rows = held?.rows ?? [], isMore = held !== null && held.last.next !== null;
  const tailOf = choiceTails(rows.map((bottle) => ({ id: bottle.bottleId, name: Object.values(rowWords(bottle)).join("\n") })));
  return (
    <section aria-labelledby="gone" tabIndex={-1} className="focus-ring" {...trail}>
      <h1 ref={heading} id="gone" tabIndex={-1} className="font-serif focus-ring">{TITLE}</h1>
      <div className="my-md grid justify-items-start gap-md">
        {rows.length === 0 && task !== null ? <p role="status" className="text-control text-ink-soft">Loading…</p> : null}
        {/* Said only when it is known, and aloud, because whoever tried again waits for it. */}
        {held !== null && rows.length === 0 && !isMore && task === null && problem === null ? <p role="status" className="text-control">None of your bottles has left.</p> : null}
        {rows.length > 0 ? (
          <>
            <p className="text-control">These are no longer in your collection. Open one to see where it has been. A sealed bottle that you took out can be put back there.</p>
            <p className="text-control text-ink-soft">Only you can see this.</p>
            <ul ref={list} className="w-full">
              {rows.map((bottle) => (
                <li key={bottle.bottleId} tabIndex={-1} className="border-t border-rule focus-ring"><Row bottleId={bottle.bottleId} {...rowWords(bottle)} tail={tailOf(bottle.bottleId)} /></li>
              ))}
            </ul>
          </>
        ) : null}
        {isMore && problem === null ? (
          // While all of it is read again, on a return to the tab, a disabled button would lose the focus.
          <PressButton
            busy={task === "more"} aria-disabled={task === "all" || undefined} className="aria-disabled:cursor-not-allowed aria-disabled:text-ink-disabled"
            onClick={() => { if (task === null) { goOn(); void read("more"); } }}
          >Show more bottles</PressButton>
        ) : null}
        {failed !== null ? <Failed retry={retry} words={failedWords(failed.refused, rows.length > 0)} onRetry={() => again(true)} /> : null}
        {isFinal ? <p role="alert" className="text-control">{problem.refused.words}</p> : null}
        <ToCollection words="Go to your collection" from={null} />
      </div>
    </section>
  );
}

function failedWords({ code, words }: Refused, hasRows: boolean): string {
  if (code === "BOTTLES_REQUEST_INVALID" && hasRows) return OVER;
  return code === "BOTTLES_REQUEST_INVALID" || code === "unknown" ? FAILED : words;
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
