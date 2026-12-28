"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { focusIsFree } from "../../safety/free-focus";
import { useFocusKept } from "../use-focus-kept";

/** `newest` is the last message, on its way or arrived, or the heading where there is none. */
type Goal = "field" | "newest";

function find(page: HTMLElement | null, goal: Goal): HTMLElement | null {
  const last = (which: string) => [...page?.querySelectorAll<HTMLElement>(which) ?? []].at(-1) ?? null;
  return goal === "field" ? last("textarea") : last("[data-message], [data-outgoing]") ?? last("[data-heading]");
}

/**
 * Keeps somebody who uses the keyboard on the page of a chat. When what has the focus goes, they go on at the message that it was
 * in, or at the newest one. `around` belongs on the page itself, and `retry` on the button that stands there when it can't be read.
 */
export function useGoingOn() {
  const page = useRef<HTMLDivElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const [came, setCame] = useState<{ to: Goal; orRetry: boolean } | null>(null);
  useEffect(() => {
    if (came === null || !focusIsFree(null)) return;
    (came.orRetry && retry.current ? retry.current : find(page.current, came.to))?.focus({ preventScroll: true });
  }, [came]);
  const { around, asked } = useFocusKept(page, "[data-message], [data-outgoing]", (part) => (part?.isConnected ? part : find(page.current, "newest"))?.focus({ preventScroll: true }));

  return {
    page, around, retry,
    goOn: useCallback((to: Goal) => setCame({ to, orRetry: false }), []),
    /** For a press that needs an answer: goes on once that is there, or at `retry` when there was none. */
    goOnAfter: useCallback(async (answer: Promise<void>, to: Goal) => {
      await asked(answer);
      setCame({ to, orRetry: true });
    }, [asked]),
  };
}
