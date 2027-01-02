"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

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

/** Where the focus can go in a row. A row whose first button acts at once has words before it that can have the focus. */
const firstPlaceIn = (row: Element) => row.querySelector<HTMLElement>("a, button, [tabindex]");
/** For a list: the person goes on at one of its rows, or at what it says when it has none. Not when they have moved on meanwhile. */
export function goOnAt(list: Element | null, row: number) {
  if (list === null || !focusIsFree(list)) return;
  const rows = [...list.querySelectorAll("li")];
  firstPlaceIn(rows[row] ?? rows.at(-1) ?? list)?.focus({ preventScroll: true });
}

/** Goes on in a list after each answer the person asked for. */
export function useGoOn<T extends HTMLElement>(goOn: { row: number } | null) {
  const list = useRef<T>(null);
  useEffect(() => { if (goOn !== null) goOnAt(list.current, goOn.row); }, [goOn]);
  return list;
}

/** Lines that got the focus while the `Own` around them could not have it. */
const waiting = new WeakMap<Element, { line: HTMLElement; far: boolean }>();
/** The person who pressed goes on at the line that says what came of it, unless they have moved on. `far`: it can be out of sight on a small screen. */
export function goOnHere(line: HTMLElement | null, { far = false } = {}) {
  if (line === null || !focusIsFree(line)) return;
  const closed = line.closest("[inert]");
  if (closed) { waiting.set(closed, { line, far }); return; }
  line.focus({ preventScroll: true });
  if (far) line.scrollIntoView?.({ block: "center" });
}

/** Back to this page after signing in. A plain link, because /login is a document-only entrance. */
export function SignIn({ className = SECONDARY_LINK }: { className?: string }) {
  return <a href={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} className={className}>Sign in</a>;
}

/** Where a person can put right what stopped them. */
const WAY_ON: Partial<Record<LearnProblem["code"], { href: string; words: string }>> = {
  PEOPLE_AGE_NEEDED: { href: "/pilot/people/me", words: "Confirm your age" },
  PEOPLE_CONSENT_NEEDED: { href: "/pilot/people/me", words: "See the member terms" },
  PEOPLE_NOT_JOINED: { href: "/pilot/people/join", words: "Join" },
  LEARN_NOT_FOUND: { href: LESSONS, words: "See all lessons" },
};

/**
 * Why nothing came or was saved, with the way on. Someone who pressed for it goes on at its words. `onRetry` is for a read. Without
 * it, the button that was pressed is still there to press again. `plain` leaves the one red button to another part of the page.
 */
export function LearnProblemCard({ problem, words: other, plain = false, onRetry }: { problem: LearnProblem & { pressed: boolean; card?: string }; words?: string; plain?: boolean; onRetry?: () => void }) {
  const words = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (problem.pressed) goOnHere(words.current, { far: true }); }, [problem]);
  if (problem.code === "not_ready") return <p ref={words} tabIndex={-1} data-problem={problem.card} className="text-control text-ink-soft outline-none">{problem.words}</p>;
  const way = WAY_ON[problem.code];
  const look = plain || (problem.pressed && !onRetry) ? SECONDARY_LINK : PRIMARY_LINK;
  return (
    <div data-problem={problem.card} className="grid justify-items-start gap-md">
      <p ref={words} tabIndex={-1} role="alert" className={`${styles.problem} text-control outline-none`}>{other ?? problem.words}</p>
      {way ? <Link href={way.href} onClick={guarded(way.href)} className={look}>{way.words}</Link>
        : problem.code === "SETUP_AUTH_REQUIRED" ? <SignIn className={look} />
          : onRetry && problem.code !== "SETUP_ACTOR_DISABLED" ? <PressButton onClick={onRetry}>Try again</PressButton> : null}
    </div>
  );
}

/**
 * What is one reader's own. Nobody can read or use it while the server is asked again who is here. It keeps its place for that
 * moment, and leaves no hole once the asking `failed`. Then the focus goes to a line that waits for it, or back to where it was,
 * unless the person has moved it since. A place they had scrolled away from doesn't come back into view. When that place itself is
 * gone, the focus goes to its row, or to the title of the form around it. `held` stands in for what is this reader's own when it
 * is hidden that way: what someone typed is not lost, and what is not known yet still says so.
 */
export function Own({ shown, failed, held, className = "", children }: { shown: boolean; failed: boolean; held?: ReactNode; className?: string; children: ReactNode }) {
  const part = useRef<HTMLDivElement>(null);
  const before = useRef<{ place: HTMLElement; row: Element | null; seen: boolean } | null>(null);
  /** It took no place meanwhile, so the page has moved. */
  const wasGone = useRef(false);
  /** The place they were at is gone. Something new in here can ask for the focus first. */
  const placeGone = useRef<{ row: Element | null } | null>(null);
  const remember = useCallback(() => {
    const { activeElement } = document;
    if (!(activeElement instanceof HTMLElement) || !part.current?.contains(activeElement)) return;
    const { top, bottom } = activeElement.getBoundingClientRect();
    before.current = { place: activeElement, row: activeElement.closest("li"), seen: bottom >= 0 && top <= window.innerHeight };
  }, []);
  useEffect(() => {
    window.addEventListener("terroir:session-changed", remember);
    return () => window.removeEventListener("terroir:session-changed", remember);
  }, [remember]);
  useLayoutEffect(() => {
    if (!shown) {
      // It can also be asked for another reason than that event. The browser takes the focus away only after this.
      remember();
      if (failed) wasGone.current = true;
      return;
    }
    if (part.current === null) return;
    const next = waiting.get(part.current), last = before.current;
    waiting.delete(part.current);
    before.current = null;
    if (next?.line.isConnected) goOnHere(next.line, next);
    else if (last?.place.isConnected && focusIsFree(last.place)) last.place.focus({ preventScroll: !(wasGone.current && last.seen) });
    else if (last) placeGone.current = last;
    wasGone.current = false;
  }, [shown, failed, remember]);
  useEffect(() => {
    const gone = placeGone.current;
    placeGone.current = null;
    if (gone === null) return;
    goOnHere((gone.row?.isConnected ? firstPlaceIn(gone.row) : null) ?? part.current?.querySelector<HTMLElement>("h2[tabindex]") ?? null);
  }, [shown, failed]);
  return (
    <>
      {held && !shown && failed ? <div className="grid gap-xs text-control">{held}</div> : null}
      <div ref={part} className={`${className} empty:hidden ${shown ? "" : "invisible"}`} inert={!shown} hidden={!shown && failed}>{children}</div>
    </>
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
