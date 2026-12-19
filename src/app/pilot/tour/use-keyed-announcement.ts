"use client";

import { useState } from "react";

/**
 * Text for a live region that changes only when `key` does. A panel keys it on
 * the user's own choices (a filter, a search, a pour size), so a stock change
 * confirmed elsewhere is announced once, by the Undo receipt, and not again by
 * every panel summary that happens to count it.
 *
 * When the summary's figures drift under the same key (a confirmed change or an
 * Undo), the region is emptied rather than left holding figures the screen no
 * longer shows. Emptying a polite region is not spoken, and it stays empty until
 * the key changes, so an Undo that restores the old figures is not spoken twice.
 */
export function useKeyedAnnouncement(key: string, text: string): string {
  const [said, setSaid] = useState({ key, text, stale: false });
  if (said.key !== key) {
    setSaid({ key, text, stale: false });
    return text;
  }
  if (!said.stale && said.text !== text) {
    setSaid({ ...said, stale: true });
    return "";
  }
  return said.stale ? "" : said.text;
}
