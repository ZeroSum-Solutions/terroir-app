"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { focusIsFree } from "../../safety/free-focus";
import { useFocusKept } from "../use-focus-kept";

/** The last message, or the heading where there is none. */
function newestOn(page: HTMLElement | null): HTMLElement | null {
  const last = (which: string) => [...page?.querySelectorAll<HTMLElement>(which) ?? []].at(-1) ?? null;
  return last("[data-message]") ?? last("[data-heading]");
}

/**
 * Keeps somebody who uses the keyboard on the page of a chat. When what has the focus goes, they go on at the message that it was
 * in, or at the newest one. `around` belongs on the page itself, and `retry` on the button that stands there when it can't be read.
 */
export function useGoingOn() {
  const page = useRef<HTMLDivElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  /** Anew with each answer. */
  const [came, setCame] = useState<object | null>(null);
  useEffect(() => {
    if (came === null || !focusIsFree(null)) return;
    (retry.current ?? newestOn(page.current))?.focus({ preventScroll: true });
  }, [came]);
  const { around, asked } = useFocusKept(page, "[data-message]", (part) => (part?.isConnected ? part : newestOn(page.current))?.focus({ preventScroll: true }));

  return {
    page, around, retry,
    /** For a press that needs an answer: goes on at the newest message once that is there, or at `retry` when there was none. */
    goOnAfter: useCallback(async (answer: Promise<void>) => {
      await asked(answer);
      setCame({});
    }, [asked]),
  };
}
