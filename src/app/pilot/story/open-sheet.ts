import type { RefObject } from "react";

import { focusIsFree } from "../safety/free-focus";

/**
 * Waits as long as a sheet is open in an entry that isn't in `kept`. A report belongs to its entry on the page, and what was
 * typed in it would go with that. The browser gives the focus back to the button in the entry, which goes next, so it moves
 * on to `next`. A read that was stopped takes nothing away.
 */
export async function sheetClosed(list: RefObject<HTMLElement | null>, kept: string[], next: RefObject<HTMLElement | null>, stopped?: AbortSignal): Promise<void> {
  for (;;) {
    const sheet = list.current?.querySelector<HTMLDialogElement>("dialog[open]");
    const entry = sheet?.closest<HTMLElement>("[data-entry]");
    if (!sheet || !entry || kept.includes(entry.dataset.entry!)) return;
    await new Promise((done) => sheet.addEventListener("close", done, { once: true }));
    if (stopped?.aborted) return;
    // While it is sending it opens again at once. Then it isn't over.
    if (!sheet.open && focusIsFree(entry, next.current)) next.current?.focus({ preventScroll: true });
  }
}
