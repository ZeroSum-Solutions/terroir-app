"use client";

import { useRef } from "react";

import type { AssistantScope } from "./assistant-api";
import type { AssistantThreadEntry } from "./assistant-thread-item";
import { readChat, type ShownChat } from "./read-chat";
import { entriesFromReload } from "./thread-entries";

/**
 * A quiet look, after an answer, at how earlier unfinished turns ended. The rest
 * of the thread is left alone and nothing is locked, so it has a controller of
 * its own. Says nothing when it can't tell.
 */
export function useLookBack({ scope, waitingIn, setEntries, onRead }: {
  scope: AssistantScope;
  waitingIn: (id: string) => readonly number[];
  setEntries: (next: (entries: AssistantThreadEntry[]) => AssistantThreadEntry[]) => void;
  onRead: (chat: ShownChat["chat"]) => void;
}) {
  const lookRef = useRef<AbortController | null>(null);
  const abort = () => lookRef.current?.abort();
  async function look(id: string) {
    abort();
    const controller = new AbortController();
    lookRef.current = controller;
    const outcome = await readChat({ scope, target: { id }, waitingIn, signal: controller.signal }).catch(() => null);
    if (controller.signal.aborted || outcome?.kind !== "ok") return;
    const now = new Map(entriesFromReload(id, outcome.chat.turns, outcome.asOf, outcome.proposals).map((entry) => [entry.id, entry]));
    setEntries((prev) => prev.map((entry) => (entry.pending ? now.get(entry.id) ?? entry : entry)));
    onRead(outcome.chat);
  }
  return { abort, look };
}
