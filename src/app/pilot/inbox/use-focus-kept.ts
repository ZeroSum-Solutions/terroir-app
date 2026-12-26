"use client";

import { useCallback, useEffect, useRef, type FocusEvent, type RefObject } from "react";

import { focusIsFree } from "../safety/free-focus";

/**
 * Keeps somebody who uses the keyboard on the page, because what has the focus can go with what it did, or with what a read
 * brings. `lost` is told after the draw that took it, while nothing else has the focus, with the part of the page that it was in:
 * the nearest element around it that `parts` matches, which may have gone too. `around` belongs on the page itself.
 */
export function useFocusKept<E extends HTMLElement>(page: RefObject<E | null>, parts: string, lost: (part: HTMLElement | null) => void) {
  const placeOf = (control: Element) => ({ control, part: control.closest<HTMLElement>(parts) });
  const on = useRef<ReturnType<typeof placeOf> | null>(null);
  /** How much of what the person asked for is on its way. */
  const waits = useRef(0);

  // After each draw, because each can take away what has the focus. A button that is only busy is still there.
  useEffect(() => {
    if (on.current === null || on.current.control.isConnected || waits.current > 0) return;
    // Nothing on it takes the focus while the account is checked. The page is drawn again after that.
    if (page.current?.closest("[inert]")) return;
    const { part } = on.current;
    // A sheet gives the focus back while the page is being drawn, and React says nothing of that.
    const active = document.activeElement;
    on.current = active !== null && page.current?.contains(active) ? placeOf(active) : null;
    if (focusIsFree(null)) lost(part);
  });

  const around = {
    ref: page,
    onFocus: ({ target }: FocusEvent) => { on.current = placeOf(target); },
    // The person has let go of it. Another window takes nothing away from here, and neither does hiding the page while the account
    // is checked, or a button that is busy: the page goes on where it was. React says nothing of what it takes out itself.
    onBlur: ({ target }: FocusEvent) => { if (document.activeElement !== target && !target.closest("[inert]") && !target.matches(":disabled")) on.current = null; },
  };
  return {
    around,
    /** For an answer that says itself where the person goes on: until it is there, nothing else does. */
    asked: useCallback(async <T,>(answer: Promise<T>): Promise<T> => {
      waits.current += 1;
      const got = await answer;
      waits.current -= 1;
      return got;
    }, []),
  };
}
