"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { isInboxRefusal, provesNothingDone } from "@/domains/pilot/inbox/port";

import { sendInbox, type ResultOf } from "../inbox-api";
import { useRecheckOnce } from "../use-inbox-list";
import { keepOutbox, openOutbox, type Outbox, type Outgoing, type SendCommand } from "./outbox";

/** How long to wait after the first, second and every later try without an answer. */
const AGAIN_AFTER_MS = [2_000, 5_000, 15_000, 30_000];

export type UseOutbox = {
  draft: string; entries: Outgoing[]; /** The first one is on its way now. */ isSending: boolean;
  write: (draft: string) => void;
  /** Sends what the person wrote, after whatever is still waiting. */ post: (command: SendCommand) => void;
  /** Tries the first one again now. */ tryNow: () => void;
  /** Takes one out. Its words go back to the draft when the person wants to change them. */ takeOut: (operationKey: string, keepWords: boolean) => void;
  /** Lets go of those that the page shows now. */ shown: (messageIds: readonly string[]) => void;
};

/**
 * Messages on their way from one place. They go one at a time and in order. One without an answer is sent again by itself with
 * the same key, sooner when the connection is back, and one that was refused stops those behind it until the person decides.
 * `onSettled` hears of each one that arrived, and gets null for a refusal: things are not as the page shows them then.
 */
export function useOutbox(accountId: string, place: string, onSettled: (sent: ResultOf<SendCommand> | null) => void): UseOutbox {
  const [box, setBox] = useState(() => openOutbox(accountId, place));
  const [isSending, setIsSending] = useState(false);
  const current = useRef(box);
  /** The page as it is mounted now. What an earlier one started touches nothing any more. */
  const page = useRef<object | null>(null);
  const running = useRef(false);
  const tries = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const told = useRef(onSettled);
  useEffect(() => { told.current = onSettled; });
  const recheck = useRecheckOnce();

  const change = useCallback((how: (box: Outbox) => Outbox) => {
    current.current = how(current.current);
    keepOutbox(accountId, place, current.current);
    setBox(current.current);
  }, [accountId, place]);
  const mark = useCallback((operationKey: string, patch: Partial<Outgoing>) => change(({ draft, entries }) =>
    ({ draft, entries: entries.map((entry) => (entry.operationKey === operationKey ? { ...entry, ...patch } : entry)) })), [change]);

  const flush = useCallback(async () => {
    const mine = page.current;
    if (mine === null || running.current) return;
    clearTimeout(timer.current);
    running.current = true;
    for (;;) {
      const first = current.current.entries.find(({ sentAs }) => sentAs === null);
      if (!first || first.refused !== null) break;
      setIsSending(true);
      const { operationKey, command } = first;
      const sent = await sendInbox({ version: 1, accountId, operationKey, command });
      // It stays in the tab's storage, and the next page sends it again with the same key.
      if (page.current !== mine) return;
      setIsSending(false);
      recheck(sent.ok ? null : sent.code);
      if (sent.ok) {
        tries.current = 0;
        mark(operationKey, { sentAs: sent.value.messageId });
        told.current(sent.value);
      } else if (sent.code === "unknown" || (isInboxRefusal(sent.code) && !provesNothingDone(sent.code))) {
        timer.current = setTimeout(() => void flushLater.current(), AGAIN_AFTER_MS[Math.min(tries.current, AGAIN_AFTER_MS.length - 1)]);
        tries.current += 1;
        break;
      } else {
        mark(operationKey, { refused: sent.words });
        told.current(null);
      }
    }
    running.current = false;
  }, [accountId, mark, recheck]);
  const flushLater = useRef(flush);
  useEffect(() => { flushLater.current = flush; }, [flush]);

  useEffect(() => {
    page.current = {};
    running.current = false;
    const now = () => void flush();
    queueMicrotask(now);
    window.addEventListener("online", now);
    return () => {
      page.current = null;
      clearTimeout(timer.current);
      window.removeEventListener("online", now);
    };
  }, [flush]);

  return {
    ...box, isSending,
    write: (draft) => change(({ entries }) => ({ draft, entries })),
    post: (command) => {
      change(({ entries }) => ({ draft: "", entries: [...entries, { operationKey: crypto.randomUUID(), command, refused: null, sentAs: null }] }));
      void flush();
    },
    tryNow: () => void flush(),
    takeOut: (operationKey, keepWords) => {
      const words = current.current.entries.find((entry) => entry.operationKey === operationKey)?.command.text;
      change(({ draft, entries }) => ({
        draft: keepWords && words ? [words, draft].filter(Boolean).join("\n") : draft, entries: entries.filter((entry) => entry.operationKey !== operationKey),
      }));
      void flush();
    },
    shown: useCallback((messageIds) => {
      if (current.current.entries.some(({ sentAs }) => sentAs !== null && messageIds.includes(sentAs))) {
        change(({ draft, entries }) => ({ draft, entries: entries.filter(({ sentAs }) => sentAs === null || !messageIds.includes(sentAs)) }));
      }
    }, [change]),
  };
}
