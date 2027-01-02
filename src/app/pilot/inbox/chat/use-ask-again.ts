"use client";

import { useEffect, useState } from "react";

import { ASK_AGAIN_MS, readInbox, type Refused } from "../inbox-api";
import type { Goal } from "./first-message";

export type AskAgain = { may: boolean; /** Why not, where the server has said so. */ code: Refused["code"] | null };
const NOT_KNOWN: AskAgain = { may: false, code: null };
/**
 * Whether the reader may write another first message: to this person, once their chat shows none any more, or to this producer's
 * page, once the chat with it is over. Only the server knows if they took it back or a moderator hid it, if that person can be
 * written to at all, and who runs that page now. No until it has answered, so it is asked until it does.
 */
export function useAskAgain(to: Goal | null, accountId: string, check: unknown): AskAgain {
  const [answer, setAnswer] = useState(NOT_KNOWN);
  const [round, setRound] = useState(0);
  const kind = to?.kind, id = to?.id;
  useEffect(() => {
    if (kind === undefined || id === undefined) return;
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    void readInbox(kind === "page" ? { view: "with_page", pageId: id } : { view: "with", id }, accountId, stop.signal).then((sent) => {
      if (stop.signal.aborted) return;
      // Without an answer it stays as it was, so that nobody loses the field that they are typing in.
      if (!sent.ok && sent.code === "unknown") timer = setTimeout(() => setRound((count) => count + 1), ASK_AGAIN_MS);
      else setAnswer(sent.ok ? { may: kind === "page" || sent.value.message === "as_request", code: null } : { may: false, code: sent.code });
    }, () => undefined);
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [kind, id, accountId, check, round]);
  useEffect(() => () => setAnswer(NOT_KNOWN), [kind, id]);
  return answer;
}
