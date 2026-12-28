"use client";

import { useEffect, useRef } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { bottleIdSchema, type OwnBottle } from "@/domains/pilot/bottles/port";

import { HistoryLine } from "./history-line";
import { newestLines, placeWords, stateWords, vintageWords } from "./history-words";
import { Failed, SignedInOnly } from "./signed-in-only";
import { ToCollection } from "./to-collection";
import { useBottlePages } from "./use-bottle-pages";
import { useGoOn } from "./use-go-on";

/** One of the reader's own bottles and everything that is known of it, from the oldest line to the newest. */
export function BottleHistory({ bottleId }: { bottleId: string | null }) {
  if (bottleId === null || !bottleIdSchema.safeParse(bottleId).success) return <Elsewhere words="This address doesn’t name a bottle." />;
  return (
    <SignedInOnly title="Bottle history" back={`/pilot/bottles?id=${bottleId}`}>
      {(accountId, check) => <History key={`${accountId}:${bottleId}`} accountId={accountId} bottleId={bottleId} check={check} />}
    </SignedInOnly>
  );
}

const Elsewhere = ({ words }: { words: string }) => (
  <>
    <h1 className="font-serif">Bottle history</h1>
    <p className="mt-md mb-md text-control">{words}</p>
    <ToCollection words="Go to your collection" />
  </>
);

function History({ accountId, bottleId, check }: { accountId: string; bottleId: string; check: number }) {
  const { held, task, problem, read } = useBottlePages({ view: "bottle", id: bottleId }, accountId, check);
  const heading = useRef<HTMLHeadingElement>(null), list = useRef<HTMLOListElement>(null), retry = useRef<HTMLButtonElement>(null);
  const goOn = useGoOn(list, retry, task !== null);
  /** "Try again" goes while the list is read, so the reader waits at the end of it. */
  const beforeRetry = () => ((list.current?.lastElementChild as HTMLElement | null | undefined) ?? heading.current)?.focus({ preventScroll: true });
  // A return to the tab reads again by itself, and then nobody has pressed the button.
  useEffect(() => { if (retry.current !== null && retry.current === document.activeElement) beforeRetry(); }, [check]);
  // What had the focus can go with its line, when that was corrected on another device. The reader goes on at the line that took its place, or at the heading.
  const reading = useRef<{ at: Element; entryId: string | undefined } | null>(null);
  useEffect(() => {
    const was = reading.current;
    if (was === null || was.at.isConnected) return;
    reading.current = null;
    if ((document.activeElement ?? document.body) !== document.body) return;
    const now = held?.rows.find((entry) => entry.kind === "claim" && entry.earlier.some(({ entryId }) => entryId === was.entryId));
    const line = now && list.current?.querySelector<HTMLElement>(`[data-entry="${now.entryId}"]`);
    (line ?? heading.current)?.focus({ preventScroll: true });
  }, [held]);

  const refusal = problem?.refused.code;
  const failed = problem ? (
    <Failed
      retry={retry} words={problem.refused.words}
      onRetry={() => {
        if (problem.task === "more") goOn(); else beforeRetry();
        void read(problem.task);
      }}
    />
  ) : null;
  const bottle = held?.last.bottle;
  // One heading before and after the first answer, so the focus can stay on it.
  const head = (
    <header className={held ? undefined : "mb-md"}>
      <h1 ref={heading} tabIndex={-1} className="wrap-anywhere font-serif focus-ring">{bottle?.wine.wineName ?? "Bottle history"}</h1>
      {bottle ? <Facts bottle={bottle} /> : null}
    </header>
  );
  if (refusal === "BOTTLES_NOT_FOUND" || refusal === "not_ready" || refusal === "SETUP_ACTOR_DISABLED") {
    return <>{head}<p role="alert" className="mb-md text-control">{problem?.refused.words}</p><ToCollection words="Go to your collection" /></>;
  }
  if (held === null) return <>{head}{failed ?? <p role="status" className="text-control text-ink-soft">Loading…</p>}</>;
  return (
    <>
      {head}
      <section
        aria-labelledby="history" className="mt-xl"
        onFocus={({ target }) => { reading.current = { at: target, entryId: target.closest<HTMLElement>("[data-entry]")?.dataset.entry }; }}
      >
        <h2 id="history" className="font-serif text-subheading font-bold">Where it has been</h2>
        <p className="mt-xs text-control text-ink-soft">The oldest line comes first, after any line without a date.</p>
        <ol ref={list} className="my-md grid gap-sm">{newestLines(held.rows).map((entry) => <HistoryLine key={entry.entryId} entry={entry} />)}</ol>
        <div className="grid justify-items-start gap-md">
          {failed}
          {held.last.next !== null && problem?.task !== "more" && refusal !== "BOTTLES_REQUEST_INVALID"
            ? <PressButton busy={task === "more"} disabled={task !== null} onClick={() => { goOn(); void read("more"); }}>Show later lines</PressButton> : null}
          <ToCollection words="Back to your collection" />
        </div>
      </section>
    </>
  );
}

function Facts({ bottle }: { bottle: OwnBottle }) {
  const { wine, place, slot, gone } = bottle;
  return (
    <>
      <p className="mt-sm text-body-lg">{wine.producerName}, {vintageWords(wine)}</p>
      <p className="mt-md text-control font-semibold">{stateWords(bottle)}</p>
      {gone ? null : <p className="text-control">{slot ? `${placeWords(place)}: ${slot.unitName}, ${slot.slotName}` : placeWords(place)}</p>}
      <p className="text-control text-ink-soft">Only you can see this.</p>
    </>
  );
}
