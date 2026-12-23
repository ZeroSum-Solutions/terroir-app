"use client";

import { useEffect, useEffectEvent, useRef } from "react";

import { emitProposalChanged, onProposalChanged } from "@/lib/pilot/assistant-events";
import type { AssistantScope } from "./assistant-api";
import type { AssistantThreadEntry } from "./assistant-thread-item";
import { currentDecisions } from "./current-decisions";
import { moment } from "./decision-order";

type Update = (next: (entries: AssistantThreadEntry[]) => AssistantThreadEntry[]) => void;

/**
 * Keeps what a thread says about its proposals true. The sheet stays mounted
 * while it is closed, so a card can still offer Confirm for something decided
 * since. It is looked up again when the sheet or the page is shown again, and
 * when another part of the page says that a decision was made. Quiet when it
 * can't tell: the server refuses a decision that came too late.
 *
 * Returns how this sheet tells the rest of the page about a change of its own,
 * which needs no second look here.
 */
export function useCurrentDecisions({ scope, shown, conversationId, entries, setEntries }: {
  scope: AssistantScope; shown: boolean; conversationId: string | null; entries: readonly AssistantThreadEntry[]; setEntries: Update;
}): () => void {
  const { businessId, venueId } = scope;
  const lookRef = useRef<AbortController | null>(null);
  const ownRef = useRef(false);
  const lookedAt = useRef(0);

  const look = useEffectEvent(async () => {
    lookRef.current?.abort();
    if (!shown) return;
    const asOf = lookedAt.current = moment();
    if (!conversationId) return;
    const controller = new AbortController();
    lookRef.current = controller;
    const decisions = await currentDecisions(scope, conversationId, entries, controller.signal).catch(() => []);
    if (!controller.signal.aborted && decisions.length > 0) {
      setEntries((current) => current.map((entry) => {
        const found = decisions.find((item) => item.id === entry.id);
        return found ? { ...entry, ...found, asOf } : entry;
      }));
    }
  });

  useEffect(() => {
    void look();
  }, [shown]);
  // A card that was asked for before the last look came too late for it.
  const newest = entries.at(-1), newestCard = newest?.proposal && newest.asOf;
  const lookIfMissed = useEffectEvent(() => { if (newestCard && newestCard < lookedAt.current) void look(); });
  useEffect(() => lookIfMissed(), [newestCard]);
  useEffect(() => () => lookRef.current?.abort(), [businessId, venueId]);
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") void look(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);
  useEffect(() => onProposalChanged((changed) => {
    if (!ownRef.current && changed.businessId === businessId && changed.venueId === venueId) void look();
  }), [businessId, venueId]);

  return () => {
    ownRef.current = true;
    emitProposalChanged({ businessId, venueId });
    ownRef.current = false;
  };
}
