import { useEffect, useRef, type FocusEvent } from "react";

import { focusIsFree } from "../safety/free-focus";

/**
 * For a part of a page whose rows and buttons come and go. When the one that had the focus last has gone, by an answer or with
 * a sheet that was opened from it, the person goes on at `home`, which stays. Give what this answers to the part's `onFocusCapture`.
 * A list in it (`ProducerList`) that waits for the answer to a press finds the place itself, and `home` is for when it has none.
 */
export function useFocusHome(home: () => HTMLElement | null | undefined) {
  const last = useRef<Element | null>(null), part = useRef<Element | null>(null);
  useEffect(() => {
    // A sheet that is still open has the focus, and the button that opened it is only missed once it closes.
    if (last.current === null || last.current.isConnected || document.activeElement?.closest("dialog")) return;
    // A part that went with the list waits for nothing. And nothing can have the focus while the page is held.
    if ((part.current?.isConnected && part.current.querySelector("[data-waits]")) || home()?.closest("[hidden]")) return;
    last.current = null;
    if (focusIsFree(null, home())) home()?.focus({ preventScroll: true });
  });
  return (event: FocusEvent) => {
    if (event.target.closest("dialog") === null) [last.current, part.current] = [event.target, event.currentTarget];
  };
}
