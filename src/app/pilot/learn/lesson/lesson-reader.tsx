"use client";

import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { LEARN_REFUSALS, type LearnRead } from "@/domains/pilot/learn/port";
import { wineWords } from "@/domains/pilot/wines/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { confirmedAccountId } from "@/lib/pilot/page-account";

import { ReportButton } from "../../safety/report-button";
import { CARD, readDraft, useSessionRevision } from "../../setup/setup-api";
import { wineAddress } from "../../wines/wines-api";
import type { LearnProblem } from "../learn-api";
import { ByLine, goOnHere, LearnProblemCard, LESSONS, Own, useGoOn } from "../learn-parts";
import { AUTHOR_NOTE, dayOf, siteOf } from "../learn-words";
import styles from "../learn.module.css";
import { useLearnRead } from "../use-learn-read";
import { ChangeLesson, WordsOnly } from "../write/change-lesson";
import { draftSlot, goneLesson, tabKeepsWords, type Base } from "../write/lesson-draft";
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

/** Null for a visitor, undefined while it is not known. */
type Here = string | null | undefined;
/** `failed`: it could not be read. `goOn`: the person had it read again, so they go on at their own words. */
type Answer = { here: Here; failed: boolean; goOn: { row: number } | null };
const NO_ANSWER: Answer = { here: undefined, failed: false, goOn: null };
/** What names the reader when a lesson is refused, because a refusal names nobody. The first also answers for an account that was turned off, the second without an age answer. */
type Asks = "lessons" | "authoring";
/** Asks that before anyone's words are shown. `above`: what the page already says is wrong. */
function WhoIsHere({ view, above, onAnswer }: { view: Asks; above: LearnProblem["code"] | undefined; onAnswer: (answer: Answer) => void }) {
  const { accountId, confirmed, problem, ask, goOn } = useLearnRead({ view }, { panel: true });
  const here = problem?.code === "SETUP_AUTH_REQUIRED" ? null : confirmed ? accountId : undefined;
  const failed = problem !== null;
  useEffect(() => {
    onAnswer({ here, failed, goOn });
    return () => onAnswer(NO_ANSWER);
  }, [here, failed, goOn, onAnswer]);
  return problem !== null && problem.code !== above ? <LearnProblemCard plain problem={problem} onRetry={() => ask("all")} /> : null;
}

function Lesson({ id }: { id: string }) {
  const report = useRef<HTMLDivElement>(null);
  const { body, accountId, confirmed, problem, ask, read, goOn, amend } = useLearnRead({ view: "lesson", id }, { sheets: report });
  const top = useGoOn<HTMLElement>(goOn);
  const slot = draftSlot(id);
  const [writing, setWriting] = useState<{ lesson: Base; accountId: string } | null>(null);
  const [removed, setRemoved] = useState(false);
  /** What `by` has just done, for them alone. `newest` is the version they published. An older one would look as if that went wrong. */
  const [{ by, said, newest }, setDone] = useState<{ by: string | null; said: string; newest: number }>({ by: null, said: "", newest: 0 });
  /** What was sent without a clear answer, to say so also while their part can't be shown. */
  const [doubt, setDoubt] = useState<"changed" | "removed" | null>(null);
  const gone = problem?.code === "LEARN_NOT_FOUND";
  /** Set once the lesson is refused and there are words for it here. It stays while the page asks again, which would start the question over. */
  const [asks, setAsks] = useState<Asks | null>(null);
  const next = body !== null ? null : problem === null || problem.code === "unknown" || (writing === null && !tabKeepsWords(slot)) ? asks : gone ? "lessons" : "authoring";
  if (next !== asks) setAsks(next);
  const [{ here: other, failed: unanswered, goOn: goOnOwn }, setOther] = useState(NO_ANSWER);
  const own = useGoOn<HTMLDivElement>(goOnOwn);
  /** An open form takes the place of both. Its title is where they go on, because its first list can be one of wines to take off. */
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => { if (goOn ?? goOnOwn) goOnHere(form.current?.querySelector("h2") ?? null, { far: true }); }, [goOn, goOnOwn]);
  const here = body === null ? other : confirmed ? accountId : undefined;
  const visitor = body === null ? other === null : accountId === null;
  // Their form doesn't come back by itself, not even for a moment while it is asked again who is here. What they typed is kept, or named as lost.
  // And who has just removed the lesson has no words for it any more.
  if ((visitor || removed) && writing !== null) setWriting(null);
  const right = body !== null ? (body.mine?.canChange ? "yes" : "no") : gone ? "no" : "not_now";
  const failed = problem ? <LearnProblemCard problem={problem} onRetry={() => ask("all")} /> : null;
  const loading = failed ?? <p role="status" className="text-control text-ink-soft">Loading the lesson…</p>;
  const who = asks ? <WhoIsHere view={asks} above={problem?.code} onAnswer={setOther} /> : null;

  const isHere = (account: string | null | undefined) => typeof here === "string" && here === account;
  /** Without the lesson, what is their own waits for that other answer, and not for the lesson. */
  const stuck = asks ? unanswered : problem !== null;
  const mine = (account: string | null | undefined, children: ReactNode, held?: ReactNode) => <Own shown={isHere(account)} failed={stuck} held={held}>{children}</Own>;
  function write(lesson: Base, account: string) {
    setDone({ by: null, said: "", newest });
    setDoubt(null);
    setWriting({ lesson, accountId: account });
  }
  function published(account: string, { outcome, published: { version } }: Published) {
    setDone(outcome === "done" ? { by: account, said: "Your changes are published.", newest: version } : { by: account, said: "Nothing in the lesson was different, so nothing was published.", newest });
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
    // Asked once more, it still isn't known what came of the first time.
    if (step !== "asked") setDoubt(step === "unsure" ? "removed" : null);
    if (step === "removed") {
      setDone({ by: accountId, said: "The lesson is removed.", newest });
      setRemoved(true);
    }
  }
  const done = by === null || visitor || (body === null && !asks) ? null : mine(by, <Said key={said}>{said}</Said>);
  if (removed && body !== null && !visitor) return <><Title>Lesson</Title>{failed}{done}</>;
  // An open form stays while its writer may still be here, also when the lesson is gone or not theirs to change any more, so nothing they typed is lost.
  if (writing !== null) {
    const lesson = body ?? writing.lesson;
    return (
      <>
        <Title>{lesson.title || "Lesson"}</Title>
        {who}
        {body === null ? loading : failed}
        <div ref={form}>
          <LessonForm accountId={writing.accountId} lesson={lesson} right={right} shown={isHere(writing.accountId)} failed={stuck}
            onPublished={(result) => published(writing.accountId, result)} onClose={(words, unsure) => closed(writing.accountId, words, unsure)} onStale={() => void read("all")} />
        </div>
      </>
    );
  }
  const words = visitor ? <WordsKept lessonId={id} /> : null;
  // Without the lesson it is asked who is here, and until that is answered it is about who was here last.
  const account = body !== null ? accountId : other === undefined ? confirmedAccountId() : other;
  const kept = Boolean(account) && readDraft(account!, slot) !== null;
  const held = heldLines(kept && HELD.words, doubt && HELD[doubt]);
  const left = account && right !== "yes" && kept ? <div ref={own}>{mine(account, <WordsOnly gone={right === "no"} onSee={() => write(body ?? goneLesson(id), account)} />, held)}</div> : null;
  if (body === null) return <><Title>Lesson</Title>{who}{done}{words}{loading}{left}</>;
  if (body.version < newest && !visitor) return <><Title>Lesson</Title>{done}{loading}</>;
  return (
    <>
      {failed}
      {done}
      {words}
      <Own shown={confirmed} failed={problem !== null}><ChangedSince lesson={body} /></Own>
      <Words lesson={body} top={top} />
      <div ref={report}><ReportButton item={{ kind: "lesson", id }} accountId={accountId} /></div>
      <Own shown={confirmed} failed={problem !== null}><LessonProgress lesson={body} accountId={accountId} onSaved={(finished) => amend((lesson) => ({ ...lesson, mine: lesson.mine && { ...lesson.mine, finished } }))} /></Own>
      {accountId !== null && body.mine?.canChange ? mine(accountId, <ChangeLesson lessonId={id} accountId={accountId} onChange={() => write(body, accountId)} onRemoval={removal} />, held) : null}
      {left}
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
              const href = wineAddress(wine);
              return <li key={`${wine.wineId} ${wine.editionId}`}><Link href={href} onClick={guarded(href)} className={`${styles.source} text-control`}>{wineWords(wine)}</Link></li>;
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
