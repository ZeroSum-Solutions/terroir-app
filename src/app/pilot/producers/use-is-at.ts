"use client";

import { useEffect, type RefObject } from "react";

/**
 * Tells whether somebody is at one part of the page: whether what they last moved to or pressed is in it. A field that loses
 * the focus to the list of files, to another window or to a page that is hidden for a moment is still where they are, and so is
 * one that keeps it while they move the scrollbar. While a button is down nothing is told, or the page could move under it and
 * the press would meet something else.
 */
export function useIsAt(part: RefObject<HTMLElement | null>, tell: (isAt: boolean) => void) {
  useEffect(() => {
    let pressed: boolean | null = null, timer: ReturnType<typeof setTimeout> | undefined;
    const has = (target: EventTarget | null) => target instanceof Node && part.current !== null && part.current.contains(target);
    const move = (event: FocusEvent) => { if (pressed === null) tell(has(event.target)); };
    const press = (event: MouseEvent) => { clearTimeout(timer); pressed = has(event.target); };
    // The click follows at once and may take away what was pressed.
    const release = () => {
      const wasIn = pressed;
      clearTimeout(timer);
      timer = setTimeout(() => { pressed = null; if (wasIn !== null) tell(wasIn || has(document.activeElement)); });
    };
    const stop = new AbortController(), { signal } = stop;
    document.addEventListener("focusin", move, { signal });
    document.addEventListener("mousedown", press, { signal });
    // Over a button that is off there is no mouseup, and after a drag there is neither of the two.
    for (const end of ["mouseup", "pointerup", "dragend"]) document.addEventListener(end, release, { signal });
    return () => { stop.abort(); clearTimeout(timer); };
  }, [part, tell]);
}
