"use client";

import { useCallback, useRef } from "react";

import type { Show } from "./use-rows";

/**
 * An open sheet has what the reader typed, or tells what they did there. A new answer that took its row away would close it. So
 * while one is open in the element that gets `part`, the page stays as it is, and shows the newest answer of each kind once the
 * sheet is closed. An answer whose read was given up by then is left out: it may be from before a block.
 */
export function useBehindSheets() {
  const part = useRef<HTMLDivElement>(null);
  const waiting = useRef(new Map<string, () => void>()), heard = useRef<HTMLDialogElement | null>(null);
  const show: Show = useCallback((name, signal, apply) => {
    const sheet = part.current?.querySelector<HTMLDialogElement>("dialog[open]");
    waiting.current.delete(name);
    if (!sheet) { apply(); return; }
    waiting.current.set(name, () => { if (!signal.aborted) apply(); });
    if (heard.current === sheet) return;
    heard.current = sheet;
    sheet.addEventListener("close", () => {
      // One that is still sending opens again by itself.
      if (sheet.open) return;
      const all = [...waiting.current.values()];
      waiting.current.clear();
      for (const each of all) each();
    });
  }, []);
  return { part, show };
}
