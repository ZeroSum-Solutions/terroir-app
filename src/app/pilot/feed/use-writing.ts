"use client";

import { useEffect, useRef, useState } from "react";

import type { FeedCommand, FeedReceipt } from "@/domains/pilot/feed/port";
import type { Refused } from "../people/form-parts";
import { focusIsFree } from "../people/use-focus-trail";
import type { FeedSender } from "./use-feed-command";

/** For a form that is empty again, so there is nothing in it to try again with. */
const DROPPED = "We didn't get an answer to what you sent before, so it may have been saved. Look for it before you write it again.";

/**
 * One form that sends words. After a lost answer it keeps what was sent as it was, so "Try again" sends exactly that and it is
 * never there twice. Someone who wants to change it first gives that up, and is told that the first try may be there.
 */
export function useWriting(sender: FeedSender, slot: string) {
  const [stuck, setStuck] = useState<FeedCommand | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  /** How often what was written was given up. Once it is, "Try again" must not send it. */
  const drops = useRef(0);

  /** The code of a refusal, "ok", or null when there is nothing to say. `isGone` is as for the sender. */
  async function submit(command: FeedCommand, isGone?: (receipt: FeedReceipt) => boolean): Promise<string | null> {
    setRefused(null);
    const before = drops.current, outcome = await sender.send(slot, command, isGone);
    if (!outcome) return null;
    const isLost = !outcome.ok && outcome.maybe, isDropped = drops.current !== before;
    setStuck(isLost && !isDropped ? command : null);
    setRefused(outcome.ok ? null : isLost && isDropped && outcome.code === "NO_ANSWER" ? { ...outcome, message: DROPPED } : outcome);
    return outcome.ok ? "ok" : outcome.code;
  }
  return {
    stuck, refused, submit, isSending: sender.sending === slot,
    /** The fields may not change now. */
    isFixed: sender.busy || stuck !== null,
    change: () => { drops.current += 1; setStuck(null); setRefused(null); },
    forget: () => setRefused(null),
  };
}
export type Writing = ReturnType<typeof useWriting>;

/** For the part with the button and the reason. The pressed button lost the focus while it was sending, so it comes back here. */
export function useFocusAfter({ refused, isSending }: Writing) {
  const part = useRef<HTMLDivElement>(null), wasSending = useRef(false);
  useEffect(() => { if (refused) part.current?.focus(); }, [refused]);
  useEffect(() => {
    if (wasSending.current && !isSending && focusIsFree()) part.current?.focus();
    wasSending.current = isSending;
  }, [isSending]);
  return part;
}
