"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { MarketQuery, MarketRead } from "@/domains/pilot/market/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { loadMarket, type Refused } from "./market-api";

export type PagedQuery = Extract<MarketQuery, { view: "browse" | "mine" | "enquiries" }>;
export type RowOf<Q extends PagedQuery> = MarketRead<Q["view"]>["rows"][number];
type Task = "all" | "more";
type Held<Row> = { rows: Row[]; next: string | null; pages: number };
export type MarketPages<Row> = {
  /** Null until the first read has answered, and after a refusal: this person may not read it now. */
  held: Held<Row> | null; task: Task | null; problem: { task: Task; refused: Refused } | null;
  /** Reads from the start again, as far as it was open, or the next page. */
  read: (task: Task) => Promise<void>;
};

/**
 * One list, page after page. `query` is its key: another wine or person needs another component. It is read again each time `check`
 * changes, and what is on screen stays until the new rows are all there.
 */
export function useMarketPages<Q extends PagedQuery>(query: Q, accountId: string, check: unknown): MarketPages<RowOf<Q>> {
  type Mine = Held<RowOf<Q>>;
  const [held, setHeld] = useState<Mine | null>(null);
  const [task, setTask] = useState<Task | null>("all");
  const [problem, setProblem] = useState<MarketPages<RowOf<Q>>["problem"]>(null);
  const shown = useRef<Mine | null>(null);
  const reading = useRef<{ stop: AbortController; task: Task } | null>(null);
  const wantsMore = useRef(false);
  const asked = useRef(false);
  const what = JSON.stringify(query);

  const read = useCallback(async (asks: Task) => {
    reading.current?.stop.abort();
    // The next page and a return to the tab can be asked for at once. Then everything is read again, and the next page with it.
    if (asks === "more") wantsMore.current = true;
    const kind = reading.current?.task === "all" ? "all" : asks;
    const stop = new AbortController();
    reading.current = { stop, task: kind };
    setTask(wantsMore.current ? "more" : kind);
    setProblem(null);
    const before = kind === "more" ? shown.current : null;
    const until = Math.max(1, shown.current?.pages ?? 1) + (wantsMore.current ? 1 : 0);
    let found = before;
    try {
      do {
        const sent = await loadMarket({ ...(JSON.parse(what) as Q), ...(found?.next && { after: found.next }) }, accountId, stop.signal);
        if (stop.signal.aborted) return;
        // Asks once more who is signed in when the answer puts that in doubt, and not for ever.
        const isDoubted = !sent.ok && (sent.code === ACCOUNT_CHANGED || sent.code === "SETUP_AUTH_REQUIRED");
        if (isDoubted && !asked.current) recheckAccount();
        asked.current = isDoubted;
        if (!sent.ok) {
          reading.current = null;
          if (sent.code !== "unknown") {
            wantsMore.current = false;
            setHeld(shown.current = null);
          }
          setProblem({ task: kind, refused: sent });
          return setTask(null);
        }
        const { rows, next } = sent.value as { rows: RowOf<Q>[]; next: string | null };
        found = { rows: [...(found?.rows ?? []), ...rows], next, pages: (found?.pages ?? 0) + 1 };
      } while (found.next !== null && found.pages < until);
    } catch {
      return; // Stopped by a newer read, or because the page is gone.
    }
    reading.current = null;
    wantsMore.current = false;
    setHeld(shown.current = found);
    setTask(null);
  }, [what, accountId]);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void read("all"); });
    return () => {
      left = true;
      reading.current?.stop.abort();
    };
  }, [read, check]);

  return { held, task, problem, read };
}
