"use client";

import { useState } from "react";

/**
 * Text for a live region that changes only when `key` does. A panel keys it on
 * the user's own choices (a filter, a search, a pour size), so a stock change
 * confirmed elsewhere is announced once, by the Undo receipt, and not again by
 * every panel summary that happens to count it.
 */
export function useKeyedAnnouncement(key: string, text: string): string {
  const [said, setSaid] = useState({ key, text });
  if (said.key !== key) {
    setSaid({ key, text });
    return text;
  }
  return said.text;
}
