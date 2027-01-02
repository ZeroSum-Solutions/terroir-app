"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import { LEARN_REFUSALS, LESSON_LIMITS, type LearnCommand, type LearnResult, type LessonAuthor } from "@/domains/pilot/learn/port";

import { WineChoice, type ChosenWine } from "../../inbox/wine-choice";
import { readDraft, useLeaveGuard, useLeaveGuardWithWords } from "../../setup/setup-api";
import type { LearnProblem } from "../learn-api";
import { LearnProblemCard, Own } from "../learn-parts";
import { nameOf } from "../learn-words";
import styles from "../learn.module.css";
import { useLearnCommand } from "../use-learn-command";
import { Newer, Part, Parts, Wines } from "./form-parts";
import { contentOf, draftOf, draftSlot, EMPTY_DRAFT, keepWords, keptOf, nextKey, noteOf, problemsOf, winesOn, withWine, type Base, type Draft, type Kept, type Section, type Source } from "./lesson-draft";
import { AskFirst, Field, HELD, heldLines } from "./write-parts";

export type Published = Extract<LearnResult, { kind: "publish" | "revise" }>;
/** `no`: the server said that they may not write or change this. `not_now`: it said something else that is in the way, or nothing yet. */
export type Right = "yes" | "no" | "not_now";
const pageOf = (author: LessonAuthor | undefined) => (author?.kind === "producer" ? author.pageId : null);
const MAYBE = "It may have been published all the same";
/** The port's words don't say how to find out which one it is. */
const NO_WINE = "We can’t find one of these wines any more, so nothing was published. Open them to see which one, and take it off. Then publish again.";
/** The lesson, or what this person may do with it, is not as this form shows it. */
const STALE: readonly LearnProblem["code"][] = ["LEARN_LESSON_CHANGED", "LEARN_NOT_FOUND", "LEARN_NOT_AUTHOR", "LEARN_WINE_NOT_FOUND"];
/** What these say to do is only for someone who may publish. */
const asksToPublish = ({ code, words }: LearnProblem) => code === "unknown" || code === "LEARN_WINE_NOT_FOUND" || words === LEARN_REFUSALS.LEARN_LESSON_CHANGED.message;
const EARLIER = "What you sent before may be published already.";
/** The words alone: taking out the first of two empty parts types nothing. */
const wordsOf = (draft: Draft) => JSON.stringify(draft, (name, value: unknown) => (name === "key" ? undefined : value));
const cantKeep = (right: Right) => `This device can’t keep what you typed. ${right === "yes" ? "Publish it, copy it" : "Copy it"} or throw it away, then leave.`;
/** While the form can't be seen, this is all that can be done. */
const CANT_LEAVE = "This device can’t keep what you typed. Wait for this page to load, or reload it to throw that away.";

/**
 * Writes a new lesson, or the next version of `lesson`. `authors` is whom this person may write for now, and `right` whether they
 * still may: an open form stays when they no longer do, so that nothing they typed is lost. The words stay in this tab until their
 * writer has seen that they are published or throws them away, also over a reload. `onClose` gets what became of them, and whether
 * something was sent that may have been published. `onStale` asks again for what this form was given, when the server says that it is
 * not so any more. `plain` leaves the one red button to another part of the page. `shown`, `failed` and `className` are for `Own`.
 */
export function LessonForm({ accountId, authors = [], lesson, right, shown, failed, className, plain = false, onPublished, onClose, onStale }: {
  accountId: string; authors?: LessonAuthor[]; lesson: Base | null; right: Right; shown: boolean; failed: boolean; className?: string; plain?: boolean; onPublished: (result: Published) => void; onClose: (words: string, unsure: boolean) => void; onStale?: () => void;
}) {
  const id = useId();
  const slot = draftSlot(lesson?.lessonId ?? null);
  const fresh = (): Kept => ({ base: lesson?.version ?? 0, writeFor: pageOf(authors[0]), draft: lesson ? draftOf(lesson) : EMPTY_DRAFT, unsure: [] });
  const [{ start, first }] = useState(() => ({ start: wordsOf(fresh().draft), first: keptOf(readDraft(accountId, slot)) ?? fresh() }));
  const [now, setNow] = useState<Kept>(first);
  /** This device keeps the words. */
  const [kept, setKept] = useState(true);
  /** `refused`: the line beside the button, for the last press alone. */
  const [{ tried, refused }, setTried] = useState({ tried: false, refused: false });
  const [choosing, setChoosing] = useState(false);
  /** The wine that came in last, for a screen reader. */
  const [added, setAdded] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const addWine = useRef<HTMLButtonElement>(null), winesTitle = useRef<HTMLHeadingElement>(null);
  const { send, busy, problem, unsure, reset, forget } = useLearnCommand(accountId, first.unsure);
  const { base, draft, writeFor } = now;
  const command: LearnCommand = lesson ? { kind: "revise", lessonId: lesson.lessonId, expectedVersion: base, note: noteOf(draft), content: contentOf(draft) }
    : { kind: "publish", author: writeFor === null ? { kind: "terroir" } : { kind: "producer", pageId: writeFor }, content: contentOf(draft) };
  const typed = wordsOf(draft) !== start;
  /** Undefined for someone the writer may no longer write for. */
  const from = authors.find((author) => pageOf(author) === writeFor);
  /** They chose here, so the field stays also when only one is left. */
  const [chose, setChose] = useState(false);
  const again = unsure.some((sent) => sent.text === JSON.stringify(command));
  const faults = () => {
    const found = problemsOf(draft, { revising: lesson !== null });
    // What was sent before is answered by its key, whoever they may write for now.
    return lesson !== null || from || again ? found : new Map([["author", "Choose who this lesson is from."], ...found]);
  };
  const problems = tried ? faults() : new Map<string, string>();
  // Someone else published while this was typed. While it is being sent, or after its answer was lost, the next version can be this
  // one: sending the same again tells, and does nothing twice. A version after that one can't be.
  const stale = lesson !== null && lesson.version > base && !(again && lesson.version === base + 1);
  // Right after a send without an answer its problem says this, and the newer version says it too.
  const doubt = unsure.length === 0 || busy || stale ? null : right !== "yes" ? EARLIER : problem?.code === "unknown" ? null
    : again ? "You sent this before, and this page didn’t get the answer. Send it again as it is: it won’t be published twice."
      : `${EARLIER} ${lesson ? "You see it before this takes its place." : `${kept ? "Close this and look for it" : "Look for it in another tab"} first, or it can come out twice.`}`;

  const text = typed ? JSON.stringify({ ...now, unsure }) : null;
  useEffect(() => {
    const worked = keepWords(accountId, slot, text);
    queueMicrotask(() => setKept(worked));
  }, [accountId, slot, text]);
  // Kept words let every link go. Closing the tab or signing out would lose them, and signing in again doesn't.
  useLeaveGuard(typed && problem?.code !== "SETUP_AUTH_REQUIRED", stay);
  // After a sign-in that ended the way to sign in is let go without a question. Signing out would still take the words with it.
  useEffect(() => {
    if (!typed) return;
    const hold = (event: Event) => { if (event instanceof CustomEvent && event.detail?.destination === "sign-out") event.preventDefault(); };
    window.addEventListener("terroir:workspace-navigation", hold);
    return () => window.removeEventListener("terroir:workspace-navigation", hold);
  }, [typed]);
  const away = !shown && failed;
  // A sheet that can't be seen would still keep the rest of the page from being used.
  if (away && choosing) setChoosing(false);
  const full = winesOn(draft.wines) >= LESSON_LIMITS.wines;
  const held = useLeaveGuardWithWords(busy || (typed && !kept), busy ? "This lesson is still being sent. Wait for the answer, then leave." : away ? CANT_LEAVE : cantKeep(right));

  useEffect(() => { title.current?.focus({ preventScroll: true }); title.current?.scrollIntoView?.({ block: "nearest" }); }, []);
  const asked = useRef(onStale);
  useEffect(() => { asked.current = onStale; });
  useEffect(() => { if (problem && STALE.includes(problem.code)) asked.current?.(); }, [problem]);

  function change(part: Partial<Draft>) {
    // It was about other words.
    if (problem) reset();
    setNow((old) => ({ ...old, draft: { ...old.draft, ...part } }));
  }
  function choose(value: string) {
    if (problem) reset();
    setChose(true);
    setNow((old) => ({ ...old, writeFor: value === TERROIR ? null : value }));
  }
  const section = (key: number, part: Partial<Section>) => change({ sections: draft.sections.map((one) => (one.key === key ? { ...one, ...part } : one)) });
  const source = (key: number, part: Partial<Source>) => change({ sources: draft.sources.map((one) => (one.key === key ? { ...one, ...part } : one)) });

  function choseWine(wine: ChosenWine) {
    const wines = withWine(draft.wines, wine);
    flushSync(() => { setChoosing(false); change({ wines }); setAdded(wine.words); });
    if (winesOn(wines) >= LESSON_LIMITS.wines) winesTitle.current?.focus();
  }

  function close(throwAway: boolean) {
    if (throwAway) keepWords(accountId, slot, null);
    onClose([throwAway ? "What you typed is thrown away." : typed ? "What you typed is kept in this tab until you close it or sign out." : "The form is closed.", ...(unsure.length === 0 ? [] : [`${MAYBE}${lesson === null ? ", so look for it on this page" : right === "no" ? "" : ", so look at the lesson"}.`])].join(" "), unsure.length > 0);
  }

  function published(result: LearnResult) {
    // The person may have left this page meanwhile. Then nobody has told them, so the words stay, and the same send again does.
    if (form.current === null || (result.kind !== "publish" && result.kind !== "revise")) return;
    keepWords(accountId, slot, null);
    onPublished(result);
  }

  function goOn(version: number) {
    flushSync(() => { reset(); forget(); setNow((old) => ({ ...old, base: version })); });
    // Not on Publish: an Enter that is held a little long would press that too.
    title.current?.focus({ preventScroll: true });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (right !== "yes" || stale) return;
    const wrong = [...faults().keys()][0];
    if (wrong) {
      // Drawn first, so the field already names its problem when it takes the focus. The focus says nothing to someone who is in that
      // field already, so the line by the button does. It goes first, because the same words twice are read out once.
      flushSync(() => { reset(); setTried({ tried: true, refused: false }); });
      flushSync(() => setTried({ tried: true, refused: true }));
      (form.current?.elements.namedItem(wrong) as HTMLElement | null)?.focus();
      return;
    }
    setTried({ tried: true, refused: false });
    const sent = await send(command);
    if (sent?.ok) published(sent.result);
  }

  const field = (name: string) => ({ name, problem: problems.get(name), disabled: busy });
  return (
    <Own shown={shown} failed={failed} className={className} held={<>{heldLines(HELD.form, unsure.length > 0 && !busy && (lesson ? HELD.changed : HELD.published))}{held}</>}>
      <form ref={form} onSubmit={(event) => void submit(event)} noValidate aria-labelledby={id} className="grid gap-lg">
        <div>
          <h2 id={id} ref={title} tabIndex={-1} className="font-serif text-heading-sm font-bold outline-none">{lesson ? "Change this lesson" : "Write a lesson"}</h2>
          <p className="mt-xs text-control text-ink-soft">Everyone can read it once you publish it.{typed && !kept ? "" : " This tab keeps what you type until you close it or sign out."}</p>
        </div>
        {lesson !== null || right !== "yes" || (authors.length === 1 && from && !chose) ? null : (
          <Field {...field("author")} label="Who it is from" value={from ? pageOf(from) ?? TERROIR : ""} onType={choose}
            options={[...(from ? [] : [{ value: "", words: "Choose", disabled: true }]), ...authors.map((author) => ({ value: pageOf(author) ?? TERROIR, words: nameOf(author) }))]} />
        )}
        <Field {...field("title")} label="Title" value={draft.title} onType={(value) => change({ title: value })} />
        <Field {...field("summary")} label="What it is about, in one line" value={draft.summary} onType={(value) => change({ summary: value })} />

        <Parts title="The lesson" count={draft.sections.length} more="Add a part" full={draft.sections.length >= LESSON_LIMITS.sections} busy={busy}
          onMore={() => change({ sections: [...draft.sections, { key: nextKey(draft.sections), heading: "", text: "" }] })}>
          {draft.sections.map(({ key, heading, text: words }, index) => (
            <Part key={key} kind="part" number={index + 1} filled={(heading + words).trim() !== ""} busy={busy} onRemove={draft.sections.length > 1 ? () => change({ sections: draft.sections.filter((one) => one.key !== key) }) : null}>
              <Field {...field(`heading-${key}`)} label="Heading" value={heading} onType={(value) => section(key, { heading: value })} />
              <Field {...field(`text-${key}`)} label="Text" hint={`Plain text, up to ${LESSON_LIMITS.text} characters.`} rows={7} value={words} onType={(value) => section(key, { text: value })} />
            </Part>
          ))}
        </Parts>

        <Parts title="Sources" hint="Where the facts come from. A lesson needs at least one." count={draft.sources.length} more="Add a source" full={draft.sources.length >= LESSON_LIMITS.sources} busy={busy}
          onMore={() => change({ sources: [...draft.sources, { key: nextKey(draft.sources), title: "", by: "", url: "" }] })}>
          {draft.sources.map(({ key, title: name, by, url }, index) => (
            <Part key={key} kind="source" number={index + 1} filled={(name + by + url).trim() !== ""} busy={busy} onRemove={draft.sources.length > 1 ? () => change({ sources: draft.sources.filter((one) => one.key !== key) }) : null}>
              <Field {...field(`source-${key}`)} label="Title" value={name} onType={(value) => source(key, { title: value })} />
              <Field {...field(`by-${key}`)} label="Who wrote or published it" value={by} onType={(value) => source(key, { by: value })} />
              <Field {...field(`url-${key}`)} label="Address, if it is online" type="url" value={url} onType={(value) => source(key, { url: value })} />
            </Part>
          ))}
        </Parts>

        <Parts title="Wines in this lesson" hint="People also find the lesson on the page of each wine you add. A lesson needs none." count={draft.wines.length} more="Add a wine" full={full} busy={busy}
          sheet={{ opener: addWine, title: winesTitle }} onMore={() => { setAdded(null); setChoosing(true); }}>
          <Wines wines={draft.wines} shown={lesson?.version === base ? lesson.wines : null} full={full} busy={busy}
            onSwitch={(wine) => { setAdded(null); change({ wines: draft.wines.map((one) => (one === wine ? { ...one, off: !one.off } : one)) }); }} />
        </Parts>
        <p role="status" className="sr-only">{added ? `${added} is in this lesson.` : ""}</p>

        {lesson ? <Field {...field("note")} label="What you changed" hint="Everyone sees this. It tells people who finished the lesson what is new." value={draft.note} onType={(value) => change({ note: value })} /> : null}
        {problem && !stale && (right === "yes" || !asksToPublish(problem)) ? <LearnProblemCard problem={problem} words={problem.code === "LEARN_WINE_NOT_FOUND" ? NO_WINE : undefined} /> : null}
        {right !== "yes" ? <p role="alert" className={`${styles.problem} text-control`}>{right === "no" ? `${lesson ? "You can’t change this lesson any more." : "You can’t write lessons any more."}${typed ? " Copy what you want to keep." : ""}` : "You can’t publish this right now."}</p>
          : stale ? <Newer lesson={lesson} base={base} own={unsure.length > 0} onGoOn={() => goOn(lesson.version)} /> : null}
        {doubt ? <p role="alert" className="text-control text-risk-ink">{doubt}</p> : null}
        {right === "yes" && refused && problems.size > 0 ? <p role="alert" className={`${styles.problem} text-control`}>This was not sent. Check the fields marked above.</p> : null}
        {away ? null : held ?? (typed && !kept ? <p role="alert" className="text-control text-risk-ink">{cantKeep(right)}</p> : null)}
        <div className="flex flex-wrap items-start gap-sm">
          {right !== "yes" || stale ? null : <PressButton type="submit" tone={plain ? "secondary" : "primary"} busy={busy}>{lesson ? "Publish this version" : "Publish"}</PressButton>}
          {typed && !kept ? null : <PressButton disabled={busy} onClick={() => close(false)}>{typed ? "Close and keep my words" : "Close"}</PressButton>}
          {typed ? <AskFirst label="Throw away" question="Throw away what you typed here? You can’t undo this." yes="Throw it away" no="Keep it" busy={busy} onYes={() => close(true)} /> : null}
        </div>
      </form>
      {/* Beside the form and not in it: finding a wine would publish the lesson too. Hidden here as well, because a sheet can be seen and used inside a part that can't. */}
      {choosing ? (
        <div hidden={!shown}>
          <WineChoice words={{ ...WINE_WORDS, leaving: !typed ? undefined : kept ? "This tab keeps what you typed." : "Open links in a new tab, because this device can’t keep what you typed." }}
            opener={addWine} onClose={() => setChoosing(false)} onChoose={choseWine} />
        </div>
      ) : null}
    </Own>
  );
}
const stay = () => false;
const WINE_WORDS = { list: "Wines that can go into a lesson", then: "Then come back here and choose it." };
/** Terroir's own value in the list of authors, where the others have a page's id. */
const TERROIR = "terroir";
