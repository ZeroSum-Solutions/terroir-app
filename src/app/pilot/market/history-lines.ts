"use client";

import { useCallback } from "react";

import { bottlesViewAnswerSchema, ENTRY_SOURCES, type HistoryEntry } from "@/domains/pilot/bottles/port";
import type { MarketRead } from "@/domains/pilot/market/port";
import { readFetch } from "@/lib/pilot/read-fetch";

import { usePage } from "./held-words";
import { NOT_THEIRS, SIGNED_OUT, type Refused, type Sent } from "./market-api";
import { useRead } from "./use-market-read";

/** One line of a bottle's private history that its owner can show, and what the listing's copy would have of it. */
export type HistoryLine = { id: string; copy: MarketRead<"listing">["history"][number] };

const NOT_READ: Refused = { ok: false, code: "unknown", words: "We couldn’t load the history of this bottle. Check the connection, then try again." };

/** What a listing copies of an entry, as the database does it ("Shared history" in `market/port.ts`): no place, no note, and of the time only the day. */
function copyOf(entry: HistoryEntry): HistoryLine["copy"] {
  return entry.kind === "claim" ? entry.said : { kind: entry.kind, source: ENTRY_SOURCES[entry.kind], when: entry.at.slice(0, 10), words: null, confidence: null };
}

/** All of them, in the order of the history, without what the owner took back. It throws only when `signal` stops it. */
async function loadLines(bottleId: string, accountId: string, signal: AbortSignal): Promise<Sent<HistoryLine[]>> {
  const found = new Map<string, HistoryEntry>();
  try {
    for (let after: string | null = ""; after !== null;) {
      const response = await readFetch(`/api/pilot/bottles?${new URLSearchParams({ view: "bottle", id: bottleId, ...(after && { after }) })}`, { cache: "no-store", signal });
      if (response.status === 401) return SIGNED_OUT;
      const answer = response.ok ? bottlesViewAnswerSchema("bottle").safeParse(await response.json()).data : undefined;
      if (answer && answer.accountId !== accountId) return NOT_THEIRS;
      if (!answer || answer.body.bottle.bottleId !== bottleId || answer.body.next === after) return NOT_READ;
      for (const entry of answer.body.rows) found.set(entry.entryId, entry);
      after = answer.body.next;
    }
  } catch {
    signal.throwIfAborted();
    return NOT_READ;
  }
  const entries = [...found.values()];
  // A line that was corrected between two pages can come twice, once as it was before.
  const replaced = new Set(entries.flatMap((entry) => (entry.kind === "claim" ? entry.earlier.map(({ entryId }) => entryId) : [])));
  return { ok: true, value: entries.filter((entry) => !replaced.has(entry.entryId) && !(entry.kind === "claim" && entry.takenBackAt !== null)).map((entry) => ({ id: entry.entryId, copy: copyOf(entry) })) };
}

/** It is read again each time the person comes back to the page: they may have written down more in another tab. */
export function useHistoryLines(bottleId: string, accountId: string) {
  const { check } = usePage();
  return useRead(useCallback((signal: AbortSignal) => loadLines(bottleId, accountId, signal), [bottleId, accountId]), check);
}
export type HistoryLines = ReturnType<typeof useHistoryLines>;
