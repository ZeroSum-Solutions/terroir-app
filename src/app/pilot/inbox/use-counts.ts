"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { InboxRead } from "@/domains/pilot/inbox/port";

import { readInbox, type Refused } from "./inbox-api";
import { LIST_PACE, usePoll } from "./use-poll";

export type Counts = Pick<InboxRead<"counts">, "chats" | "requests" | "notices" | "pages">;

/** What waits for the reader. `refused` is why they can't use the inbox at all; no answer only leaves the last counts standing. */
export function useCounts(accountId: string, check: unknown) {
  const [counts, setCounts] = useState<Counts | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const reading = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    try {
      const sent = await readInbox({ view: "counts" }, accountId, stop.signal);
      if (stop.signal.aborted || (!sent.ok && sent.code === "unknown")) return;
      setCounts(sent.ok ? sent.value : null);
      setRefused(sent.ok ? null : sent);
    } catch {
      // Stopped by a newer read, or because the page went.
    }
  }, [accountId]);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void refresh(); });
    return () => {
      left = true;
      reading.current?.abort();
    };
  }, [refresh, check]);
  usePoll(refresh, LIST_PACE);
  return { counts, refused, refresh };
}
