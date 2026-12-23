"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { AnyProposalView } from "@/domains/agents";
import { emitProposalChanged } from "@/lib/pilot/assistant-events";
import {
  createAssistantUuid, reloadConversation, sendAgentTurn,
  type AssistantApiErrorKind, type AssistantEntityContext, type AssistantScope, type AssistantScreen, type ReloadConversationData,
} from "./assistant-api";
import type { AssistantThreadEntry } from "./assistant-thread-item";
import { findStoppedTurn } from "./stopped-turn";
import { entriesFromReload, entryFromTurnResponse } from "./thread-entries";

export type AlertBanner = { kind: AssistantApiErrorKind; message: string };
/** Something to know that isn't a failure; `canReload` when reading the chat again will tell more. */
export type ThreadNotice = { message: string; canReload: boolean };
/** The question on its way to an answer. Shown at once, never stored in the browser. */
export type PendingQuestion = { turn: number; personText: string };

type Phase = "idle" | "asking" | "stopping" | "reloading";
type TurnAttempt = { kind: "turn"; turn: number; message: string; startKey?: string; conversationId?: string; screen: AssistantScreen };
type FailedAttempt = TurnAttempt | { kind: "reload"; conversationId: string };

const STILL_FINISHING: ThreadNotice = {
  message: "Your last question is still being finished. Reload the chat to see how it ended, or ask something else.", canReload: true,
};
const NOT_SENT: ThreadNotice = { message: "Stopped. Your question wasn’t asked.", canReload: false };
const NOT_CHECKED: ThreadNotice = {
  message: "Stopped, but we couldn’t check how it ended. Look in Past chats before you ask it again.", canReload: false,
};

export function useAssistantConversation(params: {
  scope: AssistantScope;
  route: string;
  selectedEntity: AssistantEntityContext | null;
  onProposalChanged?: () => void;
}) {
  const { scope, route, selectedEntity, onProposalChanged } = params;
  const scopeKey = `${scope.businessId}\0${scope.venueId}`;

  const [trackedScopeKey, setTrackedScopeKey] = useState(scopeKey);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [startKey, setStartKey] = useState<string>(() => createAssistantUuid());
  const [nextTurn, setNextTurn] = useState(1);
  const [entries, setEntries] = useState<AssistantThreadEntry[]>([]);
  const [pending, setPending] = useState<PendingQuestion | null>(null);
  const [draft, setDraft] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [alert, setAlert] = useState<AlertBanner | null>(null);
  const [notice, setNotice] = useState<ThreadNotice | null>(null);
  const [failedAttempt, setFailedAttempt] = useState<FailedAttempt | null>(null);

  const epochRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  function clearMessages() {
    setAlert(null);
    setNotice(null);
    setFailedAttempt(null);
  }

  /** An empty chat with a new start key. The chat that was open stays on the server. */
  function resetThread() {
    setConversationId(null);
    setStartKey(createAssistantUuid());
    setNextTurn(1);
    setEntries([]);
    setPending(null);
    clearMessages();
  }

  function resetAll() {
    resetThread();
    setDraft("");
    setPhase("idle");
  }

  // Critical invariant: switching businessId or venueId synchronously clears prior venue state.
  if (trackedScopeKey !== scopeKey) {
    setTrackedScopeKey(scopeKey);
    resetAll();
  }

  useEffect(() => {
    epochRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    return () => {
      epochRef.current += 1;
      abortRef.current?.abort();
    };
  }, [scopeKey]);

  // Same-venue account switch or sign-out: abort in-flight requests and purge prior actor transcript.
  const onSessionChange = useEffectEvent(() => {
    epochRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    resetAll();
  });
  useEffect(() => {
    const onSessionChanged = () => onSessionChange();
    window.addEventListener("terroir:session-changed", onSessionChanged);
    return () => window.removeEventListener("terroir:session-changed", onSessionChanged);
  }, []);

  // Set before React can redraw, so a second Enter in the same moment finds the first request and stops.
  const locked = () => abortRef.current !== null || phase !== "idle";
  function settle(signal: AbortSignal) {
    if (abortRef.current?.signal === signal) abortRef.current = null;
  }

  function startController(): { epoch: number; signal: AbortSignal } {
    const controller = new AbortController();
    abortRef.current = controller;
    return { epoch: epochRef.current, signal: controller.signal };
  }

  function showChat(chat: ReloadConversationData, proposal?: AnyProposalView) {
    setConversationId(chat.conversation.id);
    setNextTurn(chat.conversation.lastTurn + 1);
    setEntries(entriesFromReload(chat.conversation.id, chat.turns, proposal));
    setNotice(chat.turns.at(-1)?.status === "pending" ? STILL_FINISHING : null);
  }

  /** Puts a question that wasn't answered back in the message box, unless something else was typed there. */
  function giveBack(message: string) {
    setDraft((current) => (current.trim() ? current : message));
  }

  async function submitTurn(attempt: TurnAttempt) {
    const { epoch, signal } = startController();
    setPhase("asking");
    clearMessages();
    setPending({ turn: attempt.turn, personText: attempt.message });
    setDraft((current) => (current.trim() === attempt.message ? "" : current));
    try {
      const outcome = await sendAgentTurn({
        scope,
        message: attempt.message,
        turn: attempt.turn,
        startKey: attempt.conversationId ? undefined : attempt.startKey,
        conversationId: attempt.conversationId,
        screen: attempt.screen,
        signal,
      });
      if (epochRef.current !== epoch) return;
      setPhase("idle");
      setPending(null);
      if (outcome.kind !== "ok") {
        setAlert({ kind: outcome.kind, message: outcome.message });
        setFailedAttempt(attempt);
        giveBack(attempt.message);
        return;
      }
      setConversationId(outcome.data.conversation.id);
      setNextTurn(outcome.data.conversation.turn + 1);
      setEntries((prev) => {
        const next = entryFromTurnResponse(attempt.message, outcome.data);
        const index = prev.findIndex((item) => item.id === next.id);
        return index >= 0 ? prev.map((item, i) => (i === index ? next : item)) : [...prev, next];
      });
      if (!outcome.data.replay && outcome.data.result.kind === "proposal" && outcome.data.result.proposal.id) {
        emitProposalChanged(scope);
      }
    } catch {
      if (epochRef.current !== epoch) return;
      // Only Stop aborts a question in the same epoch: a venue or session change starts a new one.
      await settleStopped(attempt);
    } finally {
      settle(signal);
    }
  }

  /** After Stop: show the chat as the server holds it, so the next question has the right number. */
  async function settleStopped(attempt: TurnAttempt) {
    const { epoch, signal } = startController();
    setPhase("stopping");
    try {
      const outcome = await findStoppedTurn({
        scope, turn: attempt.turn, conversationId: attempt.conversationId, startKey: attempt.startKey, signal,
      });
      if (epochRef.current !== epoch) return;
      setPhase("idle");
      setPending(null);
      if (outcome.kind === "held") {
        showChat(outcome.chat, outcome.proposal);
        // The answer that would have said so was cut off by the Stop.
        if (outcome.chat.turns.some((turn) => turn.turn === attempt.turn && turn.proposalId)) emitProposalChanged(scope);
        return;
      }
      giveBack(attempt.message);
      // A stopped first question may still reach the server; a new key keeps the next question out of that chat.
      if (!attempt.conversationId) setStartKey(createAssistantUuid());
      if (outcome.kind === "not-sent") {
        setNotice(NOT_SENT);
        return;
      }
      if (!outcome.conversationId) {
        setNotice(NOT_CHECKED);
        return;
      }
      setAlert({ kind: outcome.error.kind, message: outcome.error.message });
      setFailedAttempt({ kind: "reload", conversationId: outcome.conversationId });
    } catch {
      if (epochRef.current !== epoch) return;
      setPhase("idle");
      setPending(null);
    } finally {
      settle(signal);
    }
  }

  function stop() {
    if (phase !== "asking" || !abortRef.current) return;
    setPhase("stopping");
    abortRef.current.abort();
  }

  function sendText(rawText: string) {
    const message = rawText.trim();
    if (!message || locked()) return;
    const screen: AssistantScreen = selectedEntity
      ? { route, entity: { kind: selectedEntity.kind, id: selectedEntity.id } }
      : { route };
    void submitTurn({
      kind: "turn",
      turn: nextTurn,
      message,
      startKey: conversationId ? undefined : startKey,
      conversationId: conversationId ?? undefined,
      screen,
    });
  }

  async function reload(targetId = conversationId) {
    if (!targetId || locked()) return;
    const { epoch, signal } = startController();
    setPhase("reloading");
    clearMessages();
    try {
      const outcome = await reloadConversation({ scope, conversationId: targetId, signal });
      if (epochRef.current !== epoch) return;
      setPhase("idle");
      if (outcome.kind === "ok") {
        showChat(outcome.data);
        return;
      }
      const gone = outcome.status === 403 || outcome.status === 404;
      if (gone && targetId === conversationId) resetThread();
      if (!gone) setFailedAttempt({ kind: "reload", conversationId: targetId });
      setAlert({ kind: outcome.kind, message: outcome.message });
    } catch {
      if (epochRef.current !== epoch) return;
      setPhase("idle");
    } finally {
      settle(signal);
    }
  }

  /** Starts an empty chat. Nothing is deleted: the chat that was open is in Past chats. */
  function newChat() {
    if (!locked()) resetThread();
  }

  /** A chat was forgotten in Past chats; the open one leaves the screen with it. */
  function chatForgotten(id: string) {
    if (id === conversationId) resetThread();
  }

  function retry() {
    if (!failedAttempt || locked()) return;
    if (failedAttempt.kind === "turn") void submitTurn(failedAttempt);
    else void reload(failedAttempt.conversationId);
  }

  function updateProposal(entryId: string, updated: AnyProposalView) {
    setEntries((prev) => prev.map((item) => (item.id === entryId ? { ...item, proposal: updated } : item)));
    onProposalChanged?.();
  }

  return {
    conversationId, entries, pending, draft, setDraft, alert, notice,
    busy: phase === "asking" || phase === "stopping", stopping: phase === "stopping", locked: phase !== "idle",
    canRetry: failedAttempt !== null, sendText, stop, reload, newChat, chatForgotten, retry, updateProposal,
  };
}
