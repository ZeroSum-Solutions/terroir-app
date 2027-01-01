import { useEffect, useState, type RefObject } from "react";

/**
 * Whether an answer may move the focus to `place`. It may while the focus is where it was at the press, or on something around
 * `place`: the page itself, because a pressed button loses it while it is busy, or what is around a pressed button, where Safari puts it.
 */
export function focusIsFree(place: Element | null, atPress: Element | null): boolean {
  const active = document.activeElement ?? document.body;
  return place !== null && (active === atPress || active.contains(place));
}

/** The button that brings more lines goes, so the reader goes on at the first line that wasn't there before, or at `retry` when none came. */
export function useGoOn(
  list: RefObject<HTMLElement | null>,
  retry: RefObject<HTMLElement | null>,
  isReading: boolean,
  options?: { fallback?: RefObject<HTMLElement | null>; scrollToNew?: boolean },
): () => void {
  const [before, setBefore] = useState<{ lines: ReadonlySet<Element>; focus: Element | null } | null>(null);
  const fallback = options?.fallback;
  const scrollToNew = options?.scrollToNew ?? false;
  useEffect(() => {
    if (before === null || isReading) return;
    const lines = [...(list.current?.children ?? [])] as HTMLElement[];
    const boundary = list.current ?? retry.current ?? fallback?.current ?? null;
    if (focusIsFree(boundary, before.focus)) {
      const firstNew = lines.find((line) => !before.lines.has(line));
      if (firstNew) {
        firstNew.focus({ preventScroll: !scrollToNew });
        if (scrollToNew) firstNew.scrollIntoView?.({ block: "nearest" });
      } else {
        (retry.current ?? lines.at(-1) ?? fallback?.current)?.focus({ preventScroll: true });
      }
    }
    queueMicrotask(() => setBefore(null));
  }, [list, retry, fallback, scrollToNew, before, isReading]);
  return () => setBefore({ lines: new Set(list.current?.children), focus: document.activeElement });
}
