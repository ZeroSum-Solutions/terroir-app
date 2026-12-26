"use client";

import { useCallback, useEffect, useRef, useState, type FocusEvent } from "react";

import { focusIsFree } from "../../safety/free-focus";

/** `newest` is the last message, on its way or arrived, or the heading where there is none. */
type Goal = "field" | "newest";

function find(page: HTMLElement | null, goal: Goal): HTMLElement | null {
  const last = (which: string) => [...page?.querySelectorAll<HTMLElement>(which) ?? []].at(-1) ?? null;
  return goal === "field" ? last("textarea") : last("[data-message], [data-outgoing]") ?? last("[data-heading]");
}

const placeOf = (control: Element) => ({ control, message: control.closest("[data-message], [data-outgoing]") });

/**
 * Keeps somebody who uses the keyboard on the page. What has the focus often goes with what it did, or with what a read brings:
 * then they go on at the message that it was in, or at the newest one. The focus moves only while nothing else has it. `around`
 * belongs on the page itself, and `retry` on the button that stands there when it can't be read.
 */
export function useGoingOn() {
  const page = useRef<HTMLDivElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const [came, setCame] = useState<{ to: Goal; orRetry: boolean } | null>(null);
  /** What has the focus, and the message that it is in. */
  const on = useRef<{ control: Element; message: Element | null } | null>(null);
  /** What the person asked for is on its way, and says itself where they go on. */
  const waits = useRef(false);

  useEffect(() => {
    if (came === null || !focusIsFree(null)) return;
    (came.orRetry && retry.current ? retry.current : find(page.current, came.to))?.focus({ preventScroll: true });
  }, [came]);
  // After each draw, because each can take away what has the focus. A button that is only busy is still there.
  useEffect(() => {
    if (on.current === null || on.current.control.isConnected || waits.current) return;
    // Nothing on it takes the focus while the account is checked. The page is drawn again after that.
    if (page.current?.closest("[inert]")) return;
    const { message } = on.current;
    // A sheet gives the focus back while the page is being drawn, and React says nothing of that.
    const active = document.activeElement;
    on.current = active !== null && page.current?.contains(active) ? placeOf(active) : null;
    if (focusIsFree(null)) (message instanceof HTMLElement && message.isConnected ? message : find(page.current, "newest"))?.focus({ preventScroll: true });
  });

  const around = {
    ref: page,
    onFocus: ({ target }: FocusEvent) => { on.current = placeOf(target); },
    // The person has let go of it. Another window takes nothing away from here, and neither does hiding the page while the account
    // is checked, or a button that is busy: the page goes on where it was. React says nothing of what it takes out itself.
    onBlur: ({ target }: FocusEvent) => { if (document.activeElement !== target && !target.closest("[inert]") && !target.matches(":disabled")) on.current = null; },
  };
  return {
    page, around, retry,
    goOn: useCallback((to: Goal) => setCame({ to, orRetry: false }), []),
    /** For a press that needs an answer: goes on once that is there, or at `retry` when there was none. */
    goOnAfter: useCallback(async (answer: Promise<void>, to: Goal) => {
      waits.current = true;
      await answer;
      waits.current = false;
      setCame({ to, orRetry: true });
    }, []),
  };
}
