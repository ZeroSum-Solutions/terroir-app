"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { ReviewsCommand, ReviewsQuery, ReviewsRead } from "@/domains/pilot/reviews/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { recheckAccount } from "@/lib/pilot/page-account";
import type { Refused } from "../people/form-parts";
import { maybeDone, useKeyed, wordsAfter } from "../people/use-command";
import { useSessionRevision } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { READ_FAILED, readReviews, sendReviews } from "./reviews-api";

type Paged = Extract<ReviewsQuery, { view: "reviews" | "prices" | "person" }>;
type Body<Q extends Paged> = ReviewsRead<Q["view"]>;
type Task = "all" | "more";
/** The page around the panel says these itself, once: the age question, something that is gone, and a part of Terroir that isn't there yet. */
const SAID_BY_THE_PAGE = new Set<string>(["not_ready", AGE_NEEDED, "PEOPLE_AGE_NEEDED", "REVIEWS_WINE_NOT_FOUND", "REVIEWS_NOT_FOUND"]);
const SOMEONE_ELSE = new Set<string>([ACCOUNT_CHANGED, "SETUP_AUTH_REQUIRED"]);

/**
 * One list of reviews or prices with what stands above it. Another question or another person starts it over. A return to the tab
 * and `again` read it from the top, and what is on screen stays until then.
 */
export function useReviews<Q extends Paged>(query: Q, accountId: string | null) {
  const { checks, changes } = useSessionRevision();
  const asked = JSON.stringify(query), subject = `${changes} ${accountId} ${asked}`;
  const [held, setHeld] = useState<{ subject: string; body: Body<Q> } | null>(null);
  const [failed, setFailed] = useState<{ subject: string; task: Task; quiet: boolean; words: string } | null>(null);
  const [task, setTask] = useState<Task | null>("all");
  const shown = useRef<{ subject: string; body: Body<Q> } | null>(null);
  const reading = useRef<AbortController | null>(null);
  /** Asked once: if the server keeps naming somebody else, the page must not ask for ever. */
  const doubted = useRef(false);

  /** True when it was answered. Null when a newer read, or leaving, stopped it. */
  const read = useCallback(async (kind: Task): Promise<boolean | null> => {
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    const open = kind === "more" && shown.current?.subject === subject ? shown.current.body : null;
    setTask(kind);
    setFailed(null);
    const sent = await readReviews({ ...JSON.parse(asked) as Q, ...(open?.next ? { after: open.next } : {}) }, accountId, stop.signal);
    if (stop.signal.aborted) return null;
    setTask(null);
    if (!sent.ok) {
      const isRefused = sent.status > 0 && sent.status < 500 && sent.status !== 408 && sent.status !== 429, isOther = SOMEONE_ELSE.has(sent.code);
      if (isRefused) { shown.current = null; setHeld(null); }
      setFailed({ subject, task: kind, quiet: isOther || SAID_BY_THE_PAGE.has(sent.code), words: isRefused ? sent.message : READ_FAILED });
      if (isOther && !doubted.current) { doubted.current = true; recheckAccount(); }
      return false;
    }
    doubted.current = false;
    shown.current = { subject, body: open ? { ...sent.data, rows: [...open.rows, ...sent.data.rows] } as Body<Q> : sent.data };
    setHeld(shown.current);
    return true;
  }, [asked, subject, accountId]);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void read("all"); });
    return () => { left = true; reading.current?.abort(); };
  }, [read, checks]);

  const problem = failed?.subject === subject ? failed : null, body = held?.subject === subject ? held.body : null;
  /** Once something was shown the part stays on the page, also while another vintage is read, so words being typed in it stay. */
  const [hasShown, setHasShown] = useState(false);
  if (body !== null && !hasShown) setHasShown(true);
  const again = useCallback(() => read("all"), [read]);
  useRetryOnReconnect(problem !== null && !problem.quiet, () => void read(problem?.task ?? "all"));
  const isSilent = problem?.quiet === true;
  return { body, task, problem: isSilent ? null : problem, isShown: !isSilent && (hasShown || problem !== null), more: () => read("more"), again };
}
export type ReviewsList = Pick<ReturnType<typeof useReviews>, "task" | "problem" | "more" | "again">;

/** `maybe`: there was no clear answer, so it may have been done. */
export type Outcome = { ok: true } | ({ ok: false; maybe: boolean } & Refused);

/**
 * The commands of one part of the page, one at a time. A slot is one thing that can be done, such as deleting one price. Its key
 * stays until there is an answer, so the same press again never does it twice.
 */
export function useReviewsCommand(accountId: string) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [current, setCurrent] = useState<string | null>(null);
  const { sending, run } = useKeyed(accountId, recheckAccount);

  /** Null when there is nothing to say: it was not sent, or the answer is for someone who has left. */
  async function send(slot: string, command: ReviewsCommand): Promise<Outcome | null> {
    if (sending) return null;
    const earlier = open.has(slot);
    const sent = await run(slot, command, (operationKey) => { setCurrent(slot); return sendReviews(accountId, operationKey, command); });
    if (!sent) return null;
    const maybe = maybeDone(sent);
    if (sent.ok || maybe) setOpen((all) => new Set(maybe ? [...all, slot] : [...all].filter((one) => one !== slot)));
    return sent.ok ? { ok: true } : { ok: false, maybe, code: sent.code, message: wordsAfter(earlier, sent) };
  }
  return { send, busy: sending, sending: sending ? current : null };
}
export type ReviewsSender = ReturnType<typeof useReviewsCommand>;
