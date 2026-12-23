"use client";

import { useEffect, useRef, useState } from "react";

import { reloadConversation, type AssistantScope } from "./assistant-api";
import type { AssistantThreadEntry } from "./assistant-thread-item";
import { READ_DEADLINE_MS, TOOK_TOO_LONG, withinDeadline } from "./deadline";
import { moment } from "./decision-order";
import { entriesFromReload } from "./thread-entries";

type Update = (next: (entries: AssistantThreadEntry[]) => AssistantThreadEntry[]) => void;
type Reading = Readonly<{ from: string; status: "loading" | "failed" }>;

export type EarlierTurns = Readonly<{ missing: number; loading: boolean; failed: boolean; show: () => void }>;

/**
 * The turns before the ones on screen. A chat is read back from its newest
 * turns, and turns are numbered without gaps, so the first one shown says how
 * many are missing. They are read only when the person asks for them.
 */
export function useEarlierTurns({ scope, conversationId, entries, setEntries }: {
  scope: AssistantScope; conversationId: string | null; entries: readonly AssistantThreadEntry[]; setEntries: Update;
}): EarlierTurns {
  const first = entries[0];
  const [reading, setReading] = useState<Reading | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  useEffect(() => () => controllerRef.current?.abort(), [conversationId]);

  // Said about the turns it was asked for: another chat, or the page that loaded, has a first turn of its own.
  const now = reading && reading.from === first?.id ? reading.status : null;

  async function show() {
    if (!conversationId || !first || first.turn <= 1 || now === "loading") return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const asOf = moment();
    setReading({ from: first.id, status: "loading" });
    try {
      const read = await withinDeadline(controller.signal, READ_DEADLINE_MS, TOOK_TOO_LONG,
        (signal) => reloadConversation({ scope, conversationId, before: first.turn, signal }));
      if (controller.signal.aborted) return;
      if (read.kind !== "ok" || read.data.turns.length === 0) return setReading({ from: first.id, status: "failed" });
      const earlier = entriesFromReload(conversationId, read.data.turns, asOf);
      setReading(null);
      setEntries((current) => (current[0]?.id === first.id ? [...earlier, ...current] : current));
    } catch {
      // Only an abort lands here: another chat, venue or person took over.
      setReading((current) => (current?.from === first.id ? null : current));
    }
  }

  return { missing: first ? first.turn - 1 : 0, loading: now === "loading", failed: now === "failed", show: () => void show() };
}
