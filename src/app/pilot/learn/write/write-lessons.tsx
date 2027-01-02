"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { SECTION_ROW_SURFACE, SectionRow } from "@/components/terroir-ui/section-row";
import type { LearnRead } from "@/domains/pilot/learn/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { recheckAccount } from "@/lib/pilot/page-account";

import { readDraft } from "../../setup/setup-api";
import type { LearnProblem } from "../learn-api";
import { ByLine, goOnHere, LearnProblemCard, lessonHref, Own, ShowMore, useGoOn } from "../learn-parts";
import { dayOf, nameOf } from "../learn-words";
import styles from "../learn.module.css";
import { useLearnRead } from "../use-learn-read";
import { draftSlot } from "./lesson-draft";
import { LessonForm, type Published } from "./lesson-form";
import { HELD, heldLines, RemoveLesson, type RemovalStep } from "./write-parts";

type Row = LearnRead<"authoring">["rows"][number];
/** In one answer: whoever may still change a page's lesson writes for that page too, unless a moderator hides it. */
const isPageHidden = ({ author }: Row, authors: Row["author"][]) => author.kind === "producer" && authors.every((other) => other.kind === "terroir" || other.pageId !== author.pageId);
const keepsWords = (accountId: string | null) => accountId !== null && readDraft(accountId, draftSlot(null)) !== null;

/**
 * For people who may write lessons or take one away, and for someone who no longer may but left words here. Everybody else sees
 * nothing. `here` is who the page knows is here now, because a refusal names nobody. `plain` leaves the one red button to another
 * part of the page. `above`: what the page already says is wrong.
 */
export function WriteLessons({ here, plain, above }: { here: string | null; plain: boolean; above: LearnProblem["code"] | null }) {
  const list = useLearnRead({ view: "authoring" }, { panel: true });
  const { body, confirmed, problem, ask, amend } = list;
  const router = useRouter();
  const [open, setOpen] = useState(false);
  /** Whose form is open. It stays when they may not write any more, also when their account was turned off. */
  const [writer, setWriter] = useState<string | null>(null);
  /** Someone who may not write now, and has something here. They keep it while both reads ask again who is here. */
  const [stays, setStays] = useState<string | null>(null);
  /** The form was closed before it was clear whether its lesson is published. */
  const [unsure, setUnsure] = useState(false);
  const line = useRef<HTMLParagraphElement>(null);
  const [news, setNews] = useState("");
  /** The lesson whose removal got no clear answer. It can also leave the list because this person may not change it any more. */
  const [doubted, setDoubted] = useState<string | null>(null);
  const said = doubted !== null && body?.next === null && body.rows.every(({ lessonId }) => lessonId !== doubted) ? "That lesson isn’t in your list any more." : news;
  useEffect(() => { if (said) goOnHere(line.current, { far: true }); }, [said]);
  const rows = useGoOn<HTMLDivElement>(list.goOn);
  /** An open form takes the place of those, and its title is where they go on. */
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => { if (list.goOn) goOnHere(form.current?.querySelector("h2") ?? null, { far: true }); }, [list.goOn]);
  const id = useId();

  // They go on at what came, which nobody can do in a closed section.
  const [led, setLed] = useState(list.goOn);
  if (led !== list.goOn) { setLed(list.goOn); setOpen(true); }
  const card = problem?.task === "all" && problem.code !== above ? <LearnProblemCard plain={plain} problem={problem} onRetry={() => ask("all")} /> : null;
  const refused = problem !== null && problem.code !== "unknown";
  const nowStays = list.accountId !== null ? null : !refused || here === null ? stays : keepsWords(here) || news !== "" ? here : null;
  if (nowStays !== stays) setStays(nowStays);
  const accountId = list.accountId ?? writer ?? nowStays;
  // Someone who doesn't write need not know that this couldn't be read.
  if (accountId === null) return keepsWords(here) ? card : null;
  const { authors, rows: lessons } = body ?? { authors: [], rows: [] };
  const mayWrite = authors.length > 0, kept = keepsWords(accountId), shown = body === null ? here === accountId : confirmed;
  // After the last lesson is gone, the words that say so still need a place.
  if (!mayWrite && writer === null && lessons.length === 0 && !kept && said === "") return null;

  function write() {
    setNews("");
    setDoubted(null);
    setUnsure(false);
    setWriter(accountId);
  }
  function published({ lessonId }: Published) {
    // The form goes at once. Until the lesson is open, a second press would publish a second one.
    setWriter(null);
    setNews("Your lesson is published.");
    router.push(lessonHref(lessonId));
  }
  function closed(words: string, sent: boolean) {
    setWriter(null);
    setNews(words);
    setUnsure(sent);
    if (sent) recheckAccount();
  }
  function removal(about: string, step: RemovalStep) {
    // Asked once more, it still isn't known what came of the first time.
    setDoubted((old) => (step === "unsure" || (step === "asked" && old === about) ? about : null));
    setNews(step === "removed" ? "The lesson is removed." : "");
    if (step === "removed") amend((old) => ({ ...old, rows: old.rows.filter(({ lessonId }) => lessonId !== about) }));
  }

  // The form stands alone, because a section that can be folded would hide what came of sending it.
  if (writer !== null) {
    return (
      <>
        {card}
        <div ref={form}>
          <LessonForm accountId={writer} authors={authors} lesson={null} right={body === null ? "not_now" : mayWrite ? "yes" : "no"} shown={shown} failed={problem !== null} className={`${SECTION_ROW_SURFACE} p-md`}
            plain={plain} onPublished={published} onClose={closed} onStale={() => void list.read("all")} />
        </div>
      </>
    );
  }
  return (
    <>
      {card}
      <Own shown={shown} failed={problem !== null} held={heldLines(kept && HELD.words, unsure && HELD.published, doubted && HELD.removed)} className={SECTION_ROW_SURFACE}>
        <SectionRow label="Your lessons" hint={mayWrite ? `You write for ${new Intl.ListFormat("en").format(authors.map(nameOf))}.` : lessons.length > 0 ? "Lessons you can remove." : "What you wrote."}
          expanded={open} controls={id} onClick={() => setOpen(!open)} />
        <div id={id} hidden={!open} className="px-md pb-md">
          <div className="grid gap-md border-t border-rule pt-md">
            <p ref={line} role="status" tabIndex={-1} className="text-control text-ink-soft outline-none empty:hidden">{said}</p>
            <div ref={rows} className="grid gap-md empty:hidden">
              {mayWrite ? <PressButton tone={plain ? "secondary" : "primary"} className="justify-self-start" onClick={write}>{kept ? "Go on with your new lesson" : "Write a lesson"}</PressButton>
                : kept ? <PressButton className="justify-self-start" onClick={write}>See the lesson you were writing</PressButton> : null}
              {lessons.length > 0 ? (
                <ul>
                  {lessons.map((row) => <Mine key={row.lessonId} row={row} pageHidden={isPageHidden(row, authors)} accountId={accountId} onStep={(step) => removal(row.lessonId, step)} />)}
                </ul>
              ) : null}
            </div>
            <ShowMore list={list} words="Show earlier ones" />
          </div>
        </div>
      </Own>
    </>
  );
}

/** One that nobody can read now can't be opened, so it is removed from here. Its title says which one, unless a moderator hid the lesson itself. */
function Mine({ row: { lessonId, title, author, version, changedAt }, pageHidden, ...remove }: { row: Row; pageHidden: boolean; accountId: string; onStep: (step: RemovalStep) => void }) {
  const id = useId();
  const opens = title !== null && !pageHidden;
  return (
    <li className="border-t border-rule py-sm text-control first:border-t-0 first:pt-0">
      {opens ? <Link href={lessonHref(lessonId)} onClick={guarded(lessonHref(lessonId))} className={styles.source}><span dir="auto">{title}</span></Link>
        : title !== null ? <p id={`${id}-title`} className="[overflow-wrap:anywhere]"><span dir="auto">{title}</span></p>
          : <p>A moderator hid this lesson. All you can do is remove it.</p>}
      <p id={id} className="text-ink-soft"><ByLine author={author} />, version {version}, {dayOf(changedAt)}</p>
      {title !== null && pageHidden ? <p id={`${id}-why`} className="text-ink-soft">A moderator hid this producer’s page. The lesson comes back with it.</p> : null}
      {opens ? null : <div className="mt-xs"><RemoveLesson lessonId={lessonId} about={title === null ? id : `${id}-title ${id} ${id}-why`} {...remove} /></div>}
    </li>
  );
}
