"use client";

import { createContext, useCallback, useContext, useEffect, useId, useRef, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { ReportButton, type ReportButtonProps } from "../safety/report-button";
import { useLeaveGuardWithWords, useOnClear } from "../setup/setup-api";

/** What was typed on a page and not sent, and how it is kept while the page can't be shown. */

/**
 * How the page stands with who is signed in. `check` grows with every answer. `checking` is short, and `stuck` stays until the person
 * does something.
 */
export type PageState = { check: number; held: "no" | "checking" | "stuck" };
const Page = createContext<PageState>({ check: 0, held: "no" });
export const PageProvider = Page.Provider;
export const usePage = () => useContext(Page);
/** Gives the check up to which something that is said now stays: the next one while the page is hidden or in another tab, because nobody can see it yet. */
export function useStaysUntil(): () => number {
  const page = usePage(), now = useRef(page);
  useEffect(() => { now.current = page; });
  return useCallback(() => now.current.check + (now.current.held === "no" && document.visibilityState !== "hidden" ? 0 : 1), []);
}

const Cleared = createContext(0);
/** Runs when the person asks to drop what they typed while the page is hidden. A form empties its fields and stays, so a send on its way still gets its answer. */
export const useCleared = (clear: () => void) => useOnClear(useContext(Cleared), clear);
/** Grows with this page's own clearings and with those of the page around it. */
export function ClearedMore({ by, children }: { by: number; children: ReactNode }) {
  return <Cleared value={useContext(Cleared) + by}>{children}</Cleared>;
}
/** Reports an item. The note that was begun goes too when the person drops what they typed. */
export const ReportThis = (props: ReportButtonProps) => <ReportButton key={useContext(Cleared)} {...props} />;

export type Unsent = { words: string; /** It was sent, and no clear answer came yet. */ isUnsure: boolean };
export type Keep = (id: string, unsent: Unsent | null) => void;
/** Where forms leave their words, for when the page around them can't be read any more. `isAway`: it can't, so the page says why nobody leaves. */
const Keeping = createContext<{ keep: Keep; isAway: boolean }>({ keep: () => {}, isAway: false });
export const KeepingProvider = Keeping.Provider;
/** Whether nobody can see this place, until the person does something: the account can't be named, or the page around it can't be read. */
export function useIsUnseen(): boolean {
  const { held } = usePage(), { isAway } = useContext(Keeping);
  return held === "stuck" || isAway;
}

/**
 * Holds the page while `words` of a form aren't sent, or are on their way. Gives the line that says so when somebody wants to leave.
 * Null words: there is nothing to lose.
 */
export function useUnsent({ words, isUnsure = false, busy = false, leave }: { words: string | null; isUnsure?: boolean; busy?: boolean; /** What to do before leaving. */ leave: string }): ReactNode {
  const id = useId();
  const { keep, isAway } = useContext(Keeping);
  const isOpen = isUnsure || busy;
  useEffect(() => { keep(id, words === null ? null : { words, isUnsure: isOpen }); }, [keep, id, words, isOpen]);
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
  const held = useUnsent({ words, isUnsure, leave: HOLDS });
  useCleared(onDrop);
  return (
    <div className="grid justify-items-start gap-sm">
      <TypedWords says={says} words={words} />
      {held}
      <PressButton onClick={onDrop}>Drop what I typed</PressButton>
    </div>
  );
}
