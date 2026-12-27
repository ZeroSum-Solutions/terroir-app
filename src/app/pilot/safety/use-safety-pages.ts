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
/** Names a row for good, wherever it stands in its list. */
export const rowKey = (row: RowOf<PagedView>) => ("item" in row ? `${row.item.kind} ${row.item.id}` : "memberId" in row ? row.memberId : "decisionId" in row ? row.decisionId : row.reportId);
type Held<Row, Value> = { asked: string; rows: Row[]; next: string | null; pages: number; value: Value; changed: boolean; stale: boolean; from: number };
type Task = "all" | "older";
/** How often one read of a case starts over because somebody decided on it in the meantime. */
const RESTARTS = 3;
const RESTLESS = { code: "unknown", words: "This case keeps changing, so we couldn’t load all of it. Try again in a moment." } as const;
export type SafetyPages<Row, Value = unknown> = {
  /** Null until the first read has answered. */ rows: Row[] | null;
  /** The newest answer as it came. */ value: Value | null;
  more: boolean; task: Task | null; problem: { task: Task; code: Refused["code"]; words: string } | null;
  /** Reads it again, or what comes after it, and answers with the first row that was not there before. */ read: (task: Task) => Promise<Row | null>;
  /** Only of a case: the server has another one now than the page shows. */ changed: boolean;
  /** It was to be read again, and no read has worked since. */ stale: boolean;
  /** The number of the read that brought what is on the page, and how many have begun so far. */ from: number; begun: () => number;
  /** Takes everything down, after another answer that this person may not read it any more. */ refuse: (refused: Pick<Refused, "code" | "words">) => void;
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

/** What a decision on a case depends on. Null for a list. */
export const stateOf = (value: object) => ("seen" in value ? JSON.stringify([value.seen, (value as SafetyRead<"case">).itemState, (value as SafetyRead<"case">).actions]) : null);

/**
 * One list, or the reports of one case. A list is read again from the start each time `check` changes, as far down as it was
 * open, and the old rows stay until the new ones are all there. After a refusal they go: this person may not read them now.
 * A case that is on the page stays as it is until the moderator asks for it again. A decision is sent with what the case
 * showed, and nobody has seen what came in while they were away. So `check` only asks whether it is still theirs to read,
 * and whether it has changed.
 */
export function useSafetyPages<V extends PagedView>(query: PagedQuery<V>, accountId: string, check: unknown): SafetyPages<RowOf<V>, SafetyRead<V>> {
  type Mine = Held<RowOf<V>, SafetyRead<V>>;
  const [held, setHeld] = useState<Mine | null>(null);
  const [task, setTask] = useState<Task | null>("all");
  const [problem, setProblem] = useState<SafetyPages<RowOf<V>>["problem"]>(null);
  const shown = useRef<Mine | null>(null);
  const reading = useRef<AbortController | null>(null);
  const reads = useRef(0);
  const looking = useRef<AbortController | null>(null);
  /** A look that had to wait for a read. */
  const missed = useRef(false);
  // A caller may write the query out on every draw.
  const asked = JSON.stringify(query);
  const recheck = useRecheckOnce();

  const keep = useCallback((next: Mine | null) => { shown.current = next; setHeld(next); }, []);

  const stopAll = useCallback(() => {
    reading.current?.abort();
    looking.current?.abort();
    reading.current = looking.current = null;
    missed.current = false;
  }, []);

  const refuse = useCallback(({ code, words }: Pick<Refused, "code" | "words">) => {
    stopAll();
    keep(null);
    setProblem({ task: "all", code, words });
    setTask(null);
  }, [keep, stopAll]);

  const look = useCallback(async () => {
    // What is being read now may have been answered before the person went away, so this comes after it.
    missed.current = reading.current !== null;
    if (missed.current) return;
    looking.current?.abort();
    const stop = new AbortController();
    looking.current = stop;
    const sent = await readSafety(JSON.parse(asked) as SafetyQuery, accountId, stop.signal).catch(() => null);
    if (sent === null || stop.signal.aborted) return;
    recheck(sent.ok ? null : sent.code);
    const now = shown.current;
    if (!sent.ok) {
      if (sent.code !== "unknown") refuse(sent);
      // Nobody could tell whether the case has changed, so it no longer counts as fresh.
      else if (now && stateOf(now.value) !== null) keep({ ...now, stale: true });
    } else if (now && stateOf(sent.value) !== stateOf(now.value)) keep({ ...now, changed: true });
  }, [asked, accountId, keep, recheck, refuse]);

  const read = useCallback(async (kind: Task): Promise<RowOf<V> | null> => {
    stopAll();
    const stop = new AbortController();
    reading.current = stop;
    const from = (reads.current += 1);
    setTask(kind);
    setProblem(null);
    const mine = shown.current?.asked === asked ? shown.current : null;
    const had = new Set(kind === "older" ? mine?.rows.map(rowKey) : []);
    // The reports of a case are read from the start each time, because a decision may have closed the ones above.
    const before = kind === "older" && !asked.includes('"item"') ? mine : null;
    const until = kind === "older" ? (mine?.pages ?? 0) + 1 : Math.max(1, mine?.pages ?? 1);
    let [rows, next, pages] = [before?.rows ?? [], before?.next ?? null, before?.pages ?? 0];
    const fail = (refused: Pick<Refused, "code" | "words">) => {
      if (refused.code !== "unknown") refuse(refused);
      else {
        reading.current = null;
        if (mine && kind === "all") keep({ ...mine, stale: true });
        setProblem({ task: kind, code: refused.code, words: refused.words });
        setTask(null);
        if (missed.current) void look();
      }
      return null;
    };
    let value: SafetyRead<V>, state: string | null = null, restarts = 0;
    try {
      for (;;) {
        const sent = await readSafety({ ...JSON.parse(asked), ...(next === null ? {} : { after: next }) } as SafetyQuery, accountId, stop.signal);
        if (stop.signal.aborted) return null;
        recheck(sent.ok ? null : sent.code);
        if (!sent.ok) return fail(sent);
        value = sent.value as SafetyRead<V>;
        const page = ("copies" in sent.value ? sent.value.reports : sent.value) as { rows: RowOf<V>[]; next: string | null };
        const now = "copies" in sent.value ? JSON.stringify([sent.value.seen.decisions, sent.value.seen.suspensions]) : null;
        if (state !== null && now !== state) {
          // The rows of the pages before would show reports as open that the decision has closed.
          if (restarts === RESTARTS) return fail(RESTLESS);
          [rows, next, pages, state, restarts] = [[], null, 0, null, restarts + 1];
          continue;
        }
        state = now;
        // A case that was closed and reported again has moved down, so it can come a second time.
        const come = new Set(page.rows.map(rowKey));
        [rows, next, pages] = [[...rows.filter((row) => !come.has(rowKey(row))), ...page.rows], page.next, pages + 1];
        if (next === null || pages >= until) break;
      }
    } catch {
      // Stopped by a newer read, or because the list left the page.
      return null;
    }
    reading.current = null;
    keep({ asked, rows, next, pages, value, changed: false, stale: false, from });
    setTask(null);
    if (missed.current) void look();
    return rows.find((row) => !had.has(rowKey(row))) ?? null;
  }, [asked, accountId, keep, look, recheck, refuse, stopAll]);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => {
      if (left) return;
      const now = shown.current;
      void (now?.asked === asked && stateOf(now.value) !== null ? look() : read("all"));
    });
    return () => { left = true; };
  }, [asked, read, look, check]);
  useEffect(() => stopAll, [read, stopAll]);

  // A read on its way may still have the row, so that one starts again. So does a list with nothing left of what it had read.
  const drop = useCallback((gone: (row: RowOf<V>) => boolean) => {
    const now = shown.current;
    const rows = now?.rows.filter((row) => !gone(row)) ?? [];
    if (now) keep({ ...now, rows });
    if (reading.current || (rows.length === 0 && now?.next)) void read("all");
  }, [keep, read]);

  const begun = useCallback(() => reads.current, []);
  // What was read for another query is not an answer to this one.
  const mine = held?.asked === asked ? held : null;
  return { rows: mine?.rows ?? null, value: mine?.value ?? null, more: mine !== null && mine.next !== null, task, problem, changed: mine?.changed === true, stale: mine?.stale === true, from: mine?.from ?? 0, begun, read, refuse, drop };
}
