"use client";

import { useId, useState, type ReactNode, type Ref } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { LEARN_REFUSALS, type LearnRead } from "@/domains/pilot/learn/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { ReportButton } from "../../safety/report-button";
import { CARD, readDraft, useSessionRevision } from "../../setup/setup-api";
import { ByLine, goOnHere, LearnProblemCard, LESSONS, Own, useGoOn } from "../learn-parts";
import { AUTHOR_NOTE, dayOf, siteOf, wineLine } from "../learn-words";
import styles from "../learn.module.css";
import { useLearnRead } from "../use-learn-read";
import { ChangeLesson } from "../write/change-lesson";
import { draftSlot, type Base } from "../write/lesson-draft";
import { LessonForm, type Published } from "../write/lesson-form";
import { WordsKept } from "../write/words-kept";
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
  const { body, accountId, confirmed, problem, ask, read, goOn, amend } = useLearnRead({ view: "lesson", id });
  const top = useGoOn<HTMLElement>(goOn);
  const [writing, setWriting] = useState<{ lesson: Base; accountId: string } | null>(null);
  const [removed, setRemoved] = useState(false);
  /** What `by` has just done, for them alone. `newest` is the version they published. An older one would look as if that went wrong. */
  const [{ by, said, newest }, setDone] = useState<{ by: string | null; said: string; newest: number }>({ by: null, said: "", newest: 0 });
  /** What was sent without a clear answer, to say so also while their part can't be shown. */
  const [doubt, setDoubt] = useState<"changed" | "removed" | null>(null);
  // A refusal names nobody. Only when the sign-in ended does it say who is here.
  const visitor = body === null ? problem?.code === "SETUP_AUTH_REQUIRED" : accountId === null;
  // Their form doesn't come back by itself, not even for a moment while it is asked again who is here. What they typed is kept, or named as lost.
  if (visitor && writing !== null) setWriting(null);
  const right = body === null ? "not_now" : body.mine?.canChange ? "yes" : "no";
  const failed = problem ? <LearnProblemCard problem={problem} onRetry={() => ask("all")} /> : null;
  const loading = failed ?? <p role="status" className="text-control text-ink-soft">Loading the lesson…</p>;

  const isHere = (account: string) => confirmed && accountId === account;
  const mine = (account: string, children: ReactNode, held?: ReactNode) => <Own shown={isHere(account)} failed={problem !== null} held={held}>{children}</Own>;
  function write(lesson: Base, account: string) {
    setDone({ by: null, said: "", newest });
    setDoubt(null);
    setWriting({ lesson, accountId: account });
  }
  function published(account: string, { outcome, published: { version } }: Published) {
    setDone(outcome === "done" ? { by: account, said: "Your changes are published.", newest: version } : { by: account, said: "Nothing in the lesson was different, so there is no new version.", newest });
    setWriting(null);
    void read("all");
  }
  function closed(account: string, words: string, unsure: boolean) {
    setDone({ by: account, said: words, newest });
    setDoubt(unsure ? "changed" : null);
    setWriting(null);
    if (unsure) void read("all");
  }
  function removal(step: RemovalStep) {
    setDoubt(step === "unsure" ? "removed" : null);
    if (step === "removed") {
      setDone({ by: accountId, said: "The lesson is removed.", newest });
      setRemoved(true);
    }
  }
  const done = by === null || visitor || body === null ? null : mine(by, <Said key={said}>{said}</Said>);
  if (removed && body !== null && !visitor) return <><Title>Lesson</Title>{failed}{done}</>;
  // An open form stays while its writer may still be here, also when the lesson is not theirs to change any more, so nothing they typed is lost.
  if (writing !== null) {
    const lesson = body ?? writing.lesson;
    return (
      <>
        <Title>{lesson.title || "Lesson"}</Title>
        {body === null ? loading : failed}
        <LessonForm accountId={writing.accountId} lesson={lesson} right={right} shown={isHere(writing.accountId)} failed={problem !== null}
          onPublished={(result) => published(writing.accountId, result)} onClose={(words, unsure) => closed(writing.accountId, words, unsure)} onStale={() => void read("all")} />
      </>
    );
  }
  const words = visitor ? <WordsKept lessonId={id} /> : null;
  const kept = accountId !== null && readDraft(accountId, draftSlot(id)) !== null;
  const held = heldLines(kept && HELD.words, doubt && HELD[doubt]);
  if (body === null) return <><Title>Lesson</Title>{words}{loading}</>;
  if (body.version < newest && !visitor) return <><Title>Lesson</Title>{done}{loading}</>;
  return (
    <>
      {failed}
      {done}
      {words}
      <Own shown={confirmed} failed={problem !== null}><ChangedSince lesson={body} /></Own>
      <Words lesson={body} top={top} />
      <div><ReportButton item={{ kind: "lesson", id }} accountId={accountId} /></div>
      <Own shown={confirmed} failed={problem !== null}><LessonProgress lesson={body} accountId={accountId} onSaved={(finished) => amend((lesson) => ({ ...lesson, mine: lesson.mine && { ...lesson.mine, finished } }))} /></Own>
      {accountId !== null && body.mine?.canChange ? mine(accountId, <ChangeLesson lessonId={id} accountId={accountId} onChange={() => write(body, accountId)} onRemoval={removal} />, held) : null}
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
