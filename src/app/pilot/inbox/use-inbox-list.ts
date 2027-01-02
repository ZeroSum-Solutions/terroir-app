"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { InboxRead } from "@/domains/pilot/inbox/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { readInbox, type Refused } from "./inbox-api";
import { LIST_PACE, usePoll } from "./use-poll";

/** `page_chats` is the list of a producer's page, for its team. */
export type ListView = "chats" | "requests" | "notices" | "received" | "page_chats";
/** Which list. `pageId` goes with `page_chats` alone. */
export type WhichList = { view: Exclude<ListView, "page_chats">; pageId?: undefined } | { view: "page_chats"; pageId: string };
export type Row = InboxRead<ListView>["rows"][number];
export const rowId = (row: Row) => ("chatId" in row ? row.chatId : "noticeId" in row ? row.noticeId : row.messageId);
type Held = { rows: Row[]; next: string | null; pages: number; isHidden: boolean };
/** A page can be empty and still lead on, when all of it is hidden from the reader now. So many of them in a row are read for one press. */
const EMPTY_PAGES = 5;
/** `quiet` is a read that nobody asked for. */
type Task = "all" | "older" | "quiet";
export type InboxList = {
  /** Null until the first read has answered. */ rows: Row[] | null;
  /** A moderator hides the producer's page whose list it is. */ isHidden: boolean;
  more: boolean; task: Exclude<Task, "quiet"> | null; problem: (Refused & { task: Task }) | null;
  /** Reads the list again, or what comes after it, and answers with the first of the older rows. */ read: (task: "all" | "older") => Promise<Row | null>;
  /** Takes out what has just left this list. */ drop: (id: string) => void;
};

/**
 * Asks again who is signed in when a refusal puts that in doubt, once until something is answered another way. If the server
 * keeps naming the same person, the refusal stays on screen instead of a page that asks for ever.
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
 * The reader's chats, requests, notices or messages that are gone, or what people wrote to a page that they run. The list is read again from the start each time `check` changes and every few seconds after
 * that, as far down as it was open, and the old rows stay until the new ones are all there. After a refusal they go: this
 * person may not read them now. After no answer they stay, with the problem beside them. While `isHeld` says so, the rows stay
 * too: a sheet that is open on a row would go with the row, and what is typed in it too.
 */
export function useInboxList({ view, pageId }: WhichList, accountId: string, check: unknown, isHeld: () => boolean): InboxList {
  const [held, setHeld] = useState<Held | null>(null);
  const [task, setTask] = useState<InboxList["task"]>("all");
  const [problem, setProblem] = useState<InboxList["problem"]>(null);
  const shown = useRef<Held | null>(null);
  const reading = useRef<AbortController | null>(null);
  const recheck = useRecheckOnce();
  const holds = useRef(isHeld);
  useEffect(() => { holds.current = isHeld; });

  const keep = useCallback((next: Held | null) => { shown.current = next; setHeld(next); }, []);

  const read = useCallback(async (kind: Task): Promise<Row | null> => {
    // One that the person waits for is on its way already.
    if (kind === "quiet" && reading.current) return null;
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    if (kind !== "quiet") {
      setTask(kind);
      setProblem(null);
    }
    const before = kind === "older" ? shown.current : null;
    const until = kind === "older" ? (before?.pages ?? 0) + 1 : Math.max(1, shown.current?.pages ?? 1);
    let [rows, next, pages, empty]: [Row[], string | null, number, number] = [before?.rows ?? [], before?.next ?? null, before?.pages ?? 0, 0];
    let isHidden = false;
    try {
      do {
        const sent = await readInbox({ ...(view === "page_chats" ? { view, pageId: pageId! } : { view }), ...(next === null ? {} : { after: next }) }, accountId, stop.signal);
        if (stop.signal.aborted) return null;
        recheck(sent.ok ? null : sent.code);
        if (!sent.ok) {
          reading.current = null;
          if (sent.code !== "unknown") keep(null);
          // What the person asked for and didn't get stays said while nothing else is known.
          setProblem((said) => (kind === "quiet" && sent.code === "unknown" && said?.task === "older" ? said : { ...sent, task: kind }));
          setTask(null);
          return null;
        }
        // What moved up in between is on two pages, and belongs where it was read first.
        const known = new Set(rows.map(rowId)), added = sent.value.rows.filter((row: Row) => !known.has(rowId(row)));
        isHidden = "as" in sent.value && sent.value.as.hidden;
        [rows, next, pages, empty] = [[...rows, ...added], sent.value.next, pages + 1, added.length === 0 ? empty + 1 : 0];
      } while (next !== null && (pages < until || (empty > 0 && empty < EMPTY_PAGES)));
    } catch {
      // Stopped by a newer read, or because the list left the page.
      return null;
    }
    reading.current = null;
    // The next read has all of this.
    if (kind !== "older" && holds.current()) {
      setTask(null);
      return null;
    }
    keep({ rows, next, pages, isHidden });
    setTask(null);
    setProblem(null);
    return kind === "older" ? rows[before?.rows.length ?? 0] ?? null : null;
  }, [view, pageId, accountId, keep, recheck]);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void read("all"); });
    return () => {
      left = true;
      reading.current?.abort();
      reading.current = null;
    };
  }, [read, check]);
  usePoll(useCallback(() => read("quiet"), [read]), LIST_PACE);

  // A read on its way may still have the chat, so that one starts again. So does a list with nothing left of what it had read.
  const drop = useCallback((id: string) => {
    const now = shown.current;
    const rows = now?.rows.filter((row) => rowId(row) !== id) ?? [];
    if (now) keep({ ...now, rows });
    if (reading.current || (rows.length === 0 && now?.next)) void read("all");
  }, [keep, read]);

  return { rows: held?.rows ?? null, isHidden: held?.isHidden ?? false, more: held !== null && held.next !== null, task, problem, read, drop };
}
