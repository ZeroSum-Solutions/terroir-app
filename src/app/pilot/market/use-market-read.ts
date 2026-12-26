"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { MarketQuery, MarketRead } from "@/domains/pilot/market/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { loadMarket, type Refused } from "./market-api";

/**
 * One thing that isn't a list. `query` is its key: another one needs another component. It is read again each time `check` changes,
 * and what is on screen stays until the answer is there, also when none comes. After a refusal it goes: this person may not read it now.
 */
export function useMarketRead<Q extends MarketQuery>(query: Q, accountId: string, check: unknown) {
  const [body, setBody] = useState<MarketRead<Q["view"]> | null>(null);
  const [problem, setProblem] = useState<Refused | null>(null);
  const [isReading, setReading] = useState(true);
  const reading = useRef<AbortController | null>(null);
  const asked = useRef(false);
  const what = JSON.stringify(query);

  const read = useCallback(async () => {
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    setProblem(null);
    setReading(true);
    try {
      const sent = await loadMarket(JSON.parse(what) as Q, accountId, stop.signal);
      if (stop.signal.aborted) return;
      setReading(false);
      // Asks once more who is signed in when the answer puts that in doubt, and not for ever.
      const isDoubted = !sent.ok && (sent.code === ACCOUNT_CHANGED || sent.code === "SETUP_AUTH_REQUIRED");
      if (isDoubted && !asked.current) recheckAccount();
      asked.current = isDoubted;
      if (sent.ok) return setBody(sent.value);
      if (sent.code !== "unknown") setBody(null);
      setProblem(sent);
    } catch {
      // Stopped by a newer read, or because the page is gone.
    }
  }, [what, accountId]);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void read(); });
    return () => {
      left = true;
      reading.current?.abort();
    };
  }, [read, check]);

  return { body, problem, isReading, read };
}
