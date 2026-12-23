"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { AnyProposalView } from "@/domains/agents";
import { emitProposalChanged } from "@/lib/pilot/assistant-events";
import {
  createAssistantUuid, sendAgentTurn,
  type AssistantApiErrorKind, type AssistantEntityContext, type AssistantScope, type AssistantScreen, type PastChat,
} from "./assistant-api";
import type { AssistantThreadEntry } from "./assistant-thread-item";
import { readChat, type ChatTarget, type ShownChat } from "./read-chat";
import { findStoppedTurn } from "./stopped-turn";
import { entriesFromReload, entryFromTurnResponse } from "./thread-entries";
import {
  NOT_CHECKED, NOT_FOUND, OTHER_CAME_FIRST, askedIn, heldBy, stillFinishing, type FailedAttempt, type ThreadNotice, type TurnAttempt,
} from "./turn-attempt";

export type AlertBanner = { kind: AssistantApiErrorKind; message: string };
/** The question on its way to an answer. Shown at once, never stored in the browser. */
export type PendingQuestion = { turn: number; personText: string };

type Phase = "idle" | "asking" | "stopping" | "reloading";

export function useAssistantConversation(params: {
  scope: AssistantScope;
  route: string;
  selectedEntity: AssistantEntityContext | null;
  onProposalChanged?: () => void;
  /** True while a chat is being forgotten: nothing may be asked in it or opened until that is over. */
  held?: boolean;
}) {
  const { scope, route, selectedEntity, onProposalChanged, held = false } = params;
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
  // The question put back in the message box. The server may hold it all the same.
  const [unanswered, setUnanswered] = useState<TurnAttempt | null>(null);

  const epochRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  // A quiet look at earlier turns after an answer. It locks nothing, so it has a controller of its own.
  const lookRef = useRef<AbortController | null>(null);
  // Turns last seen unfinished, by chat, so what they prepared is shown and announced once they finish.
  const waitingRef = useRef(new Map<string, number[]>());
  const waitingIn = (id: string) => waitingRef.current.get(id) ?? [];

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
    setUnanswered(null);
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
    lookRef.current?.abort();
    abortRef.current = null;
    waitingRef.current.clear();
    return () => {
      epochRef.current += 1;
      abortRef.current?.abort();
      lookRef.current?.abort();
    };
  }, [scopeKey]);

  // Same-venue account switch or sign-out: abort in-flight requests and purge prior actor transcript.
  const onSessionChange = useEffectEvent(() => {
    epochRef.current += 1;
    abortRef.current?.abort();
    lookRef.current?.abort();
    abortRef.current = null;
    waitingRef.current.clear();
    resetAll();
  });
  useEffect(() => {
    const onSessionChanged = () => onSessionChange();
    window.addEventListener("terroir:session-changed", onSessionChanged);
    return () => window.removeEventListener("terroir:session-changed", onSessionChanged);
  }, []);

  // Set before React can redraw, so a second Enter in the same moment finds the first request and stops.
  const locked = () => abortRef.current !== null || phase !== "idle" || held;
  function settle(signal: AbortSignal) {
    if (abortRef.current?.signal === signal) abortRef.current = null;
  }

  function startController(): { epoch: number; signal: AbortSignal } {
    const controller = new AbortController();
    abortRef.current = controller;
    return { epoch: epochRef.current, signal: controller.signal };
  }

  /** Remembers which turns of a chat are unfinished. True when one that was waited for, or `asked`, has prepared something. */
  function noteWaiting({ conversation, turns }: ShownChat["chat"], asked?: number): boolean {
    const watched = [...waitingIn(conversation.id), asked];
    const waiting = turns.filter((turn) => turn.status === "pending").map((turn) => turn.turn);
    if (waiting.length > 0) waitingRef.current.set(conversation.id, waiting);
    else waitingRef.current.delete(conversation.id);
    return turns.some((turn) => turn.proposalId !== null && watched.includes(turn.turn));
  }

  /** Puts a chat on screen as the server holds it. A question it holds leaves the message box, so it isn't asked twice. */
  function showChat({ chat, proposals }: ShownChat, back: TurnAttempt | null, asked?: number) {
    setConversationId(chat.conversation.id);
    setNextTurn(chat.conversation.lastTurn + 1);
    setEntries(entriesFromReload(chat.conversation.id, chat.turns, proposals));
    if (back) {
      setUnanswered(null);
      if (heldBy(back, chat)) setDraft((current) => (current.trim() === back.message ? "" : current));
    }
    // Nothing else tells the page: the answer that would have said so was cut off.
    if (noteWaiting(chat, asked)) emitProposalChanged(scope);
  }

  /** After an answer: see how earlier unfinished turns ended, and leave the rest of the thread alone. Quiet when it can't tell. */
  async function lookBack(id: string) {
    lookRef.current?.abort();
    const controller = new AbortController();
    lookRef.current = controller;
    const outcome = await readChat({ scope, target: { id }, waitingIn, signal: controller.signal }).catch(() => null);
    if (controller.signal.aborted || outcome?.kind !== "ok") return;
    const now = new Map(entriesFromReload(id, outcome.chat.turns, outcome.proposals).map((entry) => [entry.id, entry]));
    setEntries((prev) => prev.map((entry) => (entry.pending ? now.get(entry.id) ?? entry : entry)));
    if (noteWaiting(outcome.chat)) emitProposalChanged(scope);
  }

  /** Puts a question that wasn't answered back in the message box, unless something else was typed there. */
  function giveBack(attempt: TurnAttempt) {
    setUnanswered(attempt);
    setDraft((current) => (current.trim() ? current : attempt.message));
  }

  async function submitTurn(attempt: TurnAttempt) {
    const { epoch, signal } = startController();
    setPhase("asking");
    clearMessages();
    setUnanswered(null);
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
        // The server already holds a chat with this start key, asked differently. Asking again would only say so again.
        const other = outcome.status === 409 && !attempt.conversationId && attempt.startKey;
        setFailedAttempt(other ? { kind: "reload", target: { startKey: other } } : attempt);
        giveBack(attempt);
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
      if (waitingIn(outcome.data.conversation.id).length > 0) void lookBack(outcome.data.conversation.id);
    } catch {
      if (epochRef.current !== epoch) return;
      // Only Stop aborts a question in the same epoch: a venue or session change starts a new one.
      await settleStopped(attempt);
    } finally {
      settle(signal);
    }
  }

  /** After Stop, or Check again: show the chat as the server holds it, so the next question has the right number. */
  async function settleStopped(attempt: TurnAttempt, during: Phase = "stopping") {
    const { epoch, signal } = startController();
    setPhase(during);
    try {
      const outcome = await findStoppedTurn({
        scope, turn: attempt.turn, message: attempt.message, conversationId: attempt.conversationId, startKey: attempt.startKey,
        waiting: attempt.conversationId ? waitingIn(attempt.conversationId) : [], signal,
      });
      if (epochRef.current !== epoch) return;
      setPhase("idle");
      setPending(null);
      clearMessages();
      if (outcome.kind === "held") {
        showChat(outcome, attempt, attempt.turn);
        return;
      }
      if (outcome.kind === "other") {
        showChat(outcome, null);
        giveBack(attempt);
        setNotice(OTHER_CAME_FIRST);
        return;
      }
      giveBack(attempt);
      if (outcome.kind === "not-found") {
        // It may still reach the server; a new key keeps the next question out of that chat.
        if (!attempt.conversationId) setStartKey(createAssistantUuid());
        setNotice(NOT_FOUND);
        return;
      }
      // Not known, so the start key stays: the same question asked again finds the first one instead of a second chat.
      if (!outcome.conversationId) {
        setNotice(NOT_CHECKED);
        setFailedAttempt({ kind: "check", attempt });
        return;
      }
      setAlert({ kind: outcome.error.kind, message: outcome.error.message });
      setFailedAttempt({ kind: "check", attempt });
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

  async function reload(target: ChatTarget | null = conversationId ? { id: conversationId } : null) {
    if (!target || locked()) return;
    const back = unanswered && askedIn(unanswered, target) ? unanswered : null;
    const { epoch, signal } = startController();
    setPhase("reloading");
    clearMessages();
    try {
      const outcome = await readChat({ scope, target, waitingIn, signal });
      if (epochRef.current !== epoch) return;
      setPhase("idle");
      if (outcome.kind === "ok") {
        showChat(outcome, back);
        return;
      }
      const gone = outcome.status === 403 || outcome.status === 404;
      if (gone && target.id === conversationId) resetThread();
      if (!gone) setFailedAttempt({ kind: "reload", target });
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

  /**
   * A chat was forgotten in Past chats. It leaves the screen with everything
   * that could bring it back: a Retry, and its question in the message box.
   * `held` kept the state as it was while that took.
   */
  function chatForgotten(chat: PastChat) {
    const back = unanswered && askedIn(unanswered, chat) ? unanswered : null;
    if (back) {
      setUnanswered(null);
      setDraft((current) => (current.trim() === back.message ? "" : current));
    }
    if (conversationId ? chat.id === conversationId : chat.startKey === startKey) resetThread();
    else if (back || (failedAttempt?.kind === "reload" && failedAttempt.target.id === chat.id)) clearMessages();
    waitingRef.current.delete(chat.id);
  }

  function retry() {
    if (!failedAttempt || locked()) return;
    if (failedAttempt.kind === "turn") void submitTurn(failedAttempt);
    else if (failedAttempt.kind === "check") void settleStopped(failedAttempt.attempt, "reloading");
    else void reload(failedAttempt.target);
  }

  function updateProposal(entryId: string, updated: AnyProposalView) {
    setEntries((prev) => prev.map((item) => (item.id === entryId ? { ...item, proposal: updated } : item)));
    onProposalChanged?.();
  }

  return {
    conversationId, entries, pending, draft, setDraft, alert, notice: notice ?? (phase === "idle" ? stillFinishing(entries) : null),
    busy: phase === "asking" || phase === "stopping", stopping: phase === "stopping", locked: phase !== "idle" || held,
    canRetry: failedAttempt !== null, retryOpensChat: failedAttempt?.kind === "reload" && failedAttempt.target.id === undefined,
    canStartNew: conversationId !== null || entries.length > 0 || alert !== null || notice !== null || unanswered !== null,
    sendText, stop, reload, newChat, chatForgotten, retry, updateProposal,
  };
}
