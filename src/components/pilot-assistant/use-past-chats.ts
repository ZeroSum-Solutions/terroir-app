"use client";

import { useEffect, useRef, useState } from "react";

import { forgetConversation, listConversations, type AssistantScope, type PastChat } from "./assistant-api";

export type PastChatsState = { status: "loading" | "ready" | "failed"; chats: PastChat[]; message: string | null };

const EMPTY: PastChatsState = { status: "loading", chats: [], message: null };

/**
 * The person's own chats in this venue, read from the server and held only in
 * memory. Its requests are apart from the open chat's, so a slow list never
 * holds up a question. A venue or session change empties it and aborts them.
 */
export function usePastChats(scope: AssistantScope, active: boolean) {
  const { businessId, venueId } = scope;
  const scopeKey = `${businessId}\0${venueId}`;
  const [trackedScopeKey, setTrackedScopeKey] = useState(scopeKey);
  const [state, setState] = useState<PastChatsState>(EMPTY);
  const listRef = useRef<AbortController | null>(null);
  const forgetRef = useRef<AbortController | null>(null);
  const loadedFor = useRef<string | null>(null);

  if (trackedScopeKey !== scopeKey) {
    setTrackedScopeKey(scopeKey);
    setState(EMPTY);
  }

  function abortAll() {
    listRef.current?.abort();
    forgetRef.current?.abort();
  }

  async function read() {
    listRef.current?.abort();
    const controller = new AbortController();
    listRef.current = controller;
    try {
      const outcome = await listConversations({ scope, signal: controller.signal });
      if (controller.signal.aborted) return;
      setState(outcome.kind === "ok"
        ? { status: "ready", chats: outcome.data, message: null }
        : { status: "failed", chats: [], message: outcome.kind === "signed-out" || outcome.kind === "denied"
          ? outcome.message : "Your past chats couldn’t be loaded." });
    } catch {
      // Only an abort lands here: the venue, the person or a newer read took over.
    }
  }

  /** Reads the list again, showing that it is loading. */
  function load() {
    setState((current) => ({ ...current, status: "loading", message: null }));
    void read();
  }

  // The first look in a venue also finds the newest chat to offer. A failure stays quiet until Past chats is opened.
  useEffect(() => {
    if (!active || loadedFor.current === scopeKey) return;
    loadedFor.current = scopeKey;
    void read();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one read for each venue the sheet is shown in
  }, [active, scopeKey]);

  useEffect(() => () => {
    abortAll();
    loadedFor.current = null;
  }, [scopeKey]);

  useEffect(() => {
    const onSessionChanged = () => {
      abortAll();
      loadedFor.current = null;
      setState(EMPTY);
    };
    window.addEventListener("terroir:session-changed", onSessionChanged);
    return () => window.removeEventListener("terroir:session-changed", onSessionChanged);
  }, []);

  /** Forgets one chat. Answers what went wrong, null when it is gone, or undefined when the venue or person changed. */
  async function forget(id: string): Promise<string | null | undefined> {
    forgetRef.current?.abort();
    const controller = new AbortController();
    forgetRef.current = controller;
    try {
      const outcome = await forgetConversation({ scope, conversationId: id, signal: controller.signal });
      if (controller.signal.aborted) return undefined;
      // A chat that isn't there any more is as forgotten as one deleted now.
      if (outcome.kind !== "ok" && outcome.status !== 404) return outcome.message;
      setState((current) => ({ ...current, chats: current.chats.filter((chat) => chat.id !== id) }));
      return null;
    } catch {
      return undefined;
    }
  }

  return { ...state, load, forget };
}
