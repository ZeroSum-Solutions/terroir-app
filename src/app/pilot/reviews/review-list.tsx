"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { Review, ReviewView } from "@/domains/pilot/reviews/port";
import { vintageWords, wineWords } from "@/domains/pilot/wines/port";
import { readingTime } from "@/domains/setup/reading-time";

import { ReportButton } from "../safety/report-button";
import { AppLink, Counting, focusIsFree, Note, RISK_NOTICE, sightWords, Stars } from "./review-parts";
import type { ReviewPages } from "./use-review-pages";

/** Rows of one list, the way to earlier ones, and what to do when they can't be loaded. */
export function PagedRows<V extends ReviewView>({ list, rowKey, older, empty, children }: {
  list: ReviewPages<V>; rowKey: (row: ReviewPages<V>["rows"][number]) => string; /** The words of the button that reads further. */ older: string;
  empty: string; children: (row: ReviewPages<V>["rows"][number]) => ReactNode;
}) {
  const items = useRef<HTMLUListElement>(null), button = useRef<HTMLButtonElement>(null);
  const [count, setCount] = useState<number | null>(null);
  const { page, rows, more, task, problem, read, isOutdated } = list;
  // The button that was pressed may be gone, so the reader goes on at the first row it brought, unless they went on to something else.
  useEffect(() => {
    if (count === null || task !== null) return;
    // The reader's own review isn't in the list, so it can be that none came.
    if (focusIsFree(button.current)) ((items.current?.children[count] ?? items.current?.lastElementChild) as HTMLElement | undefined)?.focus({ preventScroll: true });
    queueMicrotask(() => setCount(null));
  }, [count, task]);
  const readOlder = () => { setCount(rows.length); void read("older"); };
  return (
    <>
      {rows.length > 0 ? (
        <ul ref={items} className="mt-sm">
          {rows.map((row) => <li key={rowKey(row)} tabIndex={-1} className="border-t border-rule py-sm text-control focus-ring">{children(row)}</li>)}
        </ul>
      ) : page && !more && !isOutdated ? <p className="mt-sm text-control text-ink-soft">{empty}</p> : null}
      {problem ? (
        <div className="mt-sm grid justify-items-start gap-sm">
          <p role="alert" className={RISK_NOTICE}>{problem.refused.words}</p>
          <PressButton
            onClick={(event) => {
              if (problem.task === "older") return readOlder();
              // This button goes while the list is read.
              event.currentTarget.closest("section")?.querySelector("h2")?.focus({ preventScroll: true });
              void read("all");
            }}
          >
            Try again
          </PressButton>
        </div>
      ) : more ? <PressButton ref={button} className="mt-sm" busy={task === "older"} disabled={task !== null} onClick={readOlder}>{older}</PressButton> : null}
    </>
  );
}

function Writer({ writer }: Pick<Review, "writer">) {
  if (writer.state === "former") return <p className="font-medium">Former member</p>;
  if (writer.state === "hidden") return <p className="font-medium">Name hidden</p>;
  return (
    <AppLink href={`/pilot/people?id=${writer.memberId}`} className="inline-flex min-h-11 max-w-full flex-wrap items-center gap-x-xs focus-ring">
      <bdi className="wrap-anywhere font-medium underline">{writer.displayName}</bdi><span className="text-ink-soft">@{writer.handle}</span>
    </AppLink>
  );
}

/**
 * One review in a list. `names` says what the page around it doesn't: who wrote it, on a wine's page, or which wine it is
 * about, on a person's page. `vintage` is for a list that holds more than one vintage.
 */
export function ReviewRow({ review, names, vintage = false, reader }: { review: Review; names: "writer" | "wine"; vintage?: boolean; /** The member who reads, or null. */ reader: string | null }) {
  const { wine, writer, halfStars, note, writtenAt, editedAt, byProducer, counted, audience, isMine, reviewId } = review;
  return (
    <article>
      {names === "writer" ? <Writer writer={writer} />
        : <AppLink href={`/pilot/wines?${new URLSearchParams({ id: wine.wineId, ...(wine.editionId === null ? {} : { vintage: wine.editionId }) })}`} className="inline-flex min-h-11 items-center wrap-anywhere font-medium underline focus-ring">{wineWords(wine)}</AppLink>}
      <p><Stars halfStars={halfStars} />{vintage && names === "writer" ? <span className="text-ink-soft"> · {wine.vintage === null ? "vintage not given" : vintageWords(wine.vintage)}</span> : null}</p>
      {note === null ? null : <Note>{note}</Note>}
      <p className="mt-xs text-ink-soft">{readingTime(writtenAt)}{editedAt === null ? "" : `. Changed ${readingTime(editedAt)}`}</p>
      {isMine && audience ? <p className="mt-xs text-ink-soft">Your review. {sightWords({ audience, byProducer, counted }, writer.state === "former")}</p> : null}
      <Counting byProducer={byProducer} counted={counted} />
      {isMine ? null : <div className="-ml-sm"><ReportButton item={{ kind: "wine_review", id: reviewId }} accountId={reader} /></div>}
    </article>
  );
}

/** A titled part of a wine's or a person's page. */
export function PanelSection({ title, status = "", children }: { title: string; status?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="rounded-card border border-rule bg-surface p-lg shadow-card">
      <h2 id={id} tabIndex={-1} className="scroll-mt-20 font-serif text-heading-sm focus-ring">{title}</h2>
      <p role="status" className="mt-xs text-control empty:hidden">{status}</p>
      {children}
    </section>
  );
}
