"use client";

import { useEffect, useRef, type RefObject } from "react";

import { focusIsFree } from "../people/use-focus-trail";
import type { Held } from "./held-screen";

/**
 * An open sheet takes every press, also one on the button that tries again. So the sheets go while that button is the way on,
 * and come back with the page. They aren't told: one that is still sending would open again at once, and one that has an answer
 * would drop it unread. Put the ref on the element around them, with `tabIndex={-1}`.
 */
export function useSheetsAside(held: Held | null): RefObject<HTMLDivElement | null> {
  const page = held === null ? "shown" : held.message === null ? "asking" : "stuck";
  const around = useRef<HTMLDivElement>(null), aside = useRef<HTMLDialogElement[]>([]);
  useEffect(() => {
    const part = around.current;
    if (!part) return;
    if (page === "shown") {
      const back = aside.current.filter((sheet) => sheet.isConnected);
      aside.current = [];
      // The browser gives the focus back to this when the sheet closes. The button that opened it is forgotten.
      if (back.length > 0 && focusIsFree()) part.focus({ preventScroll: true });
      for (const sheet of back) sheet.showModal();
    }
    if (page !== "stuck") return;
    const open = [...part.querySelectorAll<HTMLDialogElement>("dialog[open]")];
    aside.current = [...aside.current, ...open];
    for (const sheet of open) {
      // The browser tells it with the next picture it draws. In a hidden tab that is when the person comes back.
      sheet.addEventListener("close", (event) => event.stopImmediatePropagation(), { capture: true, once: true });
      sheet.close();
    }
  }, [page]);
  return around;
}
