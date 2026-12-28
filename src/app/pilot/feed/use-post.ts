"use client";

import { useCallback, useEffect, useState } from "react";

import type { FeedRead } from "@/domains/pilot/feed/port";
import type { Refused } from "../people/form-parts";
import { useWhoAgain } from "../people/use-who-again";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { readPost } from "./feed-api";
import type { Joined } from "./feed-frame";
import { aboutWho, closes, SOMEONE_ELSE, type Show } from "./use-rows";

/** One post, read again after each check of who is here. A failed read keeps what is on screen, but one that closes it takes it away. */
export function usePost(id: string, me: Joined, show: Show) {
  const [turn, setTurn] = useState(0);
  const [shown, setShown] = useState<FeedRead<"post"> | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const askWho = useWhoAgain();
  useEffect(() => {
    const controller = new AbortController();
    void readPost(id, controller.signal).then((sent) => {
      if (controller.signal.aborted) return;
      const why = !sent.ok ? sent : sent.data.accountId !== me.accountId ? SOMEONE_ELSE : null;
      const isAsked = askWho(aboutWho(why));
      show("post", controller.signal, () => {
        if (why !== null && closes(why)) setShown(null);
        if (isAsked) return;
        setRefused(why);
        if (why === null && sent.ok) setShown(sent.data.body);
      });
    });
    return () => controller.abort();
  }, [id, me, turn, askWho, show]);
  const readAgain = useCallback(() => setTurn((value) => value + 1), []);
  useRetryOnReconnect(refused !== null && refused.code !== "FEED_NOT_FOUND", readAgain);
  /** Puts something else in its place at once, and reads it again. That read may fail, and the post must not stay then. */
  const replace = useCallback((by: FeedRead<"post"> | null) => { setShown(by); setRefused(null); readAgain(); }, [readAgain]);
  return { shown, refused, readAgain, replace };
}
