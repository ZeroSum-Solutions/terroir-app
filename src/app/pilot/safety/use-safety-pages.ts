"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { ReportedItem, SafetyQuery, SafetyRead, SafetyView } from "@/domains/pilot/safety/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { readSafety, type Refused } from "./safety-api";

type PagedView = Exclude<SafetyView, "standing" | "relation">;
/** What `SafetyQuery` asks for a view, without `after`. */
type PagedQuery<V extends PagedView> = { view: V } & (V extends "desk" ? { state: "open" | "decided" } : V extends "case" ? { item: ReportedItem } : unknown);
/** A list is its own page. A case has pages of reports, and the rest of it comes with each. */
export type RowOf<V extends PagedView> = V extends "case" ? SafetyRead<"case">["reports"]["rows"][number]
  : SafetyRead<Exclude<V, "case">>["rows"][number];
type Held<Row, Value> = { rows: Row[]; next: string | null; pages: number; value: Value };
type Task = "all" | "older";
export type SafetyPages<Row, Value = unknown> = {
  /** Null until the first read has answered. */ rows: Row[] | null;
  /** The newest answer as it came. */ value: Value | null;
  more: boolean; task: Task | null; problem: { task: Task; code: Refused["code"]; words: string } | null;
  /** Reads it again, or what comes after it, and answers with the first of the new rows. */ read: (task: Task) => Promise<Row | null>;
  /** Takes out a row that the server has just let go. */ drop: (gone: (row: Row) => boolean) => void;
};

/**
 * One list, or the reports of one case. It is read again from the start each time `check` changes, as far down as it was
 * open, and the old rows stay until the new ones are all there.
 */
export function useSafetyPages<V extends PagedView>(query: PagedQuery<V>, accountId: string, check: unknown): SafetyPages<RowOf<V>, SafetyRead<V>> {
  type Mine = Held<RowOf<V>, SafetyRead<V>>;
  const [held, setHeld] = useState<Mine | null>(null);
  const [task, setTask] = useState<Task | null>("all");
  const [problem, setProblem] = useState<SafetyPages<RowOf<V>>["problem"]>(null);
  const shown = useRef<Mine | null>(null);
  const reading = useRef<AbortController | null>(null);
  // A caller may write the query out on every draw.
  const asked = JSON.stringify(query);

  const keep = useCallback((next: Mine | null) => { shown.current = next; setHeld(next); }, []);

  const read = useCallback(async (kind: Task): Promise<RowOf<V> | null> => {
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    setTask(kind);
    setProblem(null);
    const before = kind === "older" ? shown.current : null;
    const until = kind === "older" ? (before?.pages ?? 0) + 1 : Math.max(1, shown.current?.pages ?? 1);
    let [rows, next, pages] = [before?.rows ?? [], before?.next ?? null, before?.pages ?? 0];
    let value: SafetyRead<V>;
    try {
      do {
        const sent = await readSafety({ ...JSON.parse(asked), ...(next === null ? {} : { after: next }) } as SafetyQuery, accountId, stop.signal);
        if (stop.signal.aborted) return null;
        if (!sent.ok) {
          reading.current = null;
          setProblem({ task: kind, code: sent.code, words: sent.words });
          setTask(null);
          if (sent.code === ACCOUNT_CHANGED || sent.code === "SETUP_AUTH_REQUIRED") recheckAccount();
          return null;
        }
        value = sent.value as SafetyRead<V>;
        const page = ("copies" in sent.value ? sent.value.reports : sent.value) as { rows: RowOf<V>[]; next: string | null };
        [rows, next, pages] = [[...rows, ...page.rows], page.next, pages + 1];
      } while (next !== null && pages < until);
    } catch {
      // Stopped by a newer read, or because the list left the page.
      return null;
    }
    reading.current = null;
    keep({ rows, next, pages, value });
    setTask(null);
    return rows[before?.rows.length ?? 0] ?? null;
  }, [asked, accountId, keep]);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void read("all"); });
    return () => {
      left = true;
      reading.current?.abort();
    };
  }, [read, check]);

  // A read on its way may still have the row, so that one starts again.
  const drop = useCallback((gone: (row: RowOf<V>) => boolean) => {
    const now = shown.current;
    if (now) keep({ ...now, rows: now.rows.filter((row) => !gone(row)) });
    if (reading.current) void read("all");
  }, [keep, read]);

  return { rows: held?.rows ?? null, value: held?.value ?? null, more: held !== null && held.next !== null, task, problem, read, drop };
}
