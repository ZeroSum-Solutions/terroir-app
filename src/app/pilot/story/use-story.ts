"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { StoryEntry, StoryRead } from "@/domains/pilot/story/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { readStory, type Refused } from "./story-api";

type Task = "first" | "older";
type Held = { about: string; rows: StoryEntry[]; next: string | null; watch: StoryRead<"story">["watch"] };
export const entryKey = ({ kind, id }: Pick<StoryEntry, "kind" | "id">) => `${kind} ${id}`;

/** One wine's story, a page at a time. Another vintage starts again from the top, and nothing of the one before is shown for it. */
export function useStory({ wineId, editionId, accountId }: { wineId: string; editionId: string | null; accountId: string | null }) {
  const about = `${wineId} ${editionId} ${accountId}`;
  const [held, setHeld] = useState<Held | null>(null);
  const [task, setTask] = useState<Task | null>("first");
  const [refused, setRefused] = useState<{ about: string; task: Task; why: Refused } | null>(null);
  const shown = useRef<Held | null>(null);
  const reading = useRef<AbortController | null>(null);
  const rechecked = useRef(false);

  /** Answers with the first of the older entries that it brought, or null when a newer read or leaving stopped it. */
  const read = useCallback(async (kind: Task): Promise<{ first: StoryEntry | null } | null> => {
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    const before = kind === "older" && shown.current?.about === about ? shown.current : null;
    setTask(kind);
    setRefused(null);
    const got = await readStory({ view: "story", wineId, editionId: editionId ?? undefined, after: before?.next ?? undefined }, accountId, stop.signal).catch(() => null);
    if (got === null || stop.signal.aborted) return null;
    setTask(null);
    if (!got.ok) {
      setRefused({ about, task: kind, why: got });
      // Asked once: if the server keeps naming somebody else, the words stay on screen instead of a page that asks for ever.
      if ((got.code === ACCOUNT_CHANGED || got.code === "SETUP_AUTH_REQUIRED") && !rechecked.current) {
        rechecked.current = true;
        recheckAccount();
      }
      if (got.code !== "unknown") { shown.current = null; setHeld(null); }
      return { first: null };
    }
    rechecked.current = false;
    // An entry whose own date was changed meanwhile can come a second time.
    const known = new Set(before?.rows.map(entryKey));
    const older = got.value.rows.filter((row) => !known.has(entryKey(row)));
    // What is new, and up to when, comes from the first page: it covers the whole wine.
    const next = { about, rows: [...(before?.rows ?? []), ...older], next: got.value.next, watch: before ? before.watch : got.value.watch };
    shown.current = next;
    setHeld(next);
    return { first: before && (older[0] ?? null) };
  }, [about, wineId, editionId, accountId]);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void read("first"); });
    return () => { left = true; reading.current?.abort(); };
  }, [read]);

  const now = held?.about === about ? held : null;
  const problem = refused?.about === about ? refused : null;
  return { rows: now?.rows ?? null, more: now !== null && now.next !== null, watch: now?.watch ?? null, task, problem, read };
}
