"use client";

import { useEffect, useState } from "react";

import type { StorageQuery, StorageRead } from "@/domains/pilot/storage/port";

import { readStorage, type Refused } from "./storage-api";
import { useDoubt, type Cellar } from "./use-storage";

type Found = StorageRead<"find">["rows"][number];
type FirstPage<Q> = Q extends unknown ? Omit<Q, "after"> : never;
type BottleQuery = Extract<StorageQuery, { view: "find" | "loose" }>;

/**
 * Bottles page after page: the loose ones for a unit, or all that match a search. Another query, or another check of the account,
 * starts at the first page. The old rows stay until that one arrives, unless they answer another query. A bottle whose year was
 * corrected between two pages can come twice, and then the last row counts. `old` is true while the rows are from before the last check, or from
 * before the person looked for something else and came back to this.
 * A clear refusal takes the rows away, as it does in `useStorageRead`.
 */
export function useBottlePages(query: FirstPage<BottleQuery>, { accountId, check }: Cellar) {
  type Held = { asked: string; turn: object; rows: Found[] | null; next: string | null; refused: Refused | null; /** The `run` that the first page is from. */ from: number | null };
  const asked = JSON.stringify(query);
  const [held, setHeld] = useState<Held | null>(null);
  /** A new object for every page to ask for. The `run` goes up when the first page has to come again. */
  const [turn, setTurn] = useState<{ asked: string; check: number; run: number; after: string | null }>({ asked, check, run: 0, after: null });
  if (turn.asked !== asked || turn.check !== check) setTurn({ asked, check, run: turn.run + 1, after: null });
  const doubt = useDoubt();

  useEffect(() => {
    const stop = new AbortController();
    const page = { ...JSON.parse(turn.asked), ...(turn.after === null ? {} : { after: turn.after }) } as BottleQuery;
    void readStorage(page, accountId, stop.signal).then((sent) => {
      if (stop.signal.aborted) return;
      setHeld((last) => {
        const none = { rows: null, next: null, from: null };
        const before = last?.asked === turn.asked && (sent.ok || sent.code === "unknown") ? last : none;
        if (!sent.ok) return { asked: turn.asked, turn, rows: before.rows, next: before.next, refused: sent, from: before.from };
        const came = new Set(sent.value.rows.map(({ bottle }) => bottle.bottleId));
        const rows = turn.after === null ? sent.value.rows : [...(before.rows ?? []).filter(({ bottle }) => !came.has(bottle.bottleId)), ...sent.value.rows];
        return { asked: turn.asked, turn, rows, next: sent.value.next, refused: null, from: turn.after === null ? turn.run : before.from };
      });
      doubt(sent);
    }, () => undefined);
    return () => stop.abort();
  }, [turn, accountId, doubt]);

  const shown = held?.asked === asked ? held : null;
  const loading = shown?.turn !== turn;
  return {
    rows: shown?.rows ?? null, next: shown?.next ?? null, loading, old: shown !== null && shown.rows !== null && shown.from !== turn.run, refused: loading ? null : shown?.refused ?? null,
    more: () => { if (shown?.next && !loading) setTurn({ ...turn, after: shown.next }); },
    retry: () => setTurn(shown?.rows ? { ...turn } : { ...turn, after: null }),
  };
}
export type BottlePages = ReturnType<typeof useBottlePages>;

/** What a search looks for. What is pasted from a table can have a tab in it, which nobody sees. */
export const searchWords = (typed: string) => typed.replace(/[\s\p{Cc}]+/gu, " ").trim();
/** What was typed, once the person stops typing for a moment. */
export function useSearch(typed: string): string {
  const text = searchWords(typed);
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), 250);
    return () => clearTimeout(timer);
  }, [text]);
  return settled;
}
