"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";

import { focusIsFree } from "../people/use-focus-trail";
import { DOUBLE_TAP_MS } from "../safety/settled-press";
import type { Held } from "./held-screen";

/**
 * An open sheet takes every press, also one on the button that tries again. So the sheets go while that button is the way on,
 * and come back with the page. They aren't told: one that is still sending would open again at once, and one that has an answer
 * would drop it unread. Put the ref on the element around them, with `tabIndex={-1}`.
 */
export function useSheetsAside(held: Held | null): RefObject<HTMLDivElement | null> {
  const page = held === null ? "shown" : held.message === null ? "asking" : "stuck";
  const around = useRef<HTMLDivElement>(null), aside = useRef<HTMLDialogElement[]>([]);
  // In the same moment as the page is drawn. A later effect leaves a slow phone long enough for the second tap.
  useLayoutEffect(() => {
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
  useNoSecondTap(around, held !== null);
  return around;
}

/**
 * Somebody who taps a held page taps "Try again", and the page comes back under that finger. For a moment it takes no tap then,
 * on a sheet or beside it, because that is the second half of a double tap. It takes a press from a keyboard or a screen reader.
 */
function useNoSecondTap(around: RefObject<HTMLDivElement | null>, isHeld: boolean): void {
  const wasTapped = useRef(false);
  useLayoutEffect(() => {
    if (isHeld) {
      const note = (event: MouseEvent) => { if (event.detail !== 0) wasTapped.current = true; };
      document.addEventListener("click", note, true);
      return () => document.removeEventListener("click", note, true);
    }
    const part = around.current;
    if (!part) wasTapped.current = false;
    if (!part || !wasTapped.current) return;
    const settle = (event: MouseEvent) => {
      if (event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
    };
    part.addEventListener("click", settle, true);
    const stop = () => part.removeEventListener("click", settle, true);
    // Only then is the tap forgotten. A page that is held once more before that comes back under the same finger again.
    const settled = setTimeout(() => { wasTapped.current = false; stop(); }, DOUBLE_TAP_MS);
    return () => { clearTimeout(settled); stop(); };
  }, [around, isHeld]);
}
