"use client";

import { useLayoutEffect, useRef, type MouseEvent } from "react";

const DOUBLE_TAP_MS = 400;

/**
 * For `onClickCapture`. For a moment after `change` gets another value a press does nothing, so the second half of a double
 * tap can't choose what has just come under the finger.
 */
export function useSettledPress(change: unknown) {
  const changedAt = useRef(0);
  // In the same moment as the change is drawn. A later effect leaves a slow phone long enough for the second tap.
  useLayoutEffect(() => { changedAt.current = performance.now(); }, [change]);
  return (event: MouseEvent) => {
    // `detail` is 0 for a press that came from the keyboard or a screen reader.
    if (event.detail === 0 || performance.now() - changedAt.current > DOUBLE_TAP_MS) return;
    event.preventDefault();
    event.stopPropagation();
  };
}
