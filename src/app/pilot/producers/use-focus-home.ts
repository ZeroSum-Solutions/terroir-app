import { useEffect, useRef, type FocusEvent } from "react";

import { focusIsFree } from "../safety/free-focus";

/**
 * For a part of a page whose rows and buttons come and go. When the one that had the focus last has gone, by an answer or with
 * a sheet that was opened from it, the person goes on at `home`, which stays. Give what this answers to the part's `onFocusCapture`.
 */
export function useFocusHome(home: () => HTMLElement | null | undefined) {
  const last = useRef<Element | null>(null);
  useEffect(() => {
    // A sheet that is still open has the focus, and the button that opened it is only missed once it closes.
    if (last.current === null || last.current.isConnected || document.activeElement?.closest("dialog")) return;
    last.current = null;
    if (focusIsFree(null, home())) home()?.focus({ preventScroll: true });
  });
  return (event: FocusEvent) => {
    if (event.target.closest("dialog") === null) last.current = event.target;
  };
}
