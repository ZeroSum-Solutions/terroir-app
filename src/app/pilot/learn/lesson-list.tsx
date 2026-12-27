"use client";

import Link from "next/link";

import { progressOf, type LessonRow } from "@/domains/pilot/learn/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { CARD } from "../setup/setup-api";
import { ByLine, LearnProblemCard, lessonHref, PROGRESS, ShowMore, SignIn, useGoOn } from "./learn-parts";
import { dayOf } from "./learn-words";
import styles from "./learn.module.css";
import { useLearnRead } from "./use-learn-read";

/** Every lesson, newest first. */
export function LessonList() {
  const list = useLearnRead({ view: "lessons" });
  const { body, accountId, confirmed, task, problem, ask } = list;
  const rows = useGoOn<HTMLDivElement>(list.goOn);

  return (
    <div className="grid gap-lg">
      {body === null && task !== null ? <p role="status" className="text-control text-ink-soft">Loading lessons…</p> : null}
      {problem?.task === "all" ? <LearnProblemCard problem={problem} onRetry={() => ask("all")} /> : null}
      {body ? (
        <div ref={rows}>
          {body.rows.length === 0 ? <p tabIndex={-1} className="text-control outline-none">There are no lessons yet.</p>
            : <ul className="grid gap-md">{body.rows.map((lesson) => <LessonCard key={lesson.lessonId} lesson={lesson} confirmed={confirmed} />)}</ul>}
        </div>
      ) : null}
      <ShowMore list={list} words="Show more lessons" />
      {body !== null && accountId === null ? <div className="grid justify-items-start gap-sm text-control"><p>Sign in to see the lessons you finished.</p><SignIn /></div> : null}
    </div>
  );
}

function LessonCard({ lesson: { lessonId, title, summary, author, version, publishedAt, finished }, confirmed }: { lesson: LessonRow; confirmed: boolean }) {
  const href = lessonHref(lessonId);
  const mine = PROGRESS[progressOf(version, finished)];
  return (
    <li className={`${CARD} ${styles.row}`}>
      <h2 dir="auto" className="font-serif text-heading-sm font-bold wrap-anywhere">
        <Link href={href} onClick={guarded(href)} className={styles.rowLink}>{title}</Link>
      </h2>
      <p dir="auto" className="mt-xs text-control">{summary}</p>
      <p className="mt-sm text-body-sm text-ink-soft"><ByLine author={author} />. <span className="whitespace-nowrap">{dayOf(publishedAt)}</span></p>
      {mine ? <p className={`mt-xs text-body-sm font-semibold ${confirmed ? "" : "invisible"}`}>{mine}</p> : null}
    </li>
  );
}
