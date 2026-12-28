"use client";

import { useCallback, useEffect, useState } from "react";

import type { FeedRead } from "@/domains/pilot/feed/port";
import type { Refused } from "../people/form-parts";
import { useWhoAgain } from "../people/use-who-again";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { readPost } from "./feed-api";
import type { Joined } from "./feed-frame";
import { SOMEONE_ELSE, type Show } from "./use-rows";

/** One post, read again after each check of who is here. A failed read keeps what is on screen, but "not found" takes it away. */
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
      if (askWho(why)) return;
      show("post", () => {
        setRefused(why);
        if (why?.code === "FEED_NOT_FOUND") setShown(null);
        if (why === null && sent.ok) setShown(sent.data.body);
      });
    });
    return () => controller.abort();
  }, [id, me, turn, askWho, show]);
  const readAgain = useCallback(() => setTurn((value) => value + 1), []);
  useRetryOnReconnect(refused !== null && refused.code !== "FEED_NOT_FOUND", readAgain);
  return { shown, refused, readAgain };
}
