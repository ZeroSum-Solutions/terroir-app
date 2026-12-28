"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { BottlesQuery, BottlesRead, BottlesView } from "@/domains/pilot/bottles/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { readBottles, type Refused } from "./bottles-api";

type Task = "all" | "more";
type Held<V extends BottlesView> = { /** The newest page: its bottle or its counts are the newest too. */ last: BottlesRead<V>; rows: BottlesRead<V>["rows"][number][]; pages: number; /** Which read it is from. */ turn: number };
export type BottlePages<V extends BottlesView> = {
  /** Null until the first read has answered, and after a refusal: this person may not read it now. */
  held: Held<V> | null; task: Task | null; problem: { task: Task; refused: Refused } | null;
  /** Reads from the start again, as far as it was open, or the next page. */
  read: (task: Task) => Promise<void>;
  /** The number of the read that began last. One with a higher number began after now. */
  begun: () => number;
};

/**
 * One view, page after page. `query` is its key: another bottle or wine needs another component. It is read again each time
 * `check` grows, and what is on screen stays until the new rows are all there.
 */
export function useBottlePages<Q extends BottlesQuery>(query: Q, accountId: string, check: number): BottlePages<Q["view"]> {
  type V = Q["view"];
  const [held, setHeld] = useState<Held<V> | null>(null);
  const [task, setTask] = useState<Task | null>("all");
  const [problem, setProblem] = useState<BottlePages<V>["problem"]>(null);
  const shown = useRef<Held<V> | null>(null);
  const reading = useRef<AbortController | null>(null);
  const asked = useRef(false);
  const turns = useRef(0);
  const what = JSON.stringify(query);

  const load = useCallback(async (kind: Task) => {
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    const turn = turns.current += 1;
    setTask(kind);
    setProblem(null);
    const before = kind === "more" ? shown.current : null;
    const until = kind === "more" ? (before?.pages ?? 0) + 1 : Math.max(1, shown.current?.pages ?? 1);
    let found = before;
    try {
      do {
        const sent = await readBottles({ ...(JSON.parse(what) as Q), ...(found?.last.next && { after: found.last.next }) }, accountId, stop.signal);
        if (stop.signal.aborted) return;
        // Asks once more who is signed in when the answer puts that in doubt, and not for ever.
        const doubted = !sent.ok && (sent.code === ACCOUNT_CHANGED || sent.code === "SETUP_AUTH_REQUIRED");
        const asking = doubted && !asked.current;
        if (asking) recheckAccount();
        if (!sent.ok) {
          asked.current = doubted;
          // There is no going on from the last page, so another try starts at the first one. What is on screen can stay.
          const lost = sent.code === "BOTTLES_REQUEST_INVALID";
          // The page is hidden while it asks, so what was typed on it can wait for the answer.
          if (sent.code !== "unknown" && !lost && !asking) setHeld(shown.current = null);
          // The answer raises `check`, and that reads again. So it is still on its way.
          if (asking) return;
          setProblem({ task: lost ? "all" : kind, refused: sent });
          setTask(null);
          return;
        }
        found = { last: sent.value, rows: [...(found?.rows ?? []), ...sent.value.rows], pages: (found?.pages ?? 0) + 1, turn };
      } while (found.last.next !== null && found.pages < until);
    } catch {
      return; // Stopped by a newer read, or because the page is gone.
    }
    asked.current = false;
    setHeld(shown.current = found);
    setTask(null);
  }, [what, accountId]);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void load("all"); });
    return () => {
      left = true;
      reading.current?.abort();
    };
  }, [load, check]);

  /** For the person's own press: the session can have ended since the last answer, so a refusal asks again who is here. */
  const read = useCallback((kind: Task) => {
    asked.current = false;
    return load(kind);
  }, [load]);

  const begun = useCallback(() => turns.current, []);
  return { held, task, problem, read, begun };
}
