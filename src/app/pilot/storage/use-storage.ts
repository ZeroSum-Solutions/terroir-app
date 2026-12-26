"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { StorageQuery, StorageRead } from "@/domains/pilot/storage/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { readStorage, type Refused, type Sent } from "./storage-api";

/** The account and the personal cellar that a page is about. `check` grows each time the server has named them again. */
export type Cellar = { accountId: string; tenantId: string; check: number };
/** What the server says when it is no longer sure who is here. */
const doubted = (code: string) => code === ACCOUNT_CHANGED || code === "SETUP_AUTH_REQUIRED";
/** Gets each answer to a read. When the server doubts who is here, the page asks that once, and not again until a read is answered. */
export function useDoubt(): (sent: Sent<unknown>) => void {
  const asked = useRef(false);
  return useCallback((sent) => {
    const unsure = !sent.ok && doubted(sent.code);
    if (unsure && !asked.current) recheckAccount();
    asked.current = unsure;
  }, []);
}

/**
 * One read, asked again when `check` changes and with `reload`. After no answer the old one stays, beside words that say so. After
 * a refusal it goes. `stale` is true from a `reload` until a read that began after it is answered: what is saved can be something
 * else than the page shows.
 */
export function useStorageRead<Q extends StorageQuery>(query: Q, { accountId, check }: Cellar) {
  type Held = { asked: string; value: StorageRead<Q["view"]> | null; refused: Refused | null; /** The `again` that the value is from. */ at: number };
  const asked = JSON.stringify(query);
  const [held, setHeld] = useState<Held>({ asked, value: null, refused: null, at: 0 });
  const [again, setAgain] = useState(0);
  const doubt = useDoubt();

  useEffect(() => {
    const stop = new AbortController();
    void readStorage(JSON.parse(asked) as Q, accountId, stop.signal).then((sent) => {
      if (stop.signal.aborted) return;
      setHeld((last) => sent.ok ? { asked, value: sent.value, refused: null, at: again }
        : { asked, value: sent.code === "unknown" && last.asked === asked ? last.value : null, refused: sent, at: last.at });
      doubt(sent);
    }, () => undefined);
    return () => stop.abort();
  }, [asked, accountId, check, again, doubt]);

  const reload = useCallback(() => { setHeld((last) => ({ ...last, refused: null })); setAgain((value) => value + 1); }, []);
  const { value, refused } = held.asked === asked ? held : { value: null, refused: null };
  return { value, refused, stale: value !== null && held.at < again, reload };
}
