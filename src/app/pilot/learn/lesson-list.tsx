"use client";

import { useRef, useState } from "react";
import Link from "next/link";

import { progressOf, type LessonRow } from "@/domains/pilot/learn/port";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { guarded } from "@/lib/pilot/guarded-link";

import { CARD, useSessionRevision } from "../setup/setup-api";
import { FinishedLessons } from "./finished-lessons";
import { filterLessons, LessonFilterBar, statusCounts, type LessonFilterStatus } from "./lesson-filter";
import { ByLine, LearnProblemCard, lessonHref, PROGRESS, ShowMore, SignIn, useGoOn } from "./learn-parts";
import { dayOf } from "./learn-words";
import styles from "./learn.module.css";
import { useLearnRead } from "./use-learn-read";
import { WordsKept } from "./write/words-kept";
import { WriteLessons } from "./write/write-lessons";

/** Every lesson, and a person's own. A real session change starts the page over. */
export function LessonList() {
  const { changes } = useSessionRevision();
  return <Lists key={changes} />;
}

function Lists() {
  const list = useLearnRead({ view: "lessons" });
  const { body, accountId, confirmed, task, problem, ask } = list;
  const filterInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<LessonFilterStatus>("all");
  const visitor = body !== null && accountId === null;
  // `AGE_NEEDED` is for visitors alone. A member without an age answer gets another code.
  const signedOut = visitor || problem?.code === "SETUP_AUTH_REQUIRED" || problem?.code === AGE_NEEDED;
  // A person's own lists need no age answer, so they stay while that one is missing here. Every other answer without a list says nothing new about who is here.
  const [member, setMember] = useState(false);
  const isMember = accountId !== null || problem?.code === "PEOPLE_AGE_NEEDED" || (member && !signedOut);
  if (task === null && member !== isMember) setMember(isMember);
  const above = problem?.task === "all" ? problem.code : null;
  const showStatus = confirmed && accountId !== null;
  const effectiveStatus = showStatus ? status : "all";
  const allRows = body?.rows ?? [];
  const filtered = filterLessons(allRows, query, effectiveStatus);
  const hasFilter = query.trim() !== "" || effectiveStatus !== "all";
  const counts = statusCounts(allRows);

  // Translates pagination's unfiltered row index into the currently visible filtered list.
  const [lastGoOn, setLastGoOn] = useState(list.goOn);
  const [visibleGoOn, setVisibleGoOn] = useState<{ row: number } | null>(null);
  if (lastGoOn !== list.goOn) {
    setLastGoOn(list.goOn);
    setVisibleGoOn(list.goOn === null ? null : { row: filterLessons(allRows.slice(0, list.goOn.row), query, effectiveStatus).length });
  }
  const rows = useGoOn<HTMLDivElement>(visibleGoOn);

  function clearFilter() {
    setQuery("");
    setStatus("all");
    filterInput.current?.focus();
  }

  return (
    <div className="grid gap-lg">
      {signedOut ? <WordsKept lessonId={null} /> : null}
      {member ? <WriteLessons here={confirmed ? accountId : null} plain={problem !== null} above={above} /> : null}
      {body === null && task !== null ? <p role="status" className="text-control text-ink-soft">Loading lessons…</p> : null}
      {problem?.task === "all" ? <LearnProblemCard problem={problem} onRetry={() => ask("all")} /> : null}
      {body && body.rows.length > 0 ? (
        <LessonFilterBar
          inputRef={filterInput}
          query={query}
          onQuery={setQuery}
          status={status}
          onStatus={setStatus}
          isMember={member}
          showStatus={showStatus}
          statusFailed={signedOut || (problem !== null && problem.task === "all")}
          counts={counts}
          shown={filtered.length}
          total={allRows.length}
          hasMore={body.next !== null}
        />
      ) : null}
      {body ? (
        <div ref={rows}>
          {body.rows.length === 0 ? <p tabIndex={-1} className="text-control outline-none">There are no lessons yet.</p>
            : filtered.length === 0 && hasFilter ? (
              <div className="grid justify-items-start gap-sm">
                <p className="text-control text-ink-soft">No {body.next !== null ? "loaded " : ""}lessons match this filter.</p>
                <button
                  type="button"
                  onClick={clearFilter}
                  className="min-h-11 rounded-pill border border-edge bg-surface px-md text-body-sm font-medium text-ink transition-colors hover:border-ink focus-ring"
                >
                  Clear filter
                </button>
              </div>
            )
              : <ul className="grid gap-md">{filtered.map((lesson) => <LessonCard key={lesson.lessonId} lesson={lesson} confirmed={confirmed} />)}</ul>}
        </div>
      ) : null}
      <ShowMore list={list} words="Show more lessons" />
      {member ? <FinishedLessons above={above} /> : null}
      {visitor ? <div className="grid justify-items-start gap-sm text-control"><p>Sign in to see the lessons you finished.</p><SignIn /></div> : null}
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
