"use client";

import { createContext, useCallback, useLayoutEffect, useRef, type MouseEvent } from "react";

const DOUBLE_TAP_MS = 400;

/**
 * For `onClickCapture`. For a moment after `change` gets another value a press does nothing, so the second half of a double
 * tap can't choose what has just come under the finger.
 */
export function useSettledPress(change: unknown) {
  const { moved, settledPress } = usePressGuard();
  // In the same moment as the change is drawn. A later effect leaves a slow phone long enough for the second tap.
  useLayoutEffect(() => { moved(); }, [moved, change]);
  return settledPress;
}

/** The same for several parts that move each other: each calls `moved`, in a layout effect, when it changes. */
export function usePressGuard() {
  const movedAt = useRef(0);
  const moved = useCallback(() => { movedAt.current = performance.now(); }, []);
  const settledPress = (event: MouseEvent) => {
    // `detail` is 0 for a press that came from the keyboard or a screen reader.
    if (event.detail === 0 || performance.now() - movedAt.current > DOUBLE_TAP_MS) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return { moved, settledPress };
}

/** `moved` of the guard around the page, for the lists on it. */
export const Moved = createContext<() => void>(() => undefined);
