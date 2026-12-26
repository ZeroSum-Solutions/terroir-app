"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { ReviewQuery, ReviewRead, ReviewView } from "@/domains/pilot/reviews/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { readReviews, UNKNOWN, type Refused } from "./reviews-api";

type Row<V extends ReviewView> = ReviewRead<V>["rows"][number];
type Held<V extends ReviewView> = { about: string; /** The newest answer: its totals and what is the reader's own are the latest. */ page: ReviewRead<V>; rows: Row<V>[]; pages: number };
type Task = "all" | "older";
export type ReviewPages<V extends ReviewView> = {
  /** Null until the first read of this very list has answered. */ page: ReviewRead<V> | null; rows: Row<V>[];
  more: boolean; task: Task | null; problem: { task: Task; refused: Refused } | null;
  /** Reads the list again, as far down as it was open, or what comes after it. */ read: (task: Task) => Promise<void>;
  /** Reads the list that is on screen by now. With `isChanged` the old answer is known to be out of date until that is done. */
  renew: (isChanged: boolean) => void; isOutdated: boolean;
};

/**
 * One list of the Reviews route. Another wine, vintage or person starts it over. The old rows stay while the same list is read
 * again, and go after a refusal: this reader may not see them now.
 */
export function useReviewPages<V extends ReviewView>(query: Omit<Extract<ReviewQuery, { view: V }>, "after">, accountId: string | null): ReviewPages<V> {
  const about = JSON.stringify(query);
  const [held, setHeld] = useState<Held<V> | null>(null);
  const [task, setTask] = useState<Task | null>("all");
  const [problem, setProblem] = useState<{ about: string; task: Task; refused: Refused } | null>(null);
  const shown = useRef<Held<V> | null>(null);
  const reading = useRef<AbortController | null>(null);
  const doubted = useRef(false);
  /** An answer named the account. One for a visitor after that means that the sign-in ended, and not that they never joined. */
  const named = useRef(false);
  const [outdated, setOutdated] = useState<Held<V> | null>(null);

  const read = useCallback(async (kind: Task) => {
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    setTask(kind);
    setProblem(null);
    const before = shown.current?.about === about ? shown.current : null;
    const until = kind === "older" ? (before?.pages ?? 0) + 1 : Math.max(1, before?.pages ?? 1);
    let now = kind === "older" ? before : null;
    try {
      do {
        const after = now?.page.next ?? null;
        const sent = await readReviews({ ...JSON.parse(about), ...(after === null ? {} : { after }) } as Extract<ReviewQuery, { view: V }>, accountId, stop.signal);
        if (stop.signal.aborted) return;
        if (!sent.ok) {
          // Asked again once who is signed in. If the server keeps saying the same, the page doesn't ask for ever.
          const inDoubt = sent.code === ACCOUNT_CHANGED || sent.code === "SETUP_AUTH_REQUIRED";
          if (inDoubt && !doubted.current) recheckAccount();
          doubted.current = inDoubt;
          if (sent.code !== UNKNOWN) { shown.current = null; setHeld(null); }
          setProblem({ about, task: kind, refused: sent });
          setTask(null);
          return;
        }
        const page = sent.value as ReviewRead<V>;
        if ("accountId" in page) {
          if (page.accountId === null && named.current) recheckAccount();
          named.current = page.accountId !== null;
        }
        now = { about, page, rows: [...(now?.rows ?? []), ...page.rows], pages: (now?.pages ?? 0) + 1 };
      } while (now.page.next !== null && now.pages < until);
    } catch {
      return; // stopped by a newer read, or because the list left the page
    }
    doubted.current = false;
    shown.current = now;
    setHeld(now);
    setTask(null);
  }, [about, accountId]);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void read("all"); });
    return () => { left = true; reading.current?.abort(); };
  }, [read]);

  // The answer to a command can come after the page went on to another vintage. That one is read then, not the one before it.
  const latest = useRef(read);
  useEffect(() => { latest.current = read; }, [read]);
  const renew = useCallback((isChanged: boolean) => {
    if (isChanged) setOutdated(shown.current);
    void latest.current("all");
  }, []);

  const mine = held?.about === about ? held : null;
  return { page: mine?.page ?? null, rows: mine?.rows ?? [], more: mine?.page.next != null, task, problem: problem?.about === about ? problem : null, read, renew, isOutdated: mine !== null && mine === outdated };
}
