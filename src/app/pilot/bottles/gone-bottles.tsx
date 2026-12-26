"use client";

import Link from "next/link";
import { useRef } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";

import { stateWords, vintageWords } from "./history-words";
import { Failed } from "./signed-in-only";
import { useBottlePages } from "./use-bottle-pages";
import { useGoOn } from "./use-go-on";

/** The bottles that left the reader's collection, each with the way to its history. No other page has them, so without this one that turns up again couldn't be put back. */
export function GoneBottles({ accountId, check }: { accountId: string; check: number }) {
  const { held, task, problem, read } = useBottlePages({ view: "gone" }, accountId, check);
  const heading = useRef<HTMLHeadingElement>(null), list = useRef<HTMLUListElement>(null), retry = useRef<HTMLButtonElement>(null);
  const goOn = useGoOn(list, retry, task !== null);
  return (
    <section aria-labelledby="gone" className="my-xl">
      <h2 ref={heading} id="gone" tabIndex={-1} className="font-serif text-subheading font-bold focus-ring">No longer in your collection</h2>
      <p className="mt-xs text-control text-ink-soft">Open one to see where it has been. A sealed bottle that you took out can be put back there.</p>
      {held === null && problem === null ? <p role="status" className="mt-md text-control text-ink-soft">Loading…</p> : null}
      {held?.rows.length === 0 ? <p className="mt-md text-control">There are none.</p> : null}
      <ul ref={list} className="mt-md empty:hidden">
        {held?.rows.map((bottle) => {
          const href = `/pilot/bottles?id=${bottle.bottleId}`;
          return (
            <li key={bottle.bottleId} tabIndex={-1} className="border-t border-rule focus-ring">
              <Link href={href} onClick={guarded(href)} className="block min-h-11 py-sm text-control wrap-anywhere focus-ring">
                <span className="font-medium underline">{bottle.wine.producerName}, {bottle.wine.wineName}, {vintageWords(bottle.wine)}</span>{" "}
                <span className="block text-ink-soft">{stateWords({ ...bottle, gone: false })}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      <div className="mt-md grid justify-items-start gap-md empty:hidden">
        {problem === null ? null : (
          <Failed
            retry={retry} words={problem.refused.words}
            onRetry={() => {
              // This button goes while the list is read.
              if (problem.task === "more") goOn(); else heading.current?.focus({ preventScroll: true });
              void read(problem.task);
            }}
          />
        )}
        {held !== null && held.last.next !== null && problem?.task !== "more"
          ? <PressButton busy={task === "more"} disabled={task !== null} onClick={() => { goOn(); void read("more"); }}>Show more bottles</PressButton> : null}
      </div>
    </section>
  );
}
