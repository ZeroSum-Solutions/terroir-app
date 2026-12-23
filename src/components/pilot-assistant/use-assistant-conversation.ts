"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { AnyProposalView } from "@/domains/agents";
import { emitProposalChanged } from "@/lib/pilot/assistant-events";
import {
  createAssistantUuid, sendAgentTurn,
  type AssistantApiErrorKind, type AssistantEntityContext, type AssistantScope, type PastChat,
} from "./assistant-api";
import type { AssistantThreadEntry } from "./assistant-thread-item";
import { proposalCard, readChat, type ChatTarget, type ShownChat } from "./read-chat";
import { askedIn, findOpen, heldBefore, leaveBehind, mayBeTaken, remember, settleWith, unanswered, withoutTurn, type OpenQuestion } from "./open-questions";
import { findStoppedTurn } from "./stopped-turn";
import { entriesFromReload, entryFromTurnResponse } from "./thread-entries";
import {
  LEFT_UNCHECKED, NOT_CHECKED, NOT_FOUND, OTHER_CAME_FIRST, stillFinishing, type FailedAttempt, type RemovedEntity, type ThreadNotice, type TurnAttempt,
} from "./turn-attempt";
import { useOverdueQuestion } from "./use-overdue-question";
import { noteRead, stopWaiting, waitingIn as waitingTurns, type WaitingTurns } from "./waiting-turns";

export type AlertBanner = { kind: AssistantApiErrorKind; message: string };
/** The question on its way to an answer. Shown at once, never stored in the browser. */
export type PendingQuestion = { turn: number; personText: string };

type Phase = "idle" | "asking" | "stopping" | "reloading";

export function useAssistantConversation(params: {
  scope: AssistantScope;
  route: string;
  selectedEntity: AssistantEntityContext | null;
  /** What the person took off their next question, until a question asked without it is answered. */
  removed?: RemovedEntity | null;
  onRemovalUsed?: (removed: RemovedEntity) => void;
  onProposalChanged?: () => void;
  /** True while a chat is being forgotten: nothing may be asked in it or opened until that is over. */
  held?: boolean;
}) {
  const { scope, route, selectedEntity, removed = null, onRemovalUsed, onProposalChanged, held = false } = params;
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
  // Questions without a known end. The server may hold one whose text is back in the message box.
  const [open, setOpen] = useState<OpenQuestion[]>([]);

  const epochRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  // A quiet look at earlier turns after an answer. It locks nothing, so it has a controller of its own.
  const lookRef = useRef<AbortController | null>(null);
  const waitingRef = useRef<WaitingTurns>(new Map());
  const waitingIn = (id: string) => waitingTurns(waitingRef.current, id);
  const overdue = useOverdueQuestion(open, conversationId, entries);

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
    setOpen([]);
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
    // What it would find is out of date once anything else is asked or read.
    lookRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    return { epoch: epochRef.current, signal: controller.signal };
  }

  /** Takes questions out of the message box, so none of them is asked twice. */
  function clearFromBox(messages: readonly string[]) {
    if (messages.length > 0) setDraft((current) => (messages.includes(current.trim()) ? "" : current));
  }

  /** Only an answer uses up a removal, and only the one its question was asked with. */
  function answered(attempt: TurnAttempt) {
    if (attempt.removed) onRemovalUsed?.(attempt.removed);
  }

  /** Leaves the questions that couldn't be checked behind with their chat, and says so. */
  function leave(questions: readonly OpenQuestion[]) {
    const left = leaveBehind(questions);
    setOpen(left.open);
    clearFromBox(left.lost);
    if (left.lost.length > 0) setNotice(LEFT_UNCHECKED);
  }

  /** Puts a chat on screen as the server holds it, and settles the questions that were asked in it. */
  function showChat({ chat, proposals }: ShownChat, questions: readonly OpenQuestion[], startKey?: string, asked?: number) {
    setConversationId(chat.conversation.id);
    setNextTurn(chat.conversation.lastTurn + 1);
    setEntries(entriesFromReload(chat.conversation.id, chat.turns, proposals));
    const settled = settleWith(questions, chat, startKey);
    clearFromBox(settled.taken);
    settled.answered.forEach(answered);
    leave(settled.open);
    // Nothing else tells the page: the answer that would have said so was cut off.
    if (noteRead(waitingRef.current, chat, asked)) emitProposalChanged(scope);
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
    if (noteRead(waitingRef.current, outcome.chat, undefined, true)) emitProposalChanged(scope);
  }

  /** Puts a question that wasn't answered back in the message box, unless something else was typed there or the thread shows it. */
  function giveBack(attempt: TurnAttempt) {
    if (!findOpen(open, attempt)?.held) setDraft((current) => (current.trim() ? current : attempt.message));
  }

  async function submitTurn(attempt: TurnAttempt) {
    const { epoch, signal } = startController();
    const sentAt = Date.now();
    setPhase("asking");
    clearMessages();
    if (!findOpen(open, attempt)?.held) {
      setPending({ turn: attempt.turn, personText: attempt.message });
      clearFromBox([attempt.message]);
    }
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
      // An answer given before comes without its proposal, so that is loaded to be confirmed here.
      const replayed = outcome.kind === "ok" && outcome.data.replay ? outcome.data.turn.proposalId : null;
      const card = replayed ? await proposalCard(replayed, scope, signal) : null;
      if (epochRef.current !== epoch) return;
      setPhase("idle");
      setPending(null);
      if (outcome.kind !== "ok") {
        setAlert({ kind: outcome.kind, message: outcome.message });
        // The server already holds a chat with this start key, asked differently. Asking again would only say so again.
        const other = outcome.code === "changed" && !attempt.conversationId && attempt.startKey;
        setFailedAttempt(other ? { kind: "reload", target: { startKey: other } } : attempt);
        setOpen(remember(open, attempt, sentAt, mayBeTaken(outcome)));
        giveBack(attempt);
        return;
      }
      const { conversation } = outcome.data;
      setConversationId(conversation.id);
      setNextTurn((current) => Math.max(current, conversation.turn + 1));
      setOpen(withoutTurn(open, attempt));
      if (outcome.data.replay ? outcome.data.turn.status === "answered" : outcome.data.result.kind !== "failed") answered(attempt);
      stopWaiting(waitingRef.current, conversation.id, conversation.turn);
      setEntries((prev) => {
        const next = entryFromTurnResponse(attempt.message, outcome.data, card);
        const index = prev.findIndex((item) => item.id === next.id);
        return index >= 0 ? prev.map((item, i) => (i === index ? next : item)) : [...prev, next];
      });
      const prepared = outcome.data.replay ? replayed : outcome.data.result.kind === "proposal" && outcome.data.result.proposal.id;
      if (prepared) emitProposalChanged(scope);
      if (waitingIn(conversation.id).length > 0) void lookBack(conversation.id);
    } catch {
      if (epochRef.current !== epoch) return;
      // Only Stop aborts a question in the same epoch: a venue or session change starts a new one.
      await settleStopped(attempt, sentAt);
    } finally {
      settle(signal);
    }
  }

  /** After Stop, or Check again: show the chat as the server holds it, so the next question has the right number. */
  async function settleStopped(attempt: TurnAttempt, sentAt: number, during: Phase = "stopping") {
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
      // Not found is an answer: an earlier try of this turn isn't there either.
      const questions = outcome.kind === "not-found"
        ? remember(withoutTurn(open, attempt), attempt, sentAt, false) : remember(open, attempt, sentAt, true);
      if (outcome.kind === "held") {
        showChat(outcome, questions, attempt.startKey, attempt.turn);
        return;
      }
      if (outcome.kind === "other") {
        showChat(outcome, questions, attempt.startKey);
        giveBack(attempt);
        setNotice(OTHER_CAME_FIRST);
        return;
      }
      setOpen(questions);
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
        setFailedAttempt({ kind: "check", attempt, sentAt });
        return;
      }
      setAlert({ kind: outcome.error.kind, message: outcome.error.message });
      setFailedAttempt({ kind: "check", attempt, sentAt });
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

  /** The question as it would be asked now. */
  function asAsked(message: string): TurnAttempt {
    return {
      kind: "turn", turn: nextTurn, message, startKey: conversationId ? undefined : startKey, conversationId: conversationId ?? undefined,
      screen: selectedEntity ? { route, entity: { kind: selectedEntity.kind, id: selectedEntity.id } } : { route },
      about: selectedEntity, removed,
    };
  }

  function sendText(rawText: string) {
    const message = rawText.trim();
    if (!message || locked()) return;
    const attempt = asAsked(message);
    void submitTurn(heldBefore(open, attempt) ?? attempt);
  }

  async function reload(target: ChatTarget | null = conversationId ? { id: conversationId } : null) {
    if (!target || locked()) return;
    const { epoch, signal } = startController();
    setPhase("reloading");
    clearMessages();
    try {
      const outcome = await readChat({ scope, target, waitingIn, signal });
      if (epochRef.current !== epoch) return;
      setPhase("idle");
      if (outcome.kind === "ok") {
        showChat(outcome, open, target.startKey);
        return;
      }
      const gone = outcome.status === 403 || outcome.status === 404;
      if (gone && target.id === conversationId) {
        resetThread();
        leave(open);
      }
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
    if (locked()) return;
    resetThread();
    leave(open);
  }

  /**
   * A chat was forgotten in Past chats. It leaves the screen with everything
   * that could bring it back: a Retry, and its question in the message box.
   * `held` kept the state as it was while that took.
   */
  function chatForgotten(chat: PastChat) {
    const back = open.filter((item) => askedIn(item.attempt, chat));
    setOpen(open.filter((item) => !back.includes(item)));
    clearFromBox(back.map((item) => item.attempt.message));
    if (conversationId ? chat.id === conversationId : chat.startKey === startKey) resetThread();
    else if (back.length > 0 || (failedAttempt?.kind === "reload" && failedAttempt.target.id === chat.id)) clearMessages();
    waitingRef.current.delete(chat.id);
  }

  function retry() {
    if (!failedAttempt || locked()) return;
    if (failedAttempt.kind === "turn") void submitTurn(failedAttempt);
    else if (failedAttempt.kind === "check") void settleStopped(failedAttempt.attempt, failedAttempt.sentAt, "reloading");
    else void reload(failedAttempt.target);
  }

  /** What the button beside the notice does. */
  function act() {
    if (notice?.action === "check") retry();
    else if (!notice && overdue) {
      if (!locked()) void submitTurn(overdue.attempt);
    } else void reload();
  }

  function updateProposal(entryId: string, updated: AnyProposalView) {
    setEntries((prev) => prev.map((item) => (item.id === entryId ? { ...item, proposal: updated } : item)));
    onProposalChanged?.();
  }

  const said = notice ?? (phase === "idle" ? stillFinishing(entries, overdue?.attempt.turn ?? null) : null);
  return {
    conversationId, entries, pending, draft, setDraft, alert, notice: said,
    busy: phase === "asking" || phase === "stopping", stopping: phase === "stopping", locked: phase !== "idle" || held,
    unanswered: unanswered(open, conversationId, entries, failedAttempt), canRetry: failedAttempt !== null, retryOpensChat: failedAttempt?.kind === "reload" && failedAttempt.target.id === undefined,
    /** The very questions that Retry and Send again would send as they were first asked. */
    resends: {
      retry: failedAttempt?.kind === "turn" ? failedAttempt : null,
      overdue: said?.action === "resend" ? overdue?.attempt ?? null : null,
    },
    /** The earlier try that these words would send again as it was: from the message box, or from a starter button. */
    resendOf: (words: string) => (phase === "idle" ? heldBefore(open, asAsked(words.trim())) : null),
    canStartNew: conversationId !== null || entries.length > 0 || alert !== null || notice !== null,
    sendText, stop, reload, newChat, chatForgotten, retry, act, updateProposal,
  };
}
