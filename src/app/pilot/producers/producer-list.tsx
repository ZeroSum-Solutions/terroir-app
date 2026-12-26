"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { ProducerCard } from "@/domains/pilot/producers/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { RISK_NOTICE } from "../people/form-parts";
import { focusIsFree } from "../safety/free-focus";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { placeWords, producerHref, TeamBadge } from "./producer-words";
import type { useProducerList } from "./use-producer-list";
import { inDoubt } from "./use-answer-for";
import { WayOn } from "./way-on";

const ROW = "flex min-h-16 flex-wrap items-center justify-between gap-x-md gap-y-3xs px-md py-sm focus-ring rounded-card hover:bg-surface-raised";

/** One producer in a list. The whole row opens its page. */
export function ProducerRow({ card }: { card: ProducerCard }) {
  const href = producerHref(card.pageId);
  return (
    <Link href={href} onClick={guarded(href)} className={ROW}>
      <span className="min-w-0 flex-1 basis-48">
        <span className="block text-body-lg font-semibold wrap-anywhere">{card.name}</span>
        <span className="block text-control text-ink-soft wrap-anywhere">{placeWords(card)}</span>
      </span>
      {card.claimed ? <TeamBadge /> : null}
    </Link>
  );
}

type List = Pick<ReturnType<typeof useProducerList>, "old" | "more" | "task" | "problem" | "readMore" | "tryAgain">;

/** The rows of one list, and what is being done about the ones that are not there. */
export function ProducerList<Row>({ rows, list, rowKey, empty = null, count, children }: {
  rows: Row[] | null; list: List; rowKey: (row: Row) => string; /** What stands there when nothing fits. */ empty?: ReactNode;
  /** For a list that somebody searches: how many there are, in words, also for none. It is read out with each answer. */ count?: (rows: number, more: boolean) => string;
  children: (row: Row) => ReactNode;
}) {
  const { old, more, task, problem, readMore, tryAgain } = list;
  useRetryOnReconnect(problem?.code === "unknown", tryAgain);
  const box = useRef<HTMLDivElement>(null), control = useRef<HTMLButtonElement>(null), line = useRef<HTMLParagraphElement>(null);
  /** The answer to a press is here, and the rows that were there before it. */
  const [answered, setAnswered] = useState<{ before: number } | null>(null);
  async function press(read: () => Promise<void>) {
    // Only "Show more" leaves the rows that are there where they are.
    const before = (problem?.task ?? "more") === "more" ? rows?.length ?? 0 : 0;
    await read();
    setAnswered({ before });
  }
  // The button that was pressed may be gone. The reader goes on at the first row it brought, at the button that is there now, or at the line.
  useEffect(() => {
    if (answered === null || !focusIsFree(control.current, box.current)) return;
    // Without an answer the rows are still the old ones.
    const row = box.current?.querySelector('[role="alert"]') ? null : box.current?.querySelectorAll<HTMLElement>("[data-row]")[answered.before];
    (row ?? control.current ?? line.current)?.focus({ preventScroll: true });
  }, [answered]);
  const trouble = problem ? (
    <>
      <p role="alert" className={RISK_NOTICE}>{problem.words}</p>
      {problem.code === "unknown" || inDoubt(problem.code) ? <PressButton ref={control} onClick={() => press(tryAgain)}>Try again</PressButton> : <WayOn code={problem.code} />}
    </>
  ) : null;
  return (
    <div ref={box} className="grid justify-items-start gap-md">
      <p ref={line} role="status" tabIndex={-1} className="text-control text-ink-soft outline-none empty:hidden">{task === "first" && (rows === null || old) ? "Looking…" : rows && !old && count ? count(rows.length, more) : ""}</p>
      {problem?.task === "first" ? trouble : null}
      {rows && rows.length > 0 ? (
        <ul aria-busy={old || undefined} className={`w-full divide-y divide-rule rounded-card border border-rule bg-surface ${old ? "opacity-60" : ""}`}>
          {rows.map((row) => <li key={rowKey(row)} data-row tabIndex={-1} className="focus-ring">{children(row)}</li>)}
        </ul>
      ) : rows && !old ? empty : null}
      {problem ? (problem.task === "more" ? trouble : null) : more ? <PressButton ref={control} busy={task === "more"} disabled={task !== null} onClick={() => press(readMore)}>Show more</PressButton> : null}
    </div>
  );
}
