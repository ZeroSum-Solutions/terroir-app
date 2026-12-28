"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import { progressOf } from "@/domains/pilot/learn/port";
import { guarded } from "@/lib/pilot/guarded-link";

import type { WinePanelProps } from "../shell/wine-panels";
import { CARD } from "../setup/setup-api";
import { ByLine, goOnAt, LearnProblemCard, lessonHref, PROGRESS, ShowMore, useGoOn } from "./learn-parts";
import styles from "./learn.module.css";
import { useLearnRead } from "./use-learn-read";

const FIRST = 3;

/** Lessons about this wine, and about the chosen vintage. Nothing when there are none. */
export function WinePanel({ wineId, editionId }: WinePanelProps) {
  const list = useLearnRead({ view: "lessons", wineId, ...(editionId === null ? {} : { editionId }) }, { panel: true });
  const { body, confirmed, problem, ask } = list;
  const [open, setOpen] = useState(false);
  /** They pressed to have it read again, so they hear what came of it, also that there are none. `goOn` says so once it came. */
  const [pressed, setPressed] = useState(false);
  const rows = useGoOn<HTMLDivElement>(list.goOn);
  const id = useId();

  function showAll() {
    flushSync(() => setOpen(true));
    goOnAt(rows.current, FIRST);
  }
  // Any other refusal is for the page itself to say.
  const failed = problem?.code === "unknown" && problem.task === "all";
  const all = body?.rows ?? [];
  const waits = (pressed || list.goOn !== null) && problem === null;
  if (!failed && !waits && all.length === 0) return null;
  return (
    <section aria-labelledby={id} className={`${CARD} grid justify-items-start gap-sm`}>
      <h2 id={id} className="font-serif text-subheading font-bold">Lessons</h2>
      <div ref={rows} className="w-full empty:hidden">
        {all.length > 0 ? (
          <ul>
            {all.slice(0, open ? undefined : FIRST).map(({ lessonId, title, author, version, finished }) => {
              const mine = PROGRESS[progressOf(version, finished)];
              return (
                <li key={lessonId} className="border-t border-rule py-xs text-control first:border-t-0">
                  <Link href={lessonHref(lessonId)} onClick={guarded(lessonHref(lessonId))} className={styles.source}><span dir="auto">{title}</span></Link>
                  <p className="text-body-sm text-ink-soft"><ByLine author={author} />{mine ? <span className={confirmed ? undefined : "invisible"}>. {mine}</span> : null}</p>
                </li>
              );
            })}
          </ul>
        ) : !waits ? null : body === null ? <p role="status" className="text-control text-ink-soft">Loading lessons…</p>
          : <p tabIndex={-1} className="text-control outline-none">There are no lessons about this {editionId === null ? "wine" : "vintage"} yet.</p>}
      </div>
      {failed ? <LearnProblemCard problem={problem} onRetry={() => { setPressed(true); ask("all"); }} /> : null}
      {!open && all.length > FIRST ? <PressButton onClick={showAll}>Show more lessons</PressButton>
        : <ShowMore list={list} words="Show more lessons" />}
    </section>
  );
}
