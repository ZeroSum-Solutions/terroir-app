"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import type { LessonAuthor } from "@/domains/pilot/learn/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { PRIMARY_LINK } from "../setup/setup-api";
import type { LearnProblem } from "./learn-api";
import styles from "./learn.module.css";
import type { ListRead } from "./use-learn-read";

export const LESSONS = "/pilot/learn";
export const lessonHref = (lessonId: string) => `${LESSONS}/lesson?id=${lessonId}`;

/** What a list says about a lesson, by `progressOf`. */
export const PROGRESS = { open: null, finished: "Finished", changed: "Changed since you finished it" } as const;

/** Who a lesson is by. A producer's is marked wherever it is named. */
export function ByLine({ author }: { author: LessonAuthor }) {
  if (author.kind === "terroir") return <>By Terroir</>;
  return <><span className={styles.mark}>From a producer</span> By <bdi>{author.name}</bdi></>;
}

/** Nobody chose where the focus is: a button lost it by being busy or gone, or a press in Safari gave it to something around that button. */
const focusIsFree = (place: Element) => document.activeElement === null || document.activeElement.contains(place);

/** For a list: the person goes on at one of its rows, or at what it says when it has none. Not when they have moved on meanwhile. */
export function goOnAt(list: Element | null, row: number) {
  if (list === null || !focusIsFree(list)) return;
  const rows = [...list.querySelectorAll("li")];
  (rows[row] ?? rows.at(-1) ?? list).querySelector<HTMLElement>("a, button, [tabindex]")?.focus({ preventScroll: true });
}

/** Goes on in a list after each answer the person asked for. */
export function useGoOn<T extends HTMLElement>(goOn: { row: number } | null) {
  const list = useRef<T>(null);
  useEffect(() => { if (goOn !== null) goOnAt(list.current, goOn.row); }, [goOn]);
  return list;
}

/** Back to this page after signing in. A plain link, because /login is a document-only entrance. */
export function SignIn({ className = SECONDARY_LINK }: { className?: string }) {
  return <a href={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} className={className}>Sign in</a>;
}

/** Where a person can put right what stopped them. */
const WAY_ON: Partial<Record<LearnProblem["code"], { href: string; words: string }>> = {
  PEOPLE_AGE_NEEDED: { href: "/pilot/people/me", words: "Confirm your age" },
  LEARN_NOT_FOUND: { href: LESSONS, words: "See all lessons" },
};

/**
 * Why nothing came, with the way on. Someone who pressed for it goes on at its words, which may be out of sight on a small screen.
 * Without `onRetry` there is nothing to try again.
 */
export function LearnProblemCard({ problem, onRetry }: { problem: LearnProblem & { pressed: boolean; card?: string }; onRetry?: () => void }) {
  const words = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!problem.pressed || words.current === null || !focusIsFree(words.current)) return;
    words.current.focus({ preventScroll: true });
    words.current.scrollIntoView?.({ block: "center" });
  }, [problem]);
  if (problem.code === "not_ready") return <p ref={words} tabIndex={-1} data-problem={problem.card} className="text-control text-ink-soft outline-none">{problem.words}</p>;
  const way = WAY_ON[problem.code];
  return (
    <div data-problem={problem.card} className="grid justify-items-start gap-md">
      <p ref={words} tabIndex={-1} role="alert" className={`${styles.problem} text-control outline-none`}>{problem.words}</p>
      {way ? <Link href={way.href} onClick={guarded(way.href)} className={PRIMARY_LINK}>{way.words}</Link>
        : problem.code === "SETUP_AUTH_REQUIRED" ? <SignIn className={PRIMARY_LINK} />
          : onRetry && problem.code !== "SETUP_ACTOR_DISABLED" ? <PressButton onClick={onRetry}>Try again</PressButton> : null}
    </div>
  );
}

/** Under a list: the button for the rest of it, or why that didn't come. */
export function ShowMore({ list: { more, task, problem, ask }, words }: { list: ListRead; words: string }) {
  const show = () => ask("more");
  if (problem?.task === "more") return <LearnProblemCard problem={problem} onRetry={show} />;
  // While all of it is read again, on a return to the tab, a disabled button would lose the focus.
  const waits = task === "all";
  return more ? <PressButton className="justify-self-start" busy={task === "more"} aria-disabled={waits || undefined} onClick={waits ? undefined : show}>{words}</PressButton> : null;
}
