"use client";

import { useEffect, useRef, type MouseEvent, type RefObject } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { BottlePages } from "./use-bottle-pages";

/**
 * The way to the next page of bottles, or to ask again. The button that was pressed can be gone when the answer comes. Then
 * `count` takes the focus, the line that says how many there are, or the reason why there is no answer.
 */
export function MoreBottles({ pages: { rows, next, loading, refused, more, retry }, count }: { pages: BottlePages; count: RefObject<HTMLElement | null> }) {
  const pressed = useRef<HTMLElement | null>(null);
  const reason = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const gone = !loading && pressed.current?.isConnected === false;
    if (!loading) pressed.current = null;
    // The list stays where it is, with what has just come in view.
    if (gone && document.activeElement === document.body) (reason.current ?? count.current)?.focus({ preventScroll: true });
  }, [loading, count]);
  const press = ({ currentTarget }: MouseEvent<HTMLElement>, ask: () => void) => { pressed.current = currentTarget; ask(); };

  if (refused) {
    return (
      <div className="grid justify-items-start gap-sm">
        <p ref={reason} tabIndex={-1} role="alert" className="rounded-md bg-risk-wash p-sm text-control text-risk-ink outline-none">{refused.words}</p>
        <PressButton size="sm" onClick={(event) => press(event, retry)}>Try again</PressButton>
      </div>
    );
  }
  return rows !== null && next !== null ? <div><PressButton size="sm" aria-disabled={loading} onClick={(event) => press(event, more)}>{loading ? "Loading…" : "Show more"}</PressButton></div> : null;
}
