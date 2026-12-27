"use client";

import { useId, useRef, useState, type ReactNode, type Ref } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { LEARN_REFUSALS, type LearnRead } from "@/domains/pilot/learn/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { ReportButton } from "../../safety/report-button";
import { CARD, useSessionRevision } from "../../setup/setup-api";
import { ByLine, goOnHere, LearnProblemCard, LESSONS, Own, useGoOn } from "../learn-parts";
import { AUTHOR_NOTE, dayOf, siteOf, wineLine } from "../learn-words";
import styles from "../learn.module.css";
import { useLearnRead } from "../use-learn-read";
import { ChangeLesson } from "../write/change-lesson";
import { HELD, heldLines, type RemovalStep } from "../write/write-parts";
import { ChangedSince, LessonProgress } from "./lesson-progress";

const NO_SUCH = { ok: false, code: "LEARN_NOT_FOUND", words: LEARN_REFUSALS.LEARN_NOT_FOUND.message, pressed: false } as const;

/** One lesson. `id` is null when the address names none. A real session change starts the page over. */
export function LessonReader({ id }: { id: string | null }) {
  const { changes } = useSessionRevision();
  return (
    <div className="grid gap-lg">
      <Link href={LESSONS} onClick={guarded(LESSONS)} className={`${SECONDARY_LINK} justify-self-start`}><ArrowLeft size={18} aria-hidden="true" />All lessons</Link>
      {id === null ? <><Title>Lesson</Title><LearnProblemCard problem={NO_SUCH} /></> : <Lesson key={`${id} ${changes}`} id={id} />}
    </div>
  );
}

/** The page's title: the lesson's own, or a plain one while there is no lesson to name it. */
const Title = ({ children }: { children: string }) => <div className={styles.lesson}><h1 dir="auto" className={`font-serif ${styles.title}`}>{children}</h1></div>;

function Lesson({ id }: { id: string }) {
  const report = useRef<HTMLDivElement>(null);
  const { body, accountId, confirmed, problem, ask, goOn, amend } = useLearnRead({ view: "lesson", id }, { sheets: report });
  const top = useGoOn<HTMLElement>(goOn);
  const [removed, setRemoved] = useState(false);
  /** A removal without a clear answer, to say so also while that part can't be shown. */
  const [doubt, setDoubt] = useState(false);
  const failed = problem ? <LearnProblemCard problem={problem} onRetry={() => ask("all")} /> : null;
  if (body === null) return <><Title>Lesson</Title>{failed ?? <p role="status" className="text-control text-ink-soft">Loading the lesson…</p>}</>;
  if (removed && accountId !== null) return <><Title>Lesson</Title>{failed}<Own shown={confirmed} failed={problem !== null}><Said>The lesson is removed.</Said></Own></>;
  function removal(step: RemovalStep) {
    // Asked once more, it still isn't known what came of the first time.
    if (step !== "asked") setDoubt(step === "unsure");
    if (step === "removed") setRemoved(true);
  }
  return (
    <>
      {failed}
      <Own shown={confirmed} failed={problem !== null}><ChangedSince lesson={body} /></Own>
      <Words lesson={body} top={top} />
      <div ref={report}><ReportButton item={{ kind: "lesson", id }} accountId={accountId} /></div>
      <Own shown={confirmed} failed={problem !== null}><LessonProgress lesson={body} accountId={accountId} onSaved={(finished) => amend((lesson) => ({ ...lesson, mine: lesson.mine && { ...lesson.mine, finished } }))} /></Own>
      {accountId !== null && body.mine?.canChange ? (
        <Own shown={confirmed} failed={problem !== null} held={heldLines(doubt && HELD.removed)}><ChangeLesson lessonId={id} accountId={accountId} onRemoval={removal} /></Own>
      ) : null}
    </>
  );
}

/** What just happened. The part that was pressed is gone, so the reader goes on here. */
function Said({ children }: { children: string }) {
  return <p ref={goOn} role="status" tabIndex={-1} className="text-control outline-none">{children}</p>;
}
const goOn = (line: HTMLParagraphElement | null) => goOnHere(line, { far: true });

function Words({ lesson, top }: { lesson: LearnRead<"lesson">; top: Ref<HTMLElement> }) {
  const note = AUTHOR_NOTE[lesson.author.kind];
  return (
    <article className={styles.lesson}>
      <header ref={top}>
        <h1 dir="auto" tabIndex={-1} className={`font-serif outline-none ${styles.title}`}>{lesson.title}</h1>
        <p dir="auto" className={`mt-md ${styles.lead}`}>{lesson.summary}</p>
        <p className="mt-md text-control"><ByLine author={lesson.author} /></p>
        {note ? <p className="text-control text-ink-soft">{note}</p> : null}
        <p className="text-control text-ink-soft">
          {lesson.version === 1 ? `Version 1, published ${dayOf(lesson.publishedAt)}` : `Version ${lesson.version}, changed ${dayOf(lesson.changedAt)}. First published ${dayOf(lesson.publishedAt)}`}
        </p>
      </header>
      {lesson.sections.map(({ heading, text }, index) => (
        <section key={index}>
          <h2 dir="auto" className="font-serif text-heading-sm font-bold wrap-anywhere">{heading}</h2>
          <p dir="auto" className={`mt-sm ${styles.words}`}>{text}</p>
        </section>
      ))}
      {lesson.wines.length > 0 ? (
        <Titled title="Wines in this lesson">
          <ul className="mt-sm">
            {lesson.wines.map((wine) => {
              const href = `/pilot/wines?id=${wine.wineId}${wine.editionId === null ? "" : `&edition=${wine.editionId}`}`;
              return <li key={`${wine.wineId} ${wine.editionId}`}><Link href={href} onClick={guarded(href)} className={`${styles.source} text-control`}>{wineLine(wine)}</Link></li>;
            })}
          </ul>
        </Titled>
      ) : null}
      <Titled title="Sources">
        <ol className="mt-sm grid gap-sm">
          {lesson.sources.map(({ title, by, url }, index) => (
            <li key={index} className="text-control">
              {url === null ? <span dir="auto" className="font-medium">{title}</span> : (
                <a href={url} target="_blank" rel="noopener noreferrer" className={styles.source}><span dir="auto">{title}</span><span className="sr-only"> (opens in a new tab)</span></a>
              )}
              <span className="block text-ink-soft"><bdi>{by}</bdi>{url === null ? null : `, on ${siteOf(url)}`}</span>
            </li>
          ))}
        </ol>
      </Titled>
      {lesson.changes.length > 0 ? (
        <Titled title="What changed">
          <ul className="mt-sm grid gap-sm">
            {lesson.changes.map(({ version, at, note: said }) => (
              <li key={version} className="text-control"><span className="text-ink-soft">Version {version}, {dayOf(at)}: </span><bdi>{said}</bdi></li>
            ))}
          </ul>
        </Titled>
      ) : null}
    </article>
  );
}

function Titled({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return <section aria-labelledby={id} className={CARD}><h2 id={id} className="font-serif text-subheading font-bold">{title}</h2>{children}</section>;
}
