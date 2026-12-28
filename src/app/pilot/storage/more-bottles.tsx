"use client";

import { useEffect, useRef, type MouseEvent, type RefObject } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { OFF } from "./cellar-only";
import type { BottlePages } from "./use-bottle-pages";

/**
 * The way to the next page of bottles, or to ask again. After a next page the focus goes to the first line of `list` that is new, or
 * to the last one if the page only made that longer. Otherwise the button that was pressed can be gone, and then `count` takes the
 * focus, the line that says how many there are, or the reason why there is no answer. It also has the focus while the answer is awaited.
 */
export function MoreBottles({ pages: { rows, next, loading, old, refused, more, retry }, count, list }: {
  pages: BottlePages; count: RefObject<HTMLElement | null>; list: RefObject<HTMLElement | null>;
}) {
  const pressed = useRef<{ button: HTMLElement; /** The lines that were there, if more will come after them. */ lines: Element[] } | null>(null);
  const reason = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!pressed.current) return;
    const { button, lines } = pressed.current;
    if (loading) {
      if (!button.isConnected && document.activeElement === document.body) count.current?.focus({ preventScroll: true });
      return;
    }
    pressed.current = null;
    const now = [...list.current?.children ?? []] as HTMLElement[];
    const line = reason.current || lines.length === 0 ? null : now.find((one) => !lines.includes(one)) ?? now.at(-1);
    const free = document.activeElement === document.body || document.activeElement === button || document.activeElement === count.current;
    // The list stays where it is, with what has just come in view.
    if (free && (line || !button.isConnected)) (line ?? reason.current ?? count.current)?.focus({ preventScroll: true });
  }, [loading, count, list]);
  const press = ({ currentTarget }: MouseEvent<HTMLElement>, ask: () => void) => {
    pressed.current = { button: currentTarget, lines: old ? [] : [...list.current?.children ?? []] };
    ask();
  };

  if (refused) {
    return (
      <div className="grid justify-items-start gap-sm">
        <p ref={reason} tabIndex={-1} role="alert" className="rounded-md bg-risk-wash p-sm text-control text-risk-ink outline-none">{refused.words}</p>
        <PressButton size="sm" onClick={(event) => press(event, retry)}>Try again</PressButton>
      </div>
    );
  }
  return rows !== null && next !== null ? <div><PressButton size="sm" aria-disabled={loading || undefined} className={OFF} onClick={(event) => press(event, more)}>{loading ? "Loading…" : "Show more"}</PressButton></div> : null;
}
