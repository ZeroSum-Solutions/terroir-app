"use client";

import { useEffect, useRef, type ReactNode } from "react";
import Link from "next/link";

import { PressButton } from "@/components/terroir-ui/press-button";
import { NEW_COUNT_MAX, type Watch } from "@/domains/pilot/story/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { focusIsFree } from "../safety/free-focus";
import { useSettledPress } from "../safety/settled-press";
import type { Refused } from "./story-api";
import styles from "./story.module.css";

/** Where a person can settle what the refusal is about. */
export const WAY_ON: Partial<Record<Refused["code"], { href: string; words: string }>> = {
  PEOPLE_NOT_JOINED: { href: "/pilot/people/join", words: "Join" },
  PEOPLE_AGE_NEEDED: { href: "/pilot/people/me", words: "Confirm your age" },
  STORY_WATCHES_FULL: { href: "/pilot/story", words: "Your watched wines" },
};

/** Why something was refused, with the way on if there is one. */
export function RefusedWords({ why }: { why: Refused }) {
  const wayOn = WAY_ON[why.code];
  return <p role="alert" className={styles.alert}>{why.words}{wayOn ? <> <Link href={wayOn.href} onClick={guarded(wayOn.href)} className={`${styles.link} focus-ring`}>{wayOn.words}</Link></> : null}</p>;
}

export const newWords = (count: number) => (count >= NEW_COUNT_MAX ? `${NEW_COUNT_MAX - 1}+ new` : `${count} new`);

export type WatchBarProps = {
  /** The panel's title. */ children: ReactNode; /** Not to a visitor, and not before the story was read. */ isOffered: boolean; /** About what is new. */ hasButtons: boolean;
  watch: Watch | null; /** The command on its way, if any. */ busy: "watch" | "unwatch" | "mark_read" | null; problem: Refused | null;
  onlyNew: boolean; onOnlyNew: (only: boolean) => void; onWatch: () => void; onUnwatch: () => void; onRead: () => void;
};

/** The head of the story: watching the wine, and what is new in it since this person last read its story. Only they see any of this. */
export function WatchBar({ children, isOffered, hasButtons, watch, busy, problem, onlyNew, onOnlyNew, onWatch, onUnwatch, onRead }: WatchBarProps) {
  const isSet = watch !== null;
  const toggle = useRef<HTMLButtonElement>(null);
  const isToggling = busy === "watch" || busy === "unwatch";
  const wasToggling = useRef(false);
  // The second half of a double tap doesn't take back what the first half did.
  const settledPress = useSettledPress(`${isSet} ${busy}`);
  // The button lost the focus while it was busy. It may have other words now, so the reader hears them.
  useEffect(() => {
    if (wasToggling.current && !isToggling && focusIsFree(toggle.current)) toggle.current?.focus({ preventScroll: true });
    wasToggling.current = isToggling;
  }, [isToggling]);
  return (
    <>
      <div className={styles.head}>
        {children}
        {isOffered ? <PressButton ref={toggle} busy={isToggling} disabled={busy !== null} onClickCapture={settledPress} onClick={isSet ? onUnwatch : onWatch}>{isSet ? "Stop watching" : "Watch this wine"}</PressButton> : null}
      </div>
      {isOffered ? (
        <p role="status" className={styles.quiet}>
          {watch === null ? "Watch it to see what is new each time you come back. Nobody else can see that you do."
            : watch.newCount === 0 ? "You’re watching this wine. Nothing is new since you last read its story."
            : `${newWords(watch.newCount)} since you last read its story, for all vintages.`}
        </p>
      ) : null}
      {hasButtons ? (
        <div className={styles.buttons}>
          <PressButton size="sm" aria-pressed={onlyNew} className="aria-pressed:[background:var(--t-mark)] aria-pressed:text-on-inverse" onClick={() => onOnlyNew(!onlyNew)}>Only new</PressButton>
          {watch && watch.newCount > 0 ? <PressButton size="sm" busy={busy === "mark_read"} disabled={busy !== null} onClick={onRead}>Mark all as read</PressButton> : null}
        </div>
      ) : null}
      {problem ? <RefusedWords why={problem} /> : null}
    </>
  );
}
