"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import type { LearnQuery, LearnRead } from "@/domains/pilot/learn/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { confirmAccount, recheckAccount, sessionCount } from "@/lib/pilot/page-account";

import { useSessionRevision } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { readLearn, type LearnProblem } from "./learn-api";

type Task = "all" | "more";
type Shown<Q extends LearnQuery> = { subject: string; check: number; accountId: string | null; body: LearnRead<Q["view"]> };
/** `pressed`: the person asked for it, so they go on at the words of it. */
type Trouble = LearnProblem & { subject: string; task: Task; pressed: boolean };
/** The row the person goes on at, once for each answer they asked for. */
type GoOn = { row: number };
type Paged = { rows: unknown[]; next: string | null };

/** What `ShowMore` needs of a list. */
export type ListRead = { more: boolean; task: Task | null; problem: Trouble | null; ask: (task: Task) => void };

const pagedOf = (body: unknown): Paged | null => (typeof body === "object" && body !== null && "next" in body ? body as Paged : null);

/** Someone is at the words of a `LearnProblemCard`, which go when it is tried again. */
const isAtProblem = () => document.activeElement?.hasAttribute("data-problem") ?? false;

/**
 * One read of Learn, for a visitor and for anyone signed in. A lesson is for everyone, so what is on screen stays while a
 * return to the tab asks again; `confirmed` is false meanwhile, and what is the reader's own is hidden then. Another person
 * starts it over. A list is read again as far down as it was open. After a refusal nothing of it stays. A panel on another
 * lane's page passes `panel`: that page is the one to ask for an age. A button is busy or gone when its answer comes, so `goOn`
 * and `problem.pressed` say where the person who pressed it goes on. An answer nobody pressed for says neither.
 */
export function useLearnRead<Q extends LearnQuery>(query: Q, { panel = false } = {}) {
  const router = useRouter();
  const session = useSessionRevision();
  const asked = JSON.stringify(query);
  const subject = `${session.changes} ${asked}`;
  const [shown, setShown] = useState<Shown<Q> | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [task, setTask] = useState<Task | null>("all");
  const latest = useRef<Shown<Q> | null>(null);
  const reading = useRef<AbortController | null>(null);
  const doubted = useRef(false);
  /** What the person pressed for, until it is answered. */
  const asking = useRef<Task | null>(null);
  /** What of that failed last. When it is tried again by itself while they are at its words, those go, so it counts as pressed for. */
  const failed = useRef<Task | null>(null);
  const [goOn, setGoOn] = useState<GoOn | null>(null);
  const check = session.checks;

  const read = useCallback(async (kind: Task): Promise<void> => {
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    const started = sessionCount();
    const before = latest.current?.subject === subject ? latest.current : null;
    const had = pagedOf(before?.body)?.rows.length ?? 0;
    if (isAtProblem()) asking.current ??= failed.current;
    setTask(kind);
    setTrouble(null);
    let next: Shown<Q> | null = kind === "more" ? before : null;
    try {
      for (;;) {
        const after = pagedOf(next?.body)?.next;
        const sent = await readLearn({ ...JSON.parse(asked) as Q, ...(after ? { after } : {}) }, stop.signal);
        // A session change counts at once, and stops this read only when the page draws again.
        if (stop.signal.aborted || started !== sessionCount()) return;
        if (!sent.ok) {
          // The sign-in ended, so the rest of the page asks again who is here. Once, or a page that keeps being refused would never stop.
          // Until then nothing goes: a form or an open list would, for someone who is still signed in.
          const ended = sent.code === "SETUP_AUTH_REQUIRED", rechecks = ended && !doubted.current;
          doubted.current = ended;
          if (rechecks) { recheckAccount(); return; }
          // The age page opens and comes back here.
          if (!panel && askForAge(sent.code, router)) return;
          if (sent.code !== "unknown") { latest.current = null; setShown(null); }
          reading.current = null;
          // A refusal of more of it is one of everything, because nothing stays.
          setTrouble({ ...sent, subject, task: sent.code === "unknown" ? kind : "all", pressed: asking.current !== null });
          failed.current = asking.current;
          asking.current = null;
          setTask(null);
          return;
        }
        // Someone else than before starts every screen over, through the session event.
        if (sent.accountId !== null && !confirmAccount(sent.accountId)) return;
        doubted.current = false;
        // Signed out since the page before: the marks on that one were someone's, so the list starts again.
        if (next && next.accountId !== sent.accountId) { next = null; continue; }
        const [old, page] = [pagedOf(next?.body), pagedOf(sent.body)];
        next = { subject, check, accountId: sent.accountId, body: old && page ? { ...sent.body, rows: [...old.rows, ...page.rows] } : sent.body };
        const all = pagedOf(next.body);
        if (!all?.next || kind === "more" || all.rows.length >= had) break;
      }
    } catch {
      // Stopped by a newer read, or because the page was left.
      return;
    }
    reading.current = null;
    latest.current = next;
    setShown(next);
    setTask(null);
    // A return to the tab may have read everything again before more of it came. Then they stay at the last row they had.
    if (asking.current !== null) setGoOn({ row: kind === "more" ? had : asking.current === "more" ? had - 1 : 0 });
    asking.current = null;
  }, [asked, subject, check, router, panel]);

  /** The newest read, also for a caller from before a return to the tab: an older one would not count as confirmed. */
  const newest = useRef(read);
  useEffect(() => { newest.current = read; }, [read]);
  const again = useCallback((kind: Task) => newest.current(kind), []);
  /** For a button. Trying a whole page again also has its other parts ask who is here. A panel tries by itself. */
  const ask = useCallback((kind: Task) => {
    asking.current = kind;
    if (kind === "all" && !panel) recheckAccount();
    else void again(kind);
  }, [again, panel]);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void read("all"); });
    return () => { left = true; reading.current?.abort(); reading.current = null; };
  }, [read]);

  /** Puts in what the server has just saved, for the person this was read for. A read on its way may not know it yet, so that one starts again. */
  const amend = useCallback((change: (body: LearnRead<Q["view"]>) => LearnRead<Q["view"]>) => {
    const old = latest.current;
    if (old?.subject !== subject) return;
    latest.current = { ...old, body: change(old.body) };
    setShown(latest.current);
    if (reading.current) void again("all");
  }, [subject, again]);

  const now = shown?.subject === subject ? shown : null;
  const problem = trouble?.subject === subject ? trouble : null;
  useRetryOnReconnect(problem?.code === "unknown", () => void again(problem?.task ?? "all"));
  return {
    /** Null until the first answer, and after a refusal. */ body: now?.body ?? null, accountId: now?.accountId ?? null,
    confirmed: now?.check === check, more: Boolean(pagedOf(now?.body)?.next), task, problem, ask, read: again, goOn, amend,
  };
}
