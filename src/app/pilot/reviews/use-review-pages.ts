"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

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
  /** For the element that holds the rows. */ items: RefObject<HTMLUListElement | null>;
  /** Reads the list again, as far down as it was open, or what comes after it. */ read: (task: Task) => Promise<void>;
  /** Reads the list that is on screen by now. With `isChanged` the old answer is known to be out of date until that is done. */
  renew: (isChanged: boolean) => void; isOutdated: boolean;
};

/**
 * A sheet in the list is a report, perhaps half written, and would go with its row. It is there for as long as it is open, also
 * while it is sending or put aside, and it covers the list. Says whether there was one to wait for.
 */
async function sheetsClosed(items: HTMLElement | null): Promise<boolean> {
  if (!items?.querySelector("dialog")) return false;
  await new Promise<void>((done) => {
    const watch = new MutationObserver(() => {
      if (items.querySelector("dialog")) return;
      watch.disconnect();
      done();
    });
    watch.observe(items, { childList: true, subtree: true });
  });
  return true;
}

/**
 * One list of the Reviews route. Another wine, vintage or person starts it over. The old rows stay while the same list is read
 * again, and go after a refusal: this reader may not see them now. While a report is open on one of them, nothing changes yet.
 */
export function useReviewPages<V extends ReviewView>(query: Omit<Extract<ReviewQuery, { view: V }>, "after">, accountId: string | null): ReviewPages<V> {
  const about = JSON.stringify(query);
  const [held, setHeld] = useState<Held<V> | null>(null);
  const [task, setTask] = useState<Task | null>("all");
  const [problem, setProblem] = useState<{ about: string; task: Task; refused: Refused } | null>(null);
  const shown = useRef<Held<V> | null>(null);
  const reading = useRef<AbortController | null>(null);
  const items = useRef<HTMLUListElement>(null);
  /** The page was asked who is signed in. If the server keeps saying the same, it isn't asked for ever. */
  const doubted = useRef(false);
  /** An answer named the account. One for a visitor after that means that the sign-in ended, and not that they never joined. */
  const named = useRef(false), hasEnded = useRef(false);
  /** The answer to a command can come after the page went on to another vintage. That one is read then, not the one before it. */
  const latest = useRef<ReviewPages<V>["read"] | null>(null);
  const [outdated, setOutdated] = useState<Held<V> | null>(null);

  const read = useCallback(async (kind: Task) => {
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    setTask(kind);
    setProblem(null);
    const before = shown.current?.about === about ? shown.current : null;
    const until = kind === "older" ? (before?.pages ?? 0) + 1 : Math.max(1, before?.pages ?? 1);
    let now = kind === "older" ? before : null, refused: Refused | null = null;
    const doubt = (isInDoubt: boolean) => {
      if (isInDoubt && !doubted.current) recheckAccount();
      doubted.current = isInDoubt;
    };
    try {
      do {
        const after = now?.page.next ?? null;
        const sent = await readReviews({ ...JSON.parse(about), ...(after === null ? {} : { after }) } as Extract<ReviewQuery, { view: V }>, accountId, stop.signal);
        if (stop.signal.aborted) return;
        if (!sent.ok) { refused = sent; break; }
        const page = sent.value as ReviewRead<V>;
        if ("accountId" in page) {
          hasEnded.current = page.accountId === null && (named.current || hasEnded.current);
          named.current = page.accountId !== null;
        }
        now = { about, page, rows: [...(now?.rows ?? []), ...page.rows], pages: (now?.pages ?? 0) + 1 };
      } while (now.page.next !== null && now.pages < until);
    } catch {
      return; // stopped by a newer read, or because the list left the page
    }
    // For somebody else the page starts over at once: an open report isn't theirs. A sign-in that only ended can wait for it.
    const isOther = refused?.code === ACCOUNT_CHANGED;
    if (isOther) doubt(true);
    const hasWaited = await sheetsClosed(items.current);
    if (stop.signal.aborted) return;
    const isInDoubt = isOther || hasEnded.current || refused?.code === "SETUP_AUTH_REQUIRED";
    hasEnded.current = false;
    doubt(isInDoubt);
    // The same person may have signed in again behind the report.
    if (hasWaited && isInDoubt) return latest.current?.(kind);
    if (refused) {
      if (refused.code !== UNKNOWN) { shown.current = null; setHeld(null); }
      setProblem({ about, task: kind, refused });
    } else {
      shown.current = now;
      setHeld(now);
    }
    setTask(null);
  }, [about, accountId]);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void read("all"); });
    return () => { left = true; reading.current?.abort(); };
  }, [read]);

  useEffect(() => { latest.current = read; }, [read]);
  const renew = useCallback((isChanged: boolean) => {
    if (isChanged) setOutdated(shown.current);
    void latest.current?.("all");
  }, []);

  const mine = held?.about === about ? held : null;
  return { page: mine?.page ?? null, rows: mine?.rows ?? [], more: mine?.page.next != null, task, problem: problem?.about === about ? problem : null, items, read, renew, isOutdated: mine !== null && mine === outdated };
}
