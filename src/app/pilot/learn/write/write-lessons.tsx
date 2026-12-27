"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import { SECTION_ROW_SURFACE, SectionRow } from "@/components/terroir-ui/section-row";
import type { LearnRead } from "@/domains/pilot/learn/port";
import { guarded } from "@/lib/pilot/guarded-link";

import type { LearnProblem } from "../learn-api";
import { ByLine, goOnHere, LearnProblemCard, lessonHref, Own, ShowMore, useGoOn } from "../learn-parts";
import { dayOf } from "../learn-words";
import styles from "../learn.module.css";
import { useLearnRead } from "../use-learn-read";
import { HELD, heldLines, RemoveLesson, type RemovalStep } from "./write-parts";

type Row = LearnRead<"authoring">["rows"][number];

/** The lessons this person can take away. Everybody else sees nothing. `above`: what the page already says is wrong. */
export function WriteLessons({ above }: { above: LearnProblem["code"] | null }) {
  const list = useLearnRead({ view: "authoring" }, { panel: true });
  const { body, accountId, confirmed, problem, ask, amend } = list;
  const [open, setOpen] = useState(false);
  const line = useRef<HTMLParagraphElement>(null);
  const [news, setNews] = useState("");
  /** The lesson whose removal got no clear answer. It can also leave the list because this person may not change it any more. */
  const [doubted, setDoubted] = useState<string | null>(null);
  const said = doubted !== null && body?.next === null && body.rows.every(({ lessonId }) => lessonId !== doubted) ? "That lesson isn’t in your list any more." : news;
  useEffect(() => { if (said) goOnHere(line.current, { far: true }); }, [said]);
  const rows = useGoOn<HTMLUListElement>(list.goOn);
  const id = useId();
  // They go on at what came, which nobody can do in a closed section.
  const [led, setLed] = useState(list.goOn);
  if (led !== list.goOn) { setLed(list.goOn); setOpen(true); }
  if (body === null || accountId === null) return null;
  const { rows: lessons } = body;
  // After the last lesson is gone, the words that say so still need a place.
  if (lessons.length === 0 && said === "") return null;

  function removal(about: string, step: RemovalStep) {
    // Asked once more, it still isn't known what came of the first time.
    setDoubted((old) => (step === "unsure" || (step === "asked" && old === about) ? about : null));
    setNews(step === "removed" ? "The lesson is removed." : "");
    if (step === "removed") amend((old) => ({ ...old, rows: old.rows.filter(({ lessonId }) => lessonId !== about) }));
  }

  return (
    <>
      {problem?.task === "all" && problem.code !== above ? <LearnProblemCard problem={problem} onRetry={() => ask("all")} /> : null}
      <Own shown={confirmed} failed={problem !== null} held={heldLines(doubted && HELD.removed)} className={SECTION_ROW_SURFACE}>
        <SectionRow label="Your lessons" hint="Lessons you can remove." expanded={open} controls={id} onClick={() => setOpen(!open)} />
        <div id={id} hidden={!open} className="px-md pb-md">
          <div className="grid gap-md border-t border-rule pt-md">
            <p ref={line} role="status" tabIndex={-1} className="text-control text-ink-soft outline-none empty:hidden">{said}</p>
            {lessons.length > 0 ? (
              <ul ref={rows}>
                {lessons.map((row) => <Mine key={row.lessonId} row={row} accountId={accountId} onStep={(step) => removal(row.lessonId, step)} />)}
              </ul>
            ) : null}
            <ShowMore list={list} words="Show earlier ones" />
          </div>
        </div>
      </Own>
    </>
  );
}

function Mine({ row: { lessonId, title, author, version, changedAt }, ...remove }: { row: Row; accountId: string; onStep: (step: RemovalStep) => void }) {
  const about = useId();
  return (
    <li className="border-t border-rule py-sm text-control first:border-t-0 first:pt-0">
      {title === null ? <p>A moderator hid this lesson or its page. All you can do is remove it.</p>
        : <Link href={lessonHref(lessonId)} onClick={guarded(lessonHref(lessonId))} className={styles.source}><span dir="auto">{title}</span></Link>}
      <p id={about} className="text-ink-soft"><ByLine author={author} />, version {version}, {dayOf(changedAt)}</p>
      {title === null ? <div className="mt-xs"><RemoveLesson lessonId={lessonId} about={about} {...remove} /></div> : null}
    </li>
  );
}
