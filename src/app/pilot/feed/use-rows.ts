"use client";

import { useCallback, useEffect, useState } from "react";

import { FEED_REFUSALS } from "@/domains/pilot/feed/port";
import type { Refused } from "../people/form-parts";
import type { Joined } from "./feed-frame";
import { useWhoAgain } from "../people/use-who-again";
import type { Sent } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";

/** For an answer to another account than this page's: someone else signed in meanwhile. */
export const SOMEONE_ELSE: Refused = { code: "SETUP_AUTH_REQUIRED", message: FEED_REFUSALS.SETUP_AUTH_REQUIRED.message };
type Page<R> = { accountId: string | null; body: { rows: R[]; next: string | null } };
/** Shows an answer now, or once the sheet that is open over the page is closed. */
export type Show = (name: string, apply: () => void) => void;
const atOnce: Show = (_name, apply) => apply();

/**
 * One list, as far as the reader has opened it. Each read starts at the top and replaces all of it, so what they may no longer see
 * goes, and nothing shows twice. `me` is new after each check of who is here: then it is read again. `read` and `show` stay the
 * same between two draws.
 */
export function useRows<R>(read: (after: string | null, signal: AbortSignal) => Promise<Sent<Page<R>>>, me: Joined, show: Show = atOnce) {
  const [pages, setPages] = useState(1);
  const [turn, setTurn] = useState(0);
  const [shown, setShown] = useState<{ rows: R[]; next: string | null; pages: number } | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const askWho = useWhoAgain();

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      let rows: R[] = [], next: string | null = null;
      for (let page = 0; page < pages && (page === 0 || next !== null); page += 1) {
        const sent = await read(next, controller.signal);
        if (controller.signal.aborted) return;
        if (!sent.ok || sent.data.accountId !== me.accountId) {
          const why = sent.ok ? SOMEONE_ELSE : sent;
          if (askWho(why)) return;
          show("rows", () => {
            setRefused(why);
            // It is closed to the reader now, so nothing of it stays on screen.
            if (why.code === "FEED_NOT_FOUND") setShown(null);
          });
          return;
        }
        rows = [...rows, ...sent.data.body.rows];
        next = sent.data.body.next;
      }
      askWho(null);
      show("rows", () => { setRefused(null); setShown({ rows, next, pages }); });
    })();
    return () => controller.abort();
  }, [read, me, pages, turn, askWho, show]);

  const readAgain = useCallback(() => setTurn((value) => value + 1), []);
  useRetryOnReconnect(refused !== null, readAgain);
  return {
    shown, refused, readAgain,
    /** Further rows were asked for and are not here yet. */
    growing: shown !== null && shown.pages < pages && refused === null,
    showMore: () => { setPages((shown?.pages ?? 0) + 1); setRefused(null); if (refused) readAgain(); },
  };
}
