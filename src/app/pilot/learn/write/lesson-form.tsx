"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import { LESSON_LIMITS, type LearnCommand, type LearnResult, type LessonAuthor } from "@/domains/pilot/learn/port";

import { readDraft, useLeaveGuard, useLeaveGuardWithWords } from "../../setup/setup-api";
import { LearnProblemCard, Own } from "../learn-parts";
import { nameOf } from "../learn-words";
import styles from "../learn.module.css";
import { useLearnCommand } from "../use-learn-command";
import { Part, Parts } from "./form-parts";
import { contentOf, draftOf, draftSlot, EMPTY_DRAFT, keepWords, keptOf, nextKey, noteOf, problemsOf, type Base, type Draft, type Kept, type Section, type Source } from "./lesson-draft";
import { AskFirst, Field, HELD, heldLines } from "./write-parts";

export type Published = Extract<LearnResult, { kind: "publish" | "revise" }>;
/** `no`: the server said that they may not write or change this. `not_now`: it said something else that is in the way, or nothing yet. */
export type Right = "yes" | "no" | "not_now";
const pageOf = (author: LessonAuthor | undefined) => (author?.kind === "producer" ? author.pageId : null);
const MAYBE = "It may have been published all the same";
const EARLIER = "What you sent before may be published already.";
const CANT_KEEP = "This device can’t keep what you typed. Publish it, copy it or throw it away, then leave.";
/** While the form can't be seen, this is all that can be done. */
const CANT_LEAVE = "This device can’t keep what you typed. Wait for this page to load, or reload it to throw that away.";

/**
 * Writes a new lesson, or the next version of `lesson`. `authors` is whom this person may write for now, and `right` whether they
 * still may: an open form stays when they no longer do, so that nothing they typed is lost. The words stay in this tab until their
 * writer has seen that they are published or throws them away, also over a reload. `onClose` gets what became of them, and whether
 * something was sent that may have been published. `plain` leaves the one red button to another part of the page. `shown`, `failed`
 * and `className` are for `Own`.
 */
export function LessonForm({ accountId, authors = [], lesson, right, shown, failed, className, plain = false, onPublished, onClose }: {
  accountId: string; authors?: LessonAuthor[]; lesson: Base | null; right: Right; shown: boolean; failed: boolean; className?: string; plain?: boolean; onPublished: (result: Published) => void; onClose: (words: string, unsure: boolean) => void;
}) {
  const id = useId();
  const slot = draftSlot(lesson?.lessonId ?? null);
  const fresh = (): Kept => ({ base: lesson?.version ?? 0, writeFor: pageOf(authors[0]), draft: lesson ? draftOf(lesson) : EMPTY_DRAFT, unsure: [] });
  const [{ start, first }] = useState(() => ({ start: JSON.stringify(fresh().draft), first: keptOf(readDraft(accountId, slot)) ?? fresh() }));
  const [now, setNow] = useState<Kept>(first);
  /** `refused`: the line beside the button, for the last press alone. */
  const [{ tried, refused }, setTried] = useState({ tried: false, refused: false });
  const form = useRef<HTMLFormElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const { send, busy, problem, unsure, reset } = useLearnCommand(accountId, first.unsure);
  const { base, draft, writeFor } = now;
  const command: LearnCommand = lesson ? { kind: "revise", lessonId: lesson.lessonId, expectedVersion: base, note: noteOf(draft), content: contentOf(draft) }
    : { kind: "publish", author: writeFor === null ? { kind: "terroir" } : { kind: "producer", pageId: writeFor }, content: contentOf(draft) };
  const typed = JSON.stringify(draft) !== start;
  /** Undefined for someone the writer may no longer write for. */
  const from = authors.find((author) => pageOf(author) === writeFor);
  const faults = () => {
    const found = problemsOf(draft, { revising: lesson !== null });
    return lesson !== null || from ? found : new Map([["author", "Choose who this lesson is from."], ...found]);
  };
  const problems = tried ? faults() : new Map<string, string>();
  const again = unsure.some((sent) => sent.text === JSON.stringify(command));
  // Right after a send without an answer its problem says this.
  const doubt = unsure.length === 0 || busy ? null : right !== "yes" ? EARLIER : problem?.code === "unknown" ? null
    : again ? "You sent this before, and this page didn’t get the answer. Send it again as it is: it won’t be published twice."
      : lesson ? EARLIER : `${EARLIER} Close this and look for it first, or it can come out twice.`;

  const text = typed ? JSON.stringify({ ...now, unsure }) : null;
  const [kept, setKept] = useState(true);
  useEffect(() => {
    const worked = keepWords(accountId, slot, text);
    queueMicrotask(() => setKept(worked));
  }, [accountId, slot, text]);
  // Kept words let every link go. Closing the tab or signing out would lose them, and signing in again doesn't.
  useLeaveGuard(typed && problem?.code !== "SETUP_AUTH_REQUIRED", stay);
  const away = !shown && failed;
  const held = useLeaveGuardWithWords(busy || (typed && !kept), busy ? "This lesson is still being sent. Wait for the answer, then leave." : away ? CANT_LEAVE : CANT_KEEP);

  useEffect(() => { title.current?.focus({ preventScroll: true }); title.current?.scrollIntoView?.({ block: "nearest" }); }, []);
  function change(part: Partial<Draft>) {
    // It was about other words. And after a sign-in that ended, they may be signed in again by now, when signing out would lose these.
    if (problem) reset();
    setNow((old) => ({ ...old, draft: { ...old.draft, ...part } }));
  }
  const section = (key: number, part: Partial<Section>) => change({ sections: draft.sections.map((one) => (one.key === key ? { ...one, ...part } : one)) });
  const source = (key: number, part: Partial<Source>) => change({ sources: draft.sources.map((one) => (one.key === key ? { ...one, ...part } : one)) });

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

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (right !== "yes") return;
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
          <p className="mt-xs text-control text-ink-soft">Everyone can read it once you publish it. What you type stays in this tab until then.</p>
        </div>
        {lesson !== null || right !== "yes" || (authors.length === 1 && from) ? null : (
          <Field {...field("author")} label="Who it is from" value={from ? pageOf(from) ?? TERROIR : ""} onType={(value) => setNow((old) => ({ ...old, writeFor: value === TERROIR ? null : value }))}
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

        {lesson ? <Field {...field("note")} label="What you changed" hint="Everyone sees this. It tells people who finished the lesson what is new." value={draft.note} onType={(value) => change({ note: value })} /> : null}
        {right !== "yes" ? <p role="alert" className={`${styles.problem} text-control`}>{right === "no" ? `${lesson ? "You can’t change this lesson any more." : "You can’t write lessons any more."}${typed ? " Copy what you want to keep." : ""}` : "You can’t publish this right now."}</p>
          : problem ? <LearnProblemCard problem={problem} /> : null}
        {doubt ? <p role="alert" className="text-control text-risk-ink">{doubt}</p> : null}
        {refused && problems.size > 0 ? <p role="alert" className={`${styles.problem} text-control`}>This was not sent. Check the fields marked above.</p> : null}
        {typed && !kept ? <p role="alert" className="text-control text-risk-ink">{CANT_KEEP}</p> : away ? null : held}
        <div className="flex flex-wrap items-start gap-sm">
          {right !== "yes" ? null : <PressButton type="submit" tone={plain ? "secondary" : "primary"} busy={busy}>{lesson ? "Publish this version" : "Publish"}</PressButton>}
          {typed && !kept ? null : <PressButton disabled={busy} onClick={() => close(false)}>{typed ? "Close and keep my words" : "Close"}</PressButton>}
          {typed ? <AskFirst label="Throw away" question="Throw away what you typed here? You can’t undo this." yes="Throw it away" no="Keep it" busy={busy} onYes={() => close(true)} /> : null}
        </div>
      </form>
    </Own>
  );
}
const stay = () => false;
/** Terroir's own value in the list of authors, where the others have a page's id. */
const TERROIR = "terroir";
