"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { allAnswered, readClubs, type Query, type Read, type Refused, type View } from "./clubs-api";

type Paged = { rows: unknown[]; next: string | null };
const isPaged = (value: object): value is Paged => "rows" in value;
/** Names a row for good. People who can't be named have no id, and never come twice. */
const keyOf = (row: unknown) => {
  const { noteId, pourId, eventId, event, clubId, person } = row as { noteId?: string; pourId?: string; eventId?: string; event?: { eventId: string }; clubId?: string; person?: { memberId?: string } };
  return noteId ?? pourId ?? eventId ?? event?.eventId ?? clubId ?? person?.memberId ?? null;
};
/** One page after another. A row that moved down in between comes once, where it stands now. */
function joined<T extends object>(before: T | null, page: T): T {
  if (before === null || !isPaged(before) || !isPaged(page)) return page;
  const come = new Set(page.rows.map(keyOf));
  return { ...page, rows: [...before.rows.filter((row) => keyOf(row) === null || !come.has(keyOf(row))), ...page.rows] };
}

/** When a read was asked for, among all the reads and commands of this tab. */
export type Mark = { time: number };
let times = 0;
export const nextTime = () => (times += 1);

type Held<V extends View> = { asked: string; value: Read<V>; pages: number; mark: Mark; /** The whole of it was read again since, without an answer. */ isOld?: boolean };
export type ReadProblem = Refused & { /** Only one page more is missing, and the rows before it still show. */ ofMore: boolean };
export type ClubsReading<V extends View> = {
  /** Null until the first answer. A list is all its pages so far. */ value: Read<V> | null;
  /** Another object after every read of the whole of it. One page more says nothing new of the rows before. */ mark: Mark | null;
  problem: ReadProblem | null; busy: boolean;
  /** Reads it again as far down as it was open, or one page more: then the rows before too, if the last read of them had no answer. */ read: (more?: "more") => Promise<void>;
};

/**
 * One read, again each time `check` changes. After no answer the old value stays beside the problem. After a refusal it goes:
 * this person may not see it now. Who is signed in is asked again when a read puts that in doubt, once until one is answered.
 */
export function useClubsRead<V extends View>(query: Extract<Query, { view: V }>, accountId: string | null, check: unknown): ClubsReading<V> {
  const [held, setHeld] = useState<Held<V> | null>(null);
  const [problem, setProblem] = useState<ReadProblem | null>(null);
  const [busy, setBusy] = useState(true);
  const shown = useRef<Held<V> | null>(null), reading = useRef<AbortController | null>(null), doubted = useRef(false), isGone = useRef(false);
  // A caller may write the query out on every draw.
  const asked = JSON.stringify(query);

  const read = useCallback(async (more?: "more") => {
    // A command can end after its page went.
    if (isGone.current) return;
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    setBusy(true);
    setProblem(null);
    const mine = shown.current?.asked === asked ? shown.current : null, before = more && mine && !mine.isOld ? mine : null;
    let [value, pages] = before ? [before.value as Read<V> | null, before.pages] : [null, 0];
    const mark = before ? before.mark : { time: nextTime() }, until = (mine?.pages ?? 1) + (more ? 1 : 0);
    let keep: Held<V> | null = null, refusal: Refused | null = null;
    try {
      while (pages < until) {
        const after: string | null = value && isPaged(value) ? value.next : null;
        const sent = await readClubs({ ...JSON.parse(asked), ...(after === null ? {} : { after }) } as Extract<Query, { view: V }>, accountId, stop.signal);
        if (stop.signal.aborted) return;
        if (!sent.ok) { refusal = sent; break; }
        value = joined(value, sent.value as Read<V>);
        pages += 1;
        keep = { asked, value: value!, pages, mark };
        if (!isPaged(value!) || value.next === null) break;
      }
    } catch {
      // Stopped by a newer read, or because the page went.
      return;
    }
    reading.current = null;
    const isDoubt = refusal?.code === ACCOUNT_CHANGED || refusal?.code === "SETUP_AUTH_REQUIRED";
    if (isDoubt && !doubted.current) recheckAccount();
    doubted.current = isDoubt;
    const isUnknown = refusal?.code === "unknown";
    if (!isUnknown) {
      shown.current = refusal ? null : keep;
      setHeld(shown.current);
    } else if (!before && mine) shown.current = { ...mine, isOld: true };
    setProblem(refusal && { ...refusal, ofMore: isUnknown && before !== null });
    setBusy(false);
  }, [asked, accountId]);

  useEffect(() => {
    isGone.current = false;
    return () => { isGone.current = true; };
  }, []);
  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void read(); });
    return () => {
      left = true;
      reading.current?.abort();
    };
  }, [read, check]);

  // A page that has gone may have sent something that changes what this one shows.
  useEffect(() => {
    let left = false;
    void allAnswered()?.then(() => { if (!left) void read(); });
    return () => { left = true; };
  }, [read]);

  // What was read for another query is not an answer to this one.
  const now = held?.asked === asked ? held : null;
  return { value: now?.value ?? null, mark: now?.mark ?? null, problem, busy, read };
}
