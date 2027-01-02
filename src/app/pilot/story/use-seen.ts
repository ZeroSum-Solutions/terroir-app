"use client";

import { useEffect, useRef, type RefObject } from "react";

import { NEW_COUNT_MAX, type StoryEntry, type Watch } from "@/domains/pilot/story/port";

import { entryKey } from "./use-story";

/** A line that only slid past, or was pushed away while the page was loading, wasn't read. */
export const SEEN_AFTER_MS = 1_000;
/** The whole line, with room for how a browser rounds. */
const WHOLE = 0.99;
/** What a bar covers at the top and at the bottom of the screen, as the page itself says it for scrolling. */
function uncovered(): string {
  const { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(document.documentElement);
  const [top, bottom] = [scrollPaddingTop, scrollPaddingBottom].map((edge) => -parseFloat(edge) || 0);
  return `${top}px 0px ${bottom}px 0px`;
}

/**
 * Calls `onSeen` when the reader leaves the story, if every new entry of the whole wine had been on the screen by then. Not
 * sooner, because "Only new" and another vintage read the story again and must still find them new. An entry that stands far
 * down, on a page that isn't open or under another vintage keeps everything new. So does a count past its limit: then
 * nobody knows how many there are.
 */
export function useSeen(list: RefObject<HTMLElement | null>, rows: StoryEntry[] | null, watch: Watch | null, onSeen: (readTo: string) => void) {
  const seen = useRef(new Set<string>());
  /** Everything up to here was on the screen, so many entries, and nobody was told yet. */
  const due = useRef<{ readTo: string; count: number } | null>(null);
  const tell = useRef(onSeen);
  useEffect(() => { tell.current = onSeen; });

  useEffect(() => {
    if (!watch || watch.newCount === 0) { due.current = null; return; }
    // One that only came to light now, after a block or from a moderator, can have arrived before what was seen. The count tells it also where no entry is shown.
    const held = due.current;
    if (held && (watch.newCount > held.count || rows?.some((row) => row.isNew && row.arrivedAt <= held.readTo && !seen.current.has(entryKey(row))))) due.current = null;
    if (!rows || !list.current || watch.newCount >= NEW_COUNT_MAX || typeof IntersectionObserver === "undefined") return;
    const { newCount, readTo } = watch;
    // One that came after the first page was read isn't in the count, and the mark doesn't cover it.
    const fresh = rows.filter((row) => row.isNew && row.arrivedAt <= readTo).map(entryKey);
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const notice: IntersectionObserverCallback = (changes) => {
      for (const { intersectionRatio, target } of changes) {
        const key = (target as HTMLElement).dataset.new!;
        clearTimeout(timers.get(key));
        // `isIntersecting` is also true for a sliver, in the first word about each line.
        if (intersectionRatio >= WHOLE) timers.set(key, setTimeout(() => {
          if (turn()) return;
          seen.current.add(key);
          if (fresh.length >= newCount && fresh.every((one) => seen.current.has(one))) due.current = { readTo, count: newCount };
        }, SEEN_AFTER_MS));
      }
    };
    let observer: IntersectionObserver | null = null, rootMargin = "";
    // The line with the date, because a long entry may never fit on a phone.
    const lines = list.current.querySelectorAll("[data-new]");
    const stop = () => { observer?.disconnect(); timers.forEach(clearTimeout); };
    // The observer doesn't say that the tab was hidden. It tells of each line again once it is asked anew.
    const look = () => {
      stop();
      if (document.visibilityState === "hidden") return;
      rootMargin = uncovered();
      observer = new IntersectionObserver(notice, { threshold: WHOLE, rootMargin });
      for (const line of lines) observer.observe(line);
    };
    // A bar can come after the story, or go: nothing tells of it, so each line is asked again before it counts, and so is a screen that moves.
    const turn = () => {
      const hasChanged = uncovered() !== rootMargin;
      if (hasChanged) look();
      return hasChanged;
    };
    look();
    document.addEventListener("visibilitychange", look);
    for (const moves of ["resize", "scroll"]) window.addEventListener(moves, turn, { passive: true });
    return () => {
      document.removeEventListener("visibilitychange", look);
      for (const moves of ["resize", "scroll"]) window.removeEventListener(moves, turn);
      stop();
    };
  }, [list, rows, watch]);

  useEffect(() => {
    const leave = () => {
      const readTo = due.current?.readTo;
      due.current = null;
      if (readTo !== undefined) tell.current(readTo);
    };
    // A phone may close a page in the background without another word.
    const hide = () => { if (document.visibilityState === "hidden") leave(); };
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", hide);
      leave();
    };
  }, []);
}
