"use client";

import { useEffect, useState } from "react";

import type { FeedCommand } from "@/domains/pilot/feed/port";
import type { Refused } from "../people/form-parts";
import { maybeDone, useKeyed, wordsAfter } from "../people/use-command";
import { sendFeed } from "./feed-api";

/** `maybe`: there was no clear answer, so it may have been done. */
export type Outcome = { ok: true } | ({ ok: false; maybe: boolean } & Refused);
export type Told = {
  /** `unknown`: something sent before the refused command still has no answer. */
  onSomeoneElse: (message: string, unknown: boolean) => void;
  onUnknown: (unknown: boolean) => void;
};

/**
 * The commands of one page, one at a time. A slot is one thing that can be done, such as deleting one comment. Its key stays
 * until there is an answer, so the same press again never does it twice.
 */
export function useFeedCommand(accountId: string, { onSomeoneElse, onUnknown }: Told) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [current, setCurrent] = useState<string | null>(null);
  const isUnknown = open.size > 0;
  const { sending, run } = useKeyed(accountId, (message) => onSomeoneElse(message, isUnknown));
  useEffect(() => onUnknown(isUnknown), [isUnknown, onUnknown]);

  /** Null when there is nothing to say: it was not sent, or the answer is for someone who has left. */
  async function send(slot: string, command: FeedCommand): Promise<Outcome | null> {
    if (sending) return null;
    const earlier = open.has(slot);
    setCurrent(slot);
    const sent = await run(slot, command, (operationKey) => sendFeed(accountId, operationKey, command));
    if (!sent) return null;
    const maybe = maybeDone(sent);
    if (sent.ok || maybe) setOpen((all) => { const next = new Set(all); if (maybe) next.add(slot); else next.delete(slot); return next; });
    return sent.ok ? { ok: true } : { ok: false, maybe, code: sent.code, message: wordsAfter(earlier, sent) };
  }
  return { send, busy: sending, sending: sending ? current : null };
}
export type FeedSender = ReturnType<typeof useFeedCommand>;
