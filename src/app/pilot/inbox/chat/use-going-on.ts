"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import { focusIsFree } from "../../safety/free-focus";

/** `newest` is the newest message, or one on its way while there is no other, or the heading. */
type Goal = "field" | "newest";

/**
 * Takes the reader on from a button that went with what it did. The focus moves only while nothing else has it. `retry` is for a
 * button that stands there when something went wrong: it goes first.
 */
export function useGoingOn(page: RefObject<HTMLElement | null>) {
  const [came, setCame] = useState<{ to: Goal } | null>(null);
  const retry = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (came === null || !focusIsFree(null)) return;
    const last = (which: string) => [...page.current?.querySelectorAll<HTMLElement>(which) ?? []].at(-1);
    const place = came.to === "field" ? last("textarea") : last("[data-message]") ?? last("[data-outgoing]") ?? last("[data-heading]");
    (retry.current ?? place)?.focus({ preventScroll: true });
  }, [came, page]);
  return { retry, goOn: useCallback((to: Goal) => setCame({ to }), []) };
}
