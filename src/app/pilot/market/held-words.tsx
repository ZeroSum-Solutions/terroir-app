"use client";

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { Moved } from "../safety/settled-press";
import { useLeaveGuardWithWords, useOnClear } from "../setup/setup-api";

/** What was typed on a page and not sent, and how it is kept while the page can't be shown. */

/**
 * How the page stands with who is signed in. `check` grows with every answer, and `views` only with one that came while the page was in
 * sight: after any other the person still has to come back to it. `checking` is short, and `stuck` stays until the person does something.
 */
export type PageState = { check: number; views: number; held: "no" | "checking" | "stuck" };
const Page = createContext<PageState>({ check: 0, views: 0, held: "no" });
export const PageProvider = Page.Provider;
export const usePage = () => useContext(Page);
/** Whether the page isn't in another tab, or behind another app. */
export const isInSight = () => document.visibilityState !== "hidden";
/** Gives up to which of the `views` something that is said now stays: the next one when nobody can see it yet, or when who is signed in is asked again right after it. */
export function useStaysUntil(): (isAsked?: boolean) => number {
  const page = usePage(), now = useRef(page);
  useEffect(() => { now.current = page; });
  return useCallback((isAsked = false) => now.current.views + (!isAsked && now.current.held === "no" && isInSight() ? 0 : 1), []);
}

const Cleared = createContext(0);
/** How often the person dropped what they typed while the page was hidden. */
export const useClearings = () => useContext(Cleared);
/** Runs when the person asks to drop what they typed while the page is hidden. A form empties its fields and stays, so a send on its way still gets its answer. */
export const useCleared = (clear: () => void) => useOnClear(useClearings(), clear);
/** Grows with this page's own clearings and with those of the page around it. */
export function ClearedMore({ by, children }: { by: number; children: ReactNode }) {
  return <Cleared value={useClearings() + by}>{children}</Cleared>;
}

export type Unsent = { words: string; /** It was sent, and no clear answer came yet. */ isUnsure: boolean; /** What the page says above them, where that is more than that they weren't saved. */ says?: string };
export type Keep = (id: string, unsent: Unsent | null) => void;
/**
 * Where forms leave their words, for when the page around them can't be read any more. `isAway`: it can't, so the page says why nobody
 * leaves. `say` shows a sentence there, in the place of a form that went.
 */
const Keeping = createContext<{ keep: Keep; isAway: boolean; say: (words: string) => void }>({ keep: () => {}, isAway: false, say: () => {} });
export const KeepingProvider = Keeping.Provider;
/** Whether nobody can see this place, until the person does something: the account can't be named, or the page around it can't be read. */
export function useIsUnseen(): boolean {
  const { held } = usePage(), { isAway } = useContext(Keeping);
  return held === "stuck" || isAway;
}

/**
 * For a form that says by itself that something was sent. Should it go, or the page around it, before anybody can have read that, the page
 * says it in its place. Gives what to call with every change: whether that was sent just now. Of something sent in sight it says nothing.
 */
export function useSaidWhenGone(words: string): (wasSent: boolean) => void {
  const { isAway, say } = useContext(Keeping), { views } = usePage(), staysUntil = useStaysUntil();
  const [until, setUntil] = useState<number | null>(null);
  const isUnread = until !== null && views <= until, last = useRef(isUnread);
  useEffect(() => { last.current = isUnread; });
  // Other words can hold the page around it, and the form with them, for long.
  useEffect(() => { if (isAway && isUnread) say(words); }, [isAway, isUnread, say, words]);
  useEffect(() => () => { if (last.current) say(words); }, [say, words]);
  return (wasSent) => setUntil(wasSent && (isAway || staysUntil() > views) ? staysUntil() : null);
}

/**
 * Holds the page while `words` of a form aren't sent, or are on their way. Gives the line that says so when somebody wants to leave.
 * Null words: there is nothing to lose.
 */
export function useUnsent({ words, says, isUnsure = false, busy = false, leave }: { words: string | null; says?: string; isUnsure?: boolean; busy?: boolean; /** What to do before leaving. */ leave: string }): ReactNode {
  const id = useId();
  const { keep, isAway } = useContext(Keeping);
  const isOpen = isUnsure || busy;
  useEffect(() => { keep(id, words === null ? null : { words, says, isUnsure: isOpen }); }, [keep, id, words, says, isOpen]);
  useEffect(() => () => keep(id, null), [keep, id]);
  return useLeaveGuardWithWords(!isAway && (busy || words !== null), busy ? "This is being sent. Wait for the answer before you leave this page." : leave);
}

/** Words that somebody typed and that can't be sent from here now. They can still be read and copied. */
export function TypedWords({ says, words }: { says: string; words: string }) {
  return (
    <div className="grid gap-xs">
      <p className="text-control">{says}</p>
      <p className="whitespace-pre-line wrap-anywhere rounded-r-md border-l-4 border-edge bg-surface px-md py-sm text-control">{words}</p>
    </div>
  );
}

export const HOLDS = "This page still holds what you typed. Drop it before you leave.";
/** Typed words whose form is gone. They stay, and hold the page, until the person drops them. */
export function LeftOver({ says, words, isUnsure, onDrop }: { says: string; words: string; isUnsure?: boolean; onDrop: () => void }) {
  const held = useUnsent({ words, says, isUnsure, leave: HOLDS });
  // What stands below comes up under the finger.
  const moved = useContext(Moved);
  useCleared(onDrop);
  return (
    <div className="grid justify-items-start gap-sm">
      <TypedWords says={says} words={words} />
      {held}
      <PressButton onClick={() => { moved(); onDrop(); }}>Drop what I typed</PressButton>
    </div>
  );
}
