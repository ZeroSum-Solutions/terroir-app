"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { FeedRead } from "@/domains/pilot/feed/port";
import type { Refused } from "../people/form-parts";
import { useWhoAgain } from "../people/use-who-again";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { readPost } from "./feed-api";
import { aboutWho, atOnce, closes, SOMEONE_ELSE, type Options } from "./use-rows";

/** One post, read again after each check of who is here. A failed read keeps what is on screen, but one that closes it takes it away. */
export function usePost(id: string, me: { accountId: string | null }, { show = atOnce, about = aboutWho, read = readPost }: Options & { read?: (id: string, signal: AbortSignal) => ReturnType<typeof readPost> } = {}) {
  const [turn, setTurn] = useState(0);
  const [shown, setShown] = useState<FeedRead<"post"> | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const askWho = useWhoAgain(), reading = useRef<AbortController | null>(null);
  // At once and not with the next draw, so no answer from before a block or a delete can still come through.
  const stop = useCallback(() => reading.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    reading.current = controller;
    void read(id, controller.signal).then((sent) => {
      if (controller.signal.aborted) return;
      const why = !sent.ok ? sent : sent.data.accountId !== me.accountId ? SOMEONE_ELSE : null;
      const isAsked = askWho(about(why));
      const apply = () => {
        if (why !== null && closes(why)) setShown(null);
        if (isAsked) return;
        setRefused(why);
        if (why === null && sent.ok) setShown(sent.data.body);
      };
      // A post that is closed goes at once, also with an open sheet over it.
      if (why !== null && closes(why)) apply(); else show("post", controller.signal, apply);
    });
    return stop;
  }, [id, me, turn, askWho, show, about, read, stop]);
  const readAgain = useCallback(() => { stop(); setTurn((value) => value + 1); }, [stop]);
  useRetryOnReconnect(refused !== null && refused.code !== "FEED_NOT_FOUND", readAgain);
  /** Puts something else in its place at once, and reads it again. That read may fail, and the post must not stay then. */
  const replace = useCallback((by: FeedRead<"post"> | null) => { setShown(by); setRefused(null); readAgain(); }, [readAgain]);
  return { shown, refused, readAgain, replace };
}
