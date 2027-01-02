"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { SECTION_ROW_SURFACE, SectionRow } from "@/components/terroir-ui/section-row";
import { progressOf } from "@/domains/pilot/learn/port";
import { guarded } from "@/lib/pilot/guarded-link";

import type { LearnProblem } from "./learn-api";
import { ByLine, goOnHere, LearnProblemCard, lessonHref, Own, ShowMore, useGoOn } from "./learn-parts";
import { dayOf } from "./learn-words";
import styles from "./learn.module.css";
import { useLearnCommand } from "./use-learn-command";
import { useLearnRead } from "./use-learn-read";

/** What this person finished, latest first. It is read when they open it, and nobody else ever sees it. `above`: what the page already says is wrong. */
export function FinishedLessons({ above }: { above: LearnProblem["code"] | null }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <section className={SECTION_ROW_SURFACE}>
      <SectionRow label="Lessons you finished" hint="Only you can see these." expanded={open} controls={id} onClick={() => setOpen(!open)} />
      <div id={id} className="px-md pb-md empty:hidden">{open ? <Finished above={above} /> : null}</div>
    </section>
  );
}

function Finished({ above }: { above: LearnProblem["code"] | null }) {
  const list = useLearnRead({ view: "finished" });
  const { body, accountId, confirmed, task, problem, ask, amend } = list;
  const { send, busy, problem: refused } = useLearnCommand(accountId);
  const rows = useGoOn<HTMLDivElement>(list.goOn);
  const line = useRef<HTMLParagraphElement>(null);
  const id = useId();
  const [asked, setAsked] = useState<{ lessonId: string; sure: boolean } | null>(null);
  /** The one they took off is gone. After an answer that was lost, a newer read says that too, if it goes down to the end of the list. */
  const gone = asked !== null && body !== null && (asked.sure || body.next === null) && body.rows.every(({ lessonId }) => lessonId !== asked.lessonId);
  useEffect(() => { if (gone) goOnHere(line.current, { far: true }); }, [gone]);

  async function forget(lessonId: string) {
    setAsked({ lessonId, sure: false });
    const sent = await send({ kind: "unfinish", lessonId });
    if (!sent?.ok) return;
    setAsked({ lessonId, sure: true });
    amend((old) => ({ ...old, rows: old.rows.filter((row) => row.lessonId !== lessonId) }));
  }

  return (
    <div className="grid gap-sm">
      {problem?.task === "all" && (body === null || problem.pressed || problem.code !== above) ? <LearnProblemCard plain problem={problem} onRetry={() => ask("all")} /> : null}
      {body === null && task !== null ? <p role="status" className="text-control text-ink-soft">Loading…</p> : null}
      <Own shown={confirmed} failed={problem !== null} className="grid gap-sm">
        <p ref={line} role="status" tabIndex={-1} className="text-control text-ink-soft outline-none empty:hidden">{gone ? "Taken off your list." : ""}</p>
        {body ? (
          <div ref={rows}>
            {body.rows.length === 0 ? <p tabIndex={-1} className="text-control outline-none">There is nothing on this list. Open a lesson and mark it as done at the end.</p> : (
              <ul>
                {body.rows.map((row) => (
                  <li key={row.lessonId} className="border-t border-rule py-sm text-control">
                    {row.lesson === null ? <p tabIndex={-1} className="outline-none">A lesson that was taken down</p> : (
                      <Link href={lessonHref(row.lessonId)} onClick={guarded(lessonHref(row.lessonId))} className={styles.source}><span dir="auto">{row.lesson.title}</span></Link>
                    )}
                    {row.lesson?.author.kind === "producer" ? <p className="text-body-sm text-ink-soft"><ByLine author={row.lesson.author} /></p> : null}
                    <p id={`${id}-${row.lessonId}`} className="text-ink-soft">Finished {dayOf(row.finished.at)}{row.lesson && progressOf(row.lesson.version, row.finished) === "changed" ? ". It changed since then" : ""}</p>
                    {row.lesson === null ? <PressButton className="mt-xs" busy={busy} aria-describedby={`${id}-${row.lessonId}`} onClick={() => void forget(row.lessonId)}>Take off the list</PressButton> : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
        {refused && !(gone && refused.code === "unknown") ? <LearnProblemCard problem={refused} /> : null}
        <ShowMore list={list} words="Show earlier ones" />
      </Own>
    </div>
  );
}
