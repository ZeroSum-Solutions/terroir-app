import { useEffect, useState, type RefObject } from "react";

/**
 * Whether an answer may move the focus. It may when something in `place` has it, or something around `place`: the page itself,
 * because a pressed button loses it while it is busy, or what is around a pressed button, where Safari puts it.
 */
export function focusIsFree(place: Element | null): boolean {
  const active = document.activeElement ?? document.body;
  return place !== null && (place.contains(active) || active.contains(place));
}

/** The button that brings more lines goes, so the reader goes on at the first line that wasn't there before, or at `retry` when none came. */
export function useGoOn(list: RefObject<HTMLElement | null>, retry: RefObject<HTMLElement | null>, isReading: boolean): () => void {
  const [before, setBefore] = useState<ReadonlySet<Element> | null>(null);
  useEffect(() => {
    if (before === null || isReading) return;
    const lines = [...(list.current?.children ?? [])] as HTMLElement[];
    if (focusIsFree(list.current)) (lines.find((line) => !before.has(line)) ?? retry.current ?? lines.at(-1))?.focus({ preventScroll: true });
    queueMicrotask(() => setBefore(null));
  }, [list, retry, before, isReading]);
  return () => setBefore(new Set(list.current?.children));
}
