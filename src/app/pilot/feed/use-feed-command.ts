"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { FeedCommand, FeedReceipt } from "@/domains/pilot/feed/port";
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
  /** The slot whose first try has its answer while the same is sent once more. */
  const answered = useRef<string | null>(null);
  const { sending, run } = useKeyed(accountId, (message) => onSomeoneElse(message, [...open].some((slot) => slot !== answered.current)));
  useEffect(() => onUnknown(isUnknown), [isUnknown, onUnknown]);

  /** The page has read since what became of it, so nothing is unknown about it any more. */
  const settle = useCallback((slot: string) => setOpen((all) => all.has(slot) ? new Set([...all].filter((one) => one !== slot)) : all), []);

  /**
   * Null when there is nothing to say: it was not sent, or the answer is for someone who has left. A try again may be answered with what
   * the first try saved. If `isGone` says that it was deleted since, the same is sent once more as a new command.
   */
  async function send(slot: string, command: FeedCommand, isGone: (receipt: FeedReceipt) => boolean = () => false): Promise<Outcome | null> {
    if (sending) return null;
    let earlier = open.has(slot);
    // Only what is really sent is named: another press in the same moment is turned away before this.
    const once = () => run(slot, command, (operationKey) => { setCurrent(slot); return sendFeed(accountId, operationKey, command); });
    answered.current = null;
    let sent = await once();
    // That answer ended the key and what was unknown, so this one is new.
    if (sent?.ok && isGone(sent.data)) { earlier = false; answered.current = slot; settle(slot); sent = await once(); }
    if (!sent) return null;
    const maybe = maybeDone(sent);
    if (sent.ok || maybe) setOpen((all) => { const next = new Set(all); if (maybe) next.add(slot); else next.delete(slot); return next; });
    return sent.ok ? { ok: true } : { ok: false, maybe, code: sent.code, message: wordsAfter(earlier, sent) };
  }
  return { send, settle, busy: sending, sending: sending ? current : null };
}
export type FeedSender = ReturnType<typeof useFeedCommand>;
