"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { bottleIdSchema, ENTRY_SOURCES, type HistoryEntry, type OwnBottle } from "@/domains/pilot/bottles/port";
import { guarded } from "@/lib/pilot/guarded-link";

import styles from "./bottles.module.css";
import { earlierWords, entryWords, placeWords, SOURCE_WORDS, stateWords, vintageWords } from "./history-words";
import { Failed, SignedInOnly } from "./signed-in-only";
import { useBottlePages } from "./use-bottle-pages";

const COLLECTION = "/pilot/collection";
const ToCollection = ({ words }: { words: string }) => <Link href={COLLECTION} onClick={guarded(COLLECTION)} className={SECONDARY_LINK}>{words}</Link>;

/** One of the reader's own bottles and everything that is known of it, from the oldest line to the newest. */
export function BottleHistory({ bottleId }: { bottleId: string | null }) {
  if (bottleId === null || !bottleIdSchema.safeParse(bottleId).success) return <Elsewhere words="Choose a bottle from your collection to see where it has been." />;
  return (
    <SignedInOnly back={`/pilot/bottles?id=${bottleId}`}>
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
  const list = useRef<HTMLOListElement>(null);
  const [from, setFrom] = useState<number | null>(null);
  // The button that brought more lines may be gone, so the reader goes on at the first line that it brought.
  useEffect(() => {
    if (from === null || task !== null) return;
    (list.current?.children[from] as HTMLElement | undefined)?.focus({ preventScroll: true });
    queueMicrotask(() => setFrom(null));
  }, [from, task]);

  const refusal = problem?.refused.code;
  if (refusal === "BOTTLES_NOT_FOUND" || refusal === "not_ready" || refusal === "SETUP_ACTOR_DISABLED") return <Elsewhere words={problem?.refused.words ?? ""} />;
  const failed = problem ? <Failed words={problem.refused.words} onRetry={() => void read(problem.task)} /> : null;
  if (held === null) return <><h1 className="mb-md font-serif">Bottle history</h1>{failed ?? <p role="status" className="text-control text-ink-soft">Loading…</p>}</>;
  const { rows, last } = held;
  return (
    <>
      <Head bottle={last.bottle} />
      <section aria-labelledby="history" className="mt-xl">
        <h2 id="history" className="font-serif text-subheading font-bold">Where it has been</h2>
        <p className="mt-xs text-control text-ink-soft">The oldest line comes first. What you said about its past has a dashed edge.</p>
        <ol ref={list} className="mt-md grid gap-sm">
          {rows.map((entry) => <Line key={entry.entryId} entry={entry} />)}
        </ol>
        <div className="mt-md grid justify-items-start gap-md">
          {failed}
          {last.next !== null && problem?.task !== "more"
            ? <PressButton busy={task === "more"} disabled={task !== null} onClick={() => { setFrom(rows.length); void read("more"); }}>Show later lines</PressButton> : null}
          <ToCollection words="Back to your collection" />
        </div>
      </section>
    </>
  );
}

function Head({ bottle }: { bottle: OwnBottle }) {
  const { wine, place, slot, gone } = bottle;
  return (
    <header>
      <h1 className="wrap-anywhere font-serif">{wine.wineName}</h1>
      <p className="mt-sm text-body-lg">{wine.producerName}, {vintageWords(wine)}</p>
      <p className="mt-md text-control font-semibold">{stateWords(bottle)}</p>
      {gone ? null : <p className="text-control">{slot ? `${placeWords(place)}: ${slot.unitName}, ${slot.slotName}` : placeWords(place)}</p>}
      <p className="text-control text-ink-soft">Only you can see this.</p>
    </header>
  );
}

function Line({ entry }: { entry: HistoryEntry }) {
  const { title, date, details } = entryWords(entry);
  const said = entry.kind === "claim";
  const over = (said && entry.takenBackAt !== null) || ((entry.kind === "pour" || entry.kind === "waste") && entry.undone);
  return (
    <li tabIndex={-1} data-over={over || undefined} className={`${styles.line} ${said ? styles.said : ""} focus-ring`}>
      <p className="text-ledger text-ink-soft">{said ? date : <time dateTime={entry.at}>{date}</time>}</p>
      <h3 className={`${styles.title} text-body-lg font-semibold`}>{title}</h3>
      {details.map((words, index) => <p key={index} className="whitespace-pre-line text-control">{words}</p>)}
      {said && entry.earlier.length > 0 ? (
        <details>
          <summary className="text-control focus-ring">What you said before</summary>
          <ul className="grid gap-xs">{entry.earlier.map((before) => <li key={before.entryId} className="whitespace-pre-line text-control text-ink-soft">{earlierWords(before)}</li>)}</ul>
        </details>
      ) : null}
      <p className="mt-xs text-ledger text-ink-soft">{SOURCE_WORDS[ENTRY_SOURCES[entry.kind]]}</p>
    </li>
  );
}
