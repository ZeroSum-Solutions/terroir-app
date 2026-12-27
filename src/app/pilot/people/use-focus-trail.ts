"use client";

import { useEffect, useRef, type FocusEvent } from "react";

/** True when a part no longer shows: taken away, or one that may take the focus and lost what was in it. The browser drops its focus. */
const isGone = (part: Element) => !part.isConnected || (part.getAttribute("tabindex") === "-1" && !part.hasChildNodes());
/** Nothing has the focus, or something that no longer shows. */
export const focusIsFree = () => document.activeElement === null || document.activeElement === document.body || isGone(document.activeElement);

/**
 * Keeps the focus near where it was when the part that had it goes away: a row, a question or a button. Without this it falls
 * to the top of the page. It goes to the nearest part around it that is still there, has something in it and may take the focus.
 * Put the handlers on an element with `tabIndex={-1}`, and a `tabIndex={-1}` on each part inside that may stand in. Call it
 * after the effects that move the focus themselves.
 */
export function useFocusTrail() {
  const trail = useRef<HTMLElement[]>([]);
  useEffect(() => {
    const [had, ...around] = trail.current;
    // Still there: only switched off for a moment, or hidden with the page, which gives it back.
    if (!had || !isGone(had) || !focusIsFree()) return;
    const near = around.filter((part) => !isGone(part));
    if (near.some((part) => part.closest("[hidden]"))) return;
    trail.current = [];
    near.find((part) => part.getAttribute("tabindex") === "-1")?.focus({ preventScroll: true });
  });
  return {
    onFocus: ({ target, currentTarget }: FocusEvent<HTMLElement>) => {
      const path: HTMLElement[] = [];
      for (let part: HTMLElement | null = target as HTMLElement; part; part = part === currentTarget ? null : part.parentElement) path.push(part);
      trail.current = path;
    },
    /** The person went somewhere else. Not so when the window lost the focus, or the part was hidden, switched off, emptied or taken away. */
    onBlur: ({ target }: FocusEvent<HTMLElement>) => {
      if (document.activeElement === target || isGone(target) || target.matches(":disabled") || target.closest("[hidden]")) return;
      trail.current = [];
    },
  };
}
