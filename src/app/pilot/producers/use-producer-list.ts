"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { ProducerQuery, ProducerRead } from "@/domains/pilot/producers/port";
import { useSessionRevision } from "../setup/setup-api";
import { readProducers, type Refused } from "./producers-api";
import { useAnswerFor } from "./use-answer-for";

type ListView = "directory" | "wines" | "my_claims" | "my_invites" | "history" | "claims";
type Row<V extends ListView> = ProducerRead<V>["rows"][number];
type Task = "first" | "more";

type Held<V extends ListView> = { rows: Row<V>[]; next: string | null; /** How many answers the rows came in. */ pages: number; question: string };

/**
 * One list, a page at a time. Another question starts it again, and the old rows stay until the new ones are there. When the
 * same question is asked again, it is read as far down as it was open. A refusal takes the rows away: this reader may not see
 * them now. `mine` is for a list that only one person may read: their account, and a `check` that grows when something may
 * have changed, which reads the list again.
 */
export function useProducerList<V extends ListView>(query: Extract<ProducerQuery, { view: V }>, mine: { accountId: string; check: unknown } | null = null) {
  const { changes } = useSessionRevision();
  const answerFor = useAnswerFor(mine?.accountId ?? null), check = mine?.check;
  const [held, setHeld] = useState<Held<V> | null>(null);
  const [task, setTask] = useState<Task | null>("first");
  const [problem, setProblem] = useState<(Refused & { task: Task }) | null>(null);
  const reading = useRef<AbortController | null>(null);
  /** What is on screen, and how many pages of which question the reader asked for: a read that starts over goes that far. */
  const shown = useRef<Held<V> | null>(null), wanted = useRef({ question: "", pages: 1 });
  const question = JSON.stringify(query);

  const keep = useCallback((next: Held<V> | null) => { shown.current = next; setHeld(next); }, []);

  const read = useCallback(async (kind: Task) => {
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    setTask(kind);
    setProblem(null);
    const before = kind === "more" && shown.current?.question === question ? shown.current : null;
    if (wanted.current.question !== question) wanted.current = { question, pages: 1 };
    if (before) wanted.current.pages = before.pages + 1;
    let [rows, next, pages] = [before?.rows ?? [], before?.next ?? null, before?.pages ?? 0];
    try {
      do {
        const asked = { ...JSON.parse(question) as Extract<ProducerQuery, { view: V }>, ...(next === null ? {} : { after: next }) };
        const read = await readProducers(asked, stop.signal);
        if (stop.signal.aborted) return;
        const sent = answerFor(read);
        if (!sent.ok) {
          if (sent.code !== "unknown") keep(null);
          setProblem({ ...sent, task: kind });
          return setTask(null);
        }
        const page = sent.value as { rows: Row<V>[]; next: string | null };
        [rows, next, pages] = [[...rows, ...page.rows], page.next, pages + 1];
      } while (next !== null && pages < wanted.current.pages);
      keep({ rows, next, pages, question });
      setTask(null);
    } catch {
      // Stopped by a newer question, or because the list left the page.
    }
  }, [question, answerFor, keep]);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void read("first"); });
    return () => { left = true; reading.current?.abort(); };
  }, [read, changes, check]);

  return {
    /** Null until the first answer. */ rows: held?.rows ?? null,
    /** The rows answer an earlier question, while the new one is asked. */ old: held !== null && held.question !== question,
    more: held !== null && held.next !== null, task, problem,
    /** Both settle once the answer is on screen. */ readMore: () => read("more"), tryAgain: () => read(problem?.task ?? "first"),
  };
}
