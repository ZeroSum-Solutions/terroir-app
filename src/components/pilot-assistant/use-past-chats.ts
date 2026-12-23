"use client";

import { useEffect, useRef, useState } from "react";

import { forgetConversation, listConversations, reloadConversation, type AssistantScope, type PastChat } from "./assistant-api";
import { READ_DEADLINE_MS, TOOK_TOO_LONG, withinDeadline } from "./deadline";

export type PastChatsState = { status: "loading" | "ready" | "failed"; chats: PastChat[]; message: string | null };

/** Why a chat wasn't forgotten, or, when `unsure`, that nobody could say whether it was. */
export type ForgetProblem = { id: string; message: string; unsure: boolean };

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
  // Kept here and not in the list, so both outlive a closed list.
  const [forgetting, setForgetting] = useState<string | null>(null);
  const [problem, setProblem] = useState<ForgetProblem | null>(null);
  // A list read that began before a chat was forgotten still names it.
  const forgotten = useRef(new Set<string>());
  const listRef = useRef<AbortController | null>(null);
  const forgetRef = useRef<AbortController | null>(null);
  const loadedFor = useRef<string | null>(null);

  if (trackedScopeKey !== scopeKey) {
    setTrackedScopeKey(scopeKey);
    setState(EMPTY);
    setForgetting(null);
    setProblem(null);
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
      const outcome = await withinDeadline(controller.signal, READ_DEADLINE_MS, TOOK_TOO_LONG, (signal) => listConversations({ scope, signal }));
      if (controller.signal.aborted) return;
      setState(outcome.kind === "ok"
        ? { status: "ready", chats: outcome.data.filter((chat) => !forgotten.current.has(chat.id)), message: null }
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
      setForgetting(null);
      setProblem(null);
    };
    window.addEventListener("terroir:session-changed", onSessionChanged);
    return () => window.removeEventListener("terroir:session-changed", onSessionChanged);
  }, []);

  /** Forgets one chat. True once it is gone; false when it isn't, with `problem` saying why, or when the venue or person changed. */
  async function forget(id: string): Promise<boolean> {
    if (forgetting !== null) return false;
    const controller = new AbortController();
    forgetRef.current = controller;
    setForgetting(id);
    setProblem(null);
    try {
      const outcome = await withinDeadline(controller.signal, READ_DEADLINE_MS, TOOK_TOO_LONG,
        (signal) => forgetConversation({ scope, conversationId: id, signal }));
      // A chat that isn't there any more is as forgotten as one deleted now.
      let gone = outcome.kind === "ok" || outcome.status === 404, unsure = false;
      if (!gone && outcome.kind === "unavailable") {
        // It may have been deleted and only the reply lost, so look for it.
        const left = await withinDeadline(controller.signal, READ_DEADLINE_MS, TOOK_TOO_LONG,
          (signal) => reloadConversation({ scope, conversationId: id, signal }));
        gone = left.kind !== "ok" && left.status === 404;
        unsure = !gone && left.kind !== "ok";
      }
      if (controller.signal.aborted) return false;
      setForgetting(null);
      if (outcome.kind !== "ok" && !gone) {
        setProblem({ id, unsure, message: unsure ? "We couldn’t confirm that chat was forgotten. Try again in a moment." : outcome.message });
        return false;
      }
      forgotten.current.add(id);
      setState((current) => ({ ...current, chats: current.chats.filter((chat) => chat.id !== id) }));
      return true;
    } catch {
      // Only an abort lands here, and whatever aborted it has already cleared the state.
      return false;
    }
  }

  return { ...state, forgetting, problem, clearProblem: () => setProblem(null), load, forget };
}
