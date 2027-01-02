"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { StoryEntry, StoryRead } from "@/domains/pilot/story/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { useSessionRevision } from "../setup/setup-api";
import { wineAddress } from "../wines/wines-api";
import { openPages } from "./open-pages";
import { readStory, type Refused } from "./story-api";

type Task = "all" | "older";
type Held = { wine: string; about: string; rows: StoryEntry[]; next: string | null; pages: number; turn: number; watch: StoryRead<"story">["watch"] };
export const entryKey = ({ kind, id }: Pick<StoryEntry, "kind" | "id">) => `${kind} ${id}`;
/** An entry whose own date was changed between two pages can come twice. */
const joined = (rows: StoryEntry[], more: StoryEntry[]) => {
  const known = new Set(rows.map(entryKey));
  return [...rows, ...more.filter((row) => !known.has(entryKey(row)))];
};

/**
 * One wine's story, a page at a time. It starts from the top, or as far down as it was open when the reader left this place in
 * the browser's history. So does another vintage, and only what is new is always from the top. Nothing of what was there before
 * is shown for them. `all` reads it again as far down as it was open, and the old rows stay until then. `again`
 * does the same for whatever is chosen by then: `isBehind` says that this is still to come, and `isUnread` that what is here
 * is from before it. A return to the tab reads it again too, but not "Only new": what was marked as read by itself would go
 * from under the reader. Before an entry goes, `untilFree` is asked with the ones that stay.
 */
export function useStory({ wineId, editionId, onlyNew, accountId, untilFree }: {
  wineId: string; editionId: string | null; onlyNew: boolean; accountId: string | null; untilFree: (kept: string[], stopped: AbortSignal) => Promise<void>;
}) {
  const wine = `${wineId} ${accountId}`;
  const about = `${wine} ${editionId} ${onlyNew}`;
  const [held, setHeld] = useState<Held | null>(null);
  const [task, setTask] = useState<Task | null>("all");
  const [refused, setRefused] = useState<{ about: string; task: Task; why: Refused } | null>(null);
  const [turn, setTurn] = useState(0);
  const [settled, setSettled] = useState(0);
  const { checks } = useSessionRevision();
  const returns = onlyNew ? 0 : checks;
  const shown = useRef<Held | null>(null);
  const reading = useRef<AbortController | null>(null);
  const rechecked = useRef(false);
  /** How far down it was asked for: `again` can stop the read of the older entries. */
  const wanted = useRef<{ about: string; pages: number } | null>(null);

  /** Answers with the first of the older entries that it brought, or null when a newer read or leaving stopped it. */
  const read = useCallback(async (kind: Task): Promise<{ first: StoryEntry | null } | null> => {
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    const open = shown.current?.about === about ? shown.current : null;
    const pages = open?.pages ?? 1;
    const opened = openPages("story", wineAddress({ wineId, editionId }));
    const until = kind === "older" ? pages + 1 : Math.max(pages, wanted.current?.about === about ? wanted.current.pages : onlyNew ? 1 : opened.before());
    wanted.current = { about, pages: until };
    // Older entries don't follow what stood here before a command, or the watch would stay as it was then.
    let next: Held | null = kind === "older" && open?.turn === turn ? open : null;
    setTask(kind);
    setRefused(null);
    for (;;) {
      const got = await readStory({ view: "story", wineId, editionId: editionId ?? undefined, only: onlyNew ? "new" : undefined, after: next?.next ?? undefined }, accountId, stop.signal).catch(() => null);
      // Stopped by a newer read, or because the panel left the page.
      if (got === null || stop.signal.aborted) return null;
      if (!got.ok) {
        // The server asks a visitor for an age in this way, and a member in another. So whoever opened this signed in is signed out now.
        const isSomeoneElse = got.code === ACCOUNT_CHANGED || got.code === "SETUP_AUTH_REQUIRED" || (got.code === AGE_NEEDED && accountId !== null);
        // Nothing waits when someone else may be here now: what was typed is private to who was signed in.
        if (!isSomeoneElse && got.code !== "unknown") await untilFree([], stop.signal);
        if (stop.signal.aborted) return null;
        setTask(null);
        setSettled(turn);
        setRefused({ about, task: kind, why: got });
        // Asked once: if the server keeps naming somebody else, the words stay on screen instead of a page that asks for ever.
        if (isSomeoneElse && !rechecked.current) {
          rechecked.current = true;
          recheckAccount();
        }
        if (got.code !== "unknown") { shown.current = null; setHeld(null); }
        return { first: null };
      }
      // What is new, and up to when, comes from the first page: it covers the whole wine.
      next = { wine, about, rows: joined(next?.rows ?? [], got.value.rows), next: got.value.next, pages: (next?.pages ?? 0) + 1, turn, watch: next ? next.watch : got.value.watch };
      if (next.next === null || next.pages >= until) break;
      // Nothing stands here yet, so the reader doesn't wait for the last page to see the first.
      if (open === null) { shown.current = next; setHeld(next); }
    }
    await untilFree(next.rows.map(entryKey), stop.signal);
    if (stop.signal.aborted) return null;
    rechecked.current = false;
    if (!onlyNew) opened.keep(next.pages);
    shown.current = next;
    // Together with the rows: a button that waits for them comes back with its new words.
    setHeld(next);
    setTask(null);
    setSettled(turn);
    return { first: kind === "older" ? next.rows[open?.rows.length ?? 0] ?? null : null };
  }, [wine, about, wineId, editionId, onlyNew, accountId, turn, untilFree]);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void read("all"); });
    return () => { left = true; reading.current?.abort(); };
  }, [read, returns]);

  /** For a mark that is sent without reading again: nothing counts as new any more, and the entries on the page keep their label. */
  function markRead(readTo: string) {
    const open = shown.current;
    if (!open?.watch || open.watch.readTo !== readTo) return;
    shown.current = { ...open, watch: { ...open.watch, seenUntil: readTo, newCount: 0 } };
    setHeld(shown.current);
  }

  const now = held?.about === about ? held : null;
  const problem = refused?.about === about ? refused : null;
  // The watch is about the whole wine, so it stays while another vintage or only what is new is read.
  const known = held?.wine === wine ? held : null;
  return { rows: now?.rows ?? null, more: now !== null && now.next !== null, isKnown: known !== null, watch: known?.watch ?? null, task, problem, read, again: () => setTurn((before) => before + 1), markRead, isBehind: turn !== settled, isUnread: known !== null && known.turn !== turn };
}
