import { useEffect, useState, type RefObject } from "react";

import { focusIsFree } from "../safety/free-focus";

/** A sheet leaves the page when it is over, and not when the page only puts it aside or the browser closes it while it is sending. */
const over = (sheet: Element) => new Promise<void>((done) => {
  const watch = new MutationObserver(() => {
    if (sheet.isConnected) return;
    watch.disconnect();
    done();
  });
  watch.observe(document, { childList: true, subtree: true });
});

/**
 * Waits as long as an entry that isn't in `kept` has a sheet. A report belongs to its entry on the page, and what was
 * typed in it would go with that. The browser gives the focus back to the button in the entry, which goes next, so it moves
 * on to `next`. A read that was stopped takes nothing away.
 */
export async function sheetClosed(list: RefObject<HTMLElement | null>, kept: string[], next: RefObject<HTMLElement | null>, stopped?: AbortSignal): Promise<void> {
  for (;;) {
    const sheet = list.current?.querySelector("dialog");
    const entry = sheet?.closest<HTMLElement>("[data-entry]");
    if (!sheet || !entry || kept.includes(entry.dataset.entry!)) return;
    await over(sheet);
    if (stopped?.aborted) return;
    if (focusIsFree(entry, next.current)) next.current?.focus({ preventScroll: true });
  }
}

/** The vintage whose entries stand in the list. The browser's Back can choose another one behind an open sheet. That one waits until the sheet is closed. */
export function useShownVintage(chosen: string | null, list: RefObject<HTMLElement | null>, next: RefObject<HTMLElement | null>): string | null {
  const [shown, setShown] = useState(chosen);
  useEffect(() => {
    if (chosen === shown) return;
    const stop = new AbortController();
    void sheetClosed(list, [], next, stop.signal).then(() => { if (!stop.signal.aborted) setShown(chosen); });
    return () => stop.abort();
  }, [chosen, shown, list, next]);
  return shown;
}
