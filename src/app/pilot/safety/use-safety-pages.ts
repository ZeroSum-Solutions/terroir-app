"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { SafetyRead } from "@/domains/pilot/safety/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { readSafety, type Refused } from "./safety-api";

export type OwnList = "blocks" | "mutes" | "reports" | "notices";
export type OwnRow<V extends OwnList> = SafetyRead<V>["rows"][number];
type Held<Row> = { rows: Row[]; next: string | null; pages: number };
type Task = "all" | "older";
export type SafetyPages<Row> = {
  /** Null until the first read has answered. */ rows: Row[] | null;
  more: boolean; task: Task | null; problem: { task: Task; words: string } | null;
  /** Reads the list again, or what comes after it, and answers with the first of the older rows. */ read: (task: Task) => Promise<Row | null>;
  /** Takes out a row that the server has just let go. */ drop: (gone: (row: Row) => boolean) => void;
};

/**
 * Asks again who is signed in when a read's refusal puts that in doubt, once until a read is answered another way. If the
 * server keeps naming the same person, the refusal stays on screen instead of a page that asks for ever.
 */
export function useRecheckOnce() {
  const asked = useRef(false);
  return useCallback((code: Refused["code"] | null) => {
    const doubted = code === ACCOUNT_CHANGED || code === "SETUP_AUTH_REQUIRED";
    if (doubted && !asked.current) recheckAccount();
    asked.current = doubted;
  }, []);
}

/**
 * One of a person's own lists. It is read again from the start each time `check` changes, as far down as it was open, and
 * the old rows stay until the new ones are all there. After a refusal they go: this person may not read them now.
 */
export function useSafetyPages<V extends OwnList>(view: V, accountId: string, check: unknown): SafetyPages<OwnRow<V>> {
  const [held, setHeld] = useState<Held<OwnRow<V>> | null>(null);
  const [task, setTask] = useState<Task | null>("all");
  const [problem, setProblem] = useState<{ task: Task; words: string } | null>(null);
  const shown = useRef<Held<OwnRow<V>> | null>(null);
  const reading = useRef<AbortController | null>(null);
  const recheck = useRecheckOnce();

  const keep = useCallback((next: Held<OwnRow<V>> | null) => { shown.current = next; setHeld(next); }, []);

  const read = useCallback(async (kind: Task): Promise<OwnRow<V> | null> => {
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    setTask(kind);
    setProblem(null);
    const before = kind === "older" ? shown.current : null;
    const until = kind === "older" ? (before?.pages ?? 0) + 1 : Math.max(1, shown.current?.pages ?? 1);
    let [rows, next, pages] = [before?.rows ?? [], before?.next ?? null, before?.pages ?? 0];
    try {
      do {
        const sent = await readSafety({ view, ...(next === null ? {} : { after: next }) }, accountId, stop.signal);
        if (stop.signal.aborted) return null;
        recheck(sent.ok ? null : sent.code);
        if (!sent.ok) {
          reading.current = null;
          if (sent.code !== "unknown") keep(null);
          setProblem({ task: kind, words: sent.words });
          setTask(null);
          return null;
        }
        const page = sent.value as { rows: OwnRow<V>[]; next: string | null };
        [rows, next, pages] = [[...rows, ...page.rows], page.next, pages + 1];
      } while (next !== null && pages < until);
    } catch {
      // Stopped by a newer read, or because the list left the page.
      return null;
    }
    reading.current = null;
    keep({ rows, next, pages });
    setTask(null);
    return kind === "older" ? rows[before?.rows.length ?? 0] ?? null : null;
  }, [view, accountId, keep, recheck]);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void read("all"); });
    return () => {
      left = true;
      reading.current?.abort();
      reading.current = null;
    };
  }, [read, check]);

  // A read on its way may still have the row, so that one starts again. So does a list with nothing left of what it had read.
  const drop = useCallback((gone: (row: OwnRow<V>) => boolean) => {
    const now = shown.current;
    const rows = now?.rows.filter((row) => !gone(row)) ?? [];
    if (now) keep({ ...now, rows });
    if (reading.current || (rows.length === 0 && now?.next)) void read("all");
  }, [keep, read]);

  return { rows: held?.rows ?? null, more: held !== null && held.next !== null, task, problem, read, drop };
}
