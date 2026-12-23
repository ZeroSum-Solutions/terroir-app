"use client";

import { useRef, useState } from "react";

import type { AnyProposalView } from "@/domains/agents";
import {
  createAssistantUuid, sendAgentTurn,
  type AssistantApiErrorKind, type AssistantEntityContext, type AssistantScope, type PastChat,
} from "./assistant-api";
import type { AssistantThreadEntry } from "./assistant-thread-item";
import { endLostTurn, lostTurn } from "./lost-turn";
import { proposalCard, readChat, type ChatTarget, type ShownChat } from "./read-chat";
import { askedIn, findOpen, heldBefore, leaveBehind, mayBeTaken, notFound, remember, settleWith, wasLeft, withoutTurn, type OpenQuestion } from "./open-questions";
import { findStoppedTurn } from "./stopped-turn";
import { entriesFromReload, entryFromTurnResponse } from "./thread-entries";
import {
  ANSWERED_BEFORE, LEFT_UNCHECKED, NOT_CHECKED, NOT_FOUND, OPENED_ITS_OWN, OTHER_CAME_FIRST, stillFinishing, type FailedAttempt, type RemovedEntity, type ThreadNotice, type TurnAttempt,
} from "./turn-attempt";
import { useCurrentDecisions } from "./use-current-decisions";
import { useDrafts } from "./use-drafts";
import { useEarlierTurns } from "./use-earlier-turns";
import { useLookBack } from "./use-look-back";
import { useOneRequest } from "./use-one-request";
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
  /** Whether the person can see the thread. What it says about proposals is brought up to date each time it is shown. */
  shown?: boolean;
}) {
  const { scope, route, selectedEntity, removed = null, onRemovalUsed, onProposalChanged, held = false, shown = true } = params;
  const scopeKey = `${scope.businessId}\0${scope.venueId}`;

  const [trackedScopeKey, setTrackedScopeKey] = useState(scopeKey);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [startKey, setStartKey] = useState<string>(() => createAssistantUuid());
  const [nextTurn, setNextTurn] = useState(1);
  const [entries, setEntries] = useState<AssistantThreadEntry[]>([]);
  const [pending, setPending] = useState<PendingQuestion | null>(null);
  const drafts = useDrafts(), { draft } = drafts;
  const [phase, setPhase] = useState<Phase>("idle");
  const [alert, setAlert] = useState<AlertBanner | null>(null);
  const [notice, setNotice] = useState<ThreadNotice | null>(null);
  const [failedAttempt, setFailedAttempt] = useState<FailedAttempt | null>(null);
  // Whether the person typed since it failed. A starter button can fail while other words wait in the box.
  const [edited, setEdited] = useState(false);
  // Questions without a known end. The server may hold one whose text is back in the message box.
  const [open, setOpen] = useState<OpenQuestion[]>([]);

  const waitingRef = useRef<WaitingTurns>(new Map());
  const waitingIn = (id: string) => waitingTurns(waitingRef.current, id);
  const overdue = useOverdueQuestion(open, conversationId, entries);
  const lost = lostTurn(open, conversationId, entries);
  const announce = useCurrentDecisions({ scope, shown, conversationId, entries, setEntries });
  const earlier = useEarlierTurns({ scope, conversationId, entries, setEntries });

  function clearMessages() {
    setAlert(null);
    setNotice(null);
    setFailedAttempt(null);
    setEdited(false);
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
    drafts.reset();
    setOpen([]);
    setPhase("idle");
  }

  // Critical invariant: switching businessId or venueId synchronously clears prior venue state.
  if (trackedScopeKey !== scopeKey) {
    setTrackedScopeKey(scopeKey);
    resetAll();
  }

  const earlierEnds = useLookBack({
    scope, waitingIn, setEntries, onRead: (chat) => { if (noteRead(waitingRef.current, chat, undefined, true)) announce(); },
  });
  const request = useOneRequest(scopeKey, {
    // What it would find is out of date once anything else is asked or read.
    onStart: earlierEnds.abort,
    onEpoch: () => { earlierEnds.abort(); waitingRef.current.clear(); },
    onSessionChange: resetAll,
  });
  const locked = () => request.running() || phase !== "idle" || held;

  /** Only an answer uses up a removal, and only the one its question was asked with. */
  function answered(attempt: TurnAttempt) {
    if (attempt.removed) onRemovalUsed?.(attempt.removed);
  }

  /** Leaves the questions that couldn't be checked behind with their chat, and says so. Returns their words, which must leave the message box. */
  function leave(questions: readonly OpenQuestion[]): string[] {
    const left = leaveBehind(questions);
    setOpen(left.open);
    if (left.lost.length > 0) setNotice(LEFT_UNCHECKED);
    return left.lost;
  }

  /** Makes a chat the open one. A chat that was started keeps its own words, and one started here takes the words along. `gone` were asked, or can't be. */
  function moveTo(id: string, key?: string, gone: readonly string[] = []) {
    const same = conversationId === null ? key === startKey : id === conversationId;
    drafts.move(conversationId, same ? conversationId : id, gone);
    setConversationId(id);
  }

  /** Puts a chat on screen as the server holds it, and settles the questions that were asked in it. */
  function showChat({ chat, proposals }: ShownChat, questions: readonly OpenQuestion[], startKey?: string, asked?: number) {
    const settled = settleWith(questions, chat, startKey), left = leave(settled.open);
    moveTo(chat.conversation.id, startKey, [...settled.taken, ...left]);
    setNextTurn(chat.conversation.lastTurn + 1);
    setEntries(entriesFromReload(chat.conversation.id, chat.turns, proposals));
    settled.answered.forEach(answered);
    // Nothing else tells the page: the answer that would have said so was cut off.
    if (noteRead(waitingRef.current, chat, asked)) announce();
  }

  /** Puts a question that wasn't answered back in the message box, unless something else was typed there or the thread shows it. */
  function giveBack(attempt: TurnAttempt) {
    if (!findOpen(open, attempt)?.held) drafts.fill(attempt.message);
  }

  async function submitTurn(attempt: TurnAttempt) {
    const running = request.start(), { signal, at: sentAt } = running;
    setPhase("asking");
    clearMessages();
    if (!findOpen(open, attempt)?.held) {
      setPending({ turn: attempt.turn, personText: attempt.message });
      drafts.clear([attempt.message]);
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
      if (request.outOfDate(running)) return;
      // An answer given before comes without its proposal, so that is loaded to be confirmed here.
      const replayed = outcome.kind === "ok" && outcome.data.replay ? outcome.data.turn.proposalId : null;
      const card = replayed ? await proposalCard(replayed, scope, signal) : null;
      if (request.outOfDate(running)) return;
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
      // A first question that was asked before has a chat of its own, whatever is open now.
      const elsewhere = conversationId !== null && conversation.id !== conversationId;
      moveTo(conversation.id, attempt.startKey, [attempt.message]);
      setNextTurn((current) => (elsewhere ? conversation.turn + 1 : Math.max(current, conversation.turn + 1)));
      if (elsewhere) setNotice(OPENED_ITS_OWN);
      else if (outcome.data.replay && findOpen(open, attempt)?.missing) setNotice(ANSWERED_BEFORE);
      setOpen(withoutTurn(open, attempt));
      if (outcome.data.replay ? outcome.data.turn.status === "answered" : outcome.data.result.kind !== "failed") answered(attempt);
      stopWaiting(waitingRef.current, conversation.id, conversation.turn);
      setEntries((prev) => {
        const next = entryFromTurnResponse(attempt.message, outcome.data, card);
        if (elsewhere) return [next];
        const index = prev.findIndex((item) => item.id === next.id);
        return index >= 0 ? prev.map((item, i) => (i === index ? next : item)) : [...prev, next];
      });
      const prepared = outcome.data.replay ? replayed : outcome.data.result.kind === "proposal" && outcome.data.result.proposal.id;
      if (prepared) announce();
      if (waitingIn(conversation.id).length > 0) void earlierEnds.look(conversation.id);
    } catch {
      if (request.outOfDate(running)) return;
      // Only Stop aborts a question in the same epoch: a venue or session change starts a new one.
      await settleStopped(attempt, sentAt);
    } finally {
      request.settle(running);
    }
  }

  /** After Stop, or Check again: show the chat as the server holds it, so the next question has the right number. */
  async function settleStopped(attempt: TurnAttempt, sentAt: number, during: Phase = "stopping") {
    const running = request.start(), { signal } = running;
    setPhase(during);
    try {
      const outcome = await findStoppedTurn({
        scope, turn: attempt.turn, message: attempt.message, conversationId: attempt.conversationId, startKey: attempt.startKey,
        waiting: attempt.conversationId ? waitingIn(attempt.conversationId) : [], signal,
      });
      if (request.outOfDate(running)) return;
      setPhase("idle");
      setPending(null);
      clearMessages();
      const questions = outcome.kind === "not-found" ? notFound(open, attempt, sentAt) : remember(open, attempt, sentAt, true);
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
      if (request.outOfDate(running)) return;
      setPhase("idle");
      setPending(null);
    } finally {
      request.settle(running);
    }
  }

  function stop() {
    if (phase !== "asking" || !request.running()) return;
    setPhase("stopping");
    request.abort();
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
    const running = request.start(), { signal } = running;
    setPhase("reloading");
    clearMessages();
    try {
      const outcome = await readChat({ scope, target, waitingIn, signal });
      if (request.outOfDate(running)) return;
      setPhase("idle");
      if (outcome.kind === "ok") {
        showChat(outcome, open, target.startKey);
        return;
      }
      const gone = outcome.status === 403 || outcome.status === 404;
      if (gone && target.id === conversationId) {
        if (conversationId) drafts.drop(conversationId);
        resetThread();
        drafts.clear(leave(open));
      }
      if (!gone) setFailedAttempt({ kind: "reload", target });
      setAlert({ kind: outcome.kind, message: outcome.message });
    } catch {
      if (request.outOfDate(running)) return;
      setPhase("idle");
    } finally {
      request.settle(running);
    }
  }

  /** Starts an empty chat. Nothing is deleted: the chat that was open is in Past chats. */
  function newChat() {
    if (locked()) return;
    resetThread();
    drafts.move(conversationId, null, leave(open));
  }

  /**
   * A chat was forgotten in Past chats. It leaves the screen with everything
   * that could bring it back: a Retry, and its question in the message box.
   * `held` kept the state as it was while that took.
   */
  function chatForgotten(chat: PastChat) {
    const back = open.filter((item) => askedIn(item.attempt, chat));
    setOpen(open.filter((item) => !back.includes(item)));
    drafts.clear(back.map((item) => item.attempt.message));
    drafts.drop(chat.id);
    if (conversationId ? chat.id === conversationId : chat.startKey === startKey) resetThread();
    else if (back.length > 0 || (failedAttempt?.kind === "reload" && failedAttempt.target.id === chat.id)) clearMessages();
    waitingRef.current.delete(chat.id);
  }

  /** The question that failed was changed in the message box since, so Ask sends what is there and Retry must not send what was. */
  const replaced = failedAttempt?.kind === "turn" && edited && !findOpen(open, failedAttempt)?.held
    && draft.trim() !== "" && draft.trim() !== failedAttempt.message;

  function retry() {
    if (!failedAttempt || replaced || locked()) return;
    if (failedAttempt.kind === "turn") void submitTurn(failedAttempt);
    else if (failedAttempt.kind === "check") void settleStopped(failedAttempt.attempt, failedAttempt.sentAt, "reloading");
    else void reload(failedAttempt.target);
  }

  /** Ends a turn that was left unfinished, and shows what came of it in its place. */
  async function recover(entry: AssistantThreadEntry, id: string) {
    const running = request.start(), { signal } = running;
    setPhase("reloading");
    clearMessages();
    try {
      const outcome = await endLostTurn(scope, id, entry, signal);
      if (request.outOfDate(running)) return;
      setPhase("idle");
      if (outcome.kind !== "ended") return setAlert({ kind: outcome.kind, message: outcome.message });
      stopWaiting(waitingRef.current, id, entry.turn);
      setEntries((prev) => prev.map((item) => (item.id === entry.id ? outcome.entry : item)));
      if (outcome.prepared) announce();
      if (outcome.askAgain) drafts.fill(entry.personText);
    } catch {
      if (!request.outOfDate(running)) setPhase("idle");
    } finally {
      request.settle(running);
    }
  }

  /** What the button beside the notice does. */
  function act() {
    if (notice?.action === "check") retry();
    else if (!notice && overdue) {
      if (!locked()) void submitTurn(overdue.attempt);
    } else if (said?.action === "recover" && lost && conversationId) {
      if (!locked()) void recover(lost, conversationId);
    } else void reload();
  }

  function updateProposal(entryId: string, updated: AnyProposalView) {
    setEntries((prev) => prev.map((item) => (item.id === entryId ? { ...item, proposal: updated } : item)));
    announce();
    onProposalChanged?.();
  }

  const said = notice ?? (phase === "idle" ? stillFinishing(entries, overdue?.attempt.turn ?? null, lost?.turn ?? null) : null);
  return {
    conversationId, entries, earlier, pending, draft, alert, notice: said,
    setDraft: (text: string) => { setEdited(true); drafts.setDraft(text); },
    busy: phase === "asking" || phase === "stopping", stopping: phase === "stopping", locked: phase !== "idle" || held,
    canRetry: failedAttempt !== null && !replaced, replaced, retryOpensChat: failedAttempt?.kind === "reload" && failedAttempt.target.id === undefined,
    /** The very questions that Retry and Send again would send as they were first asked. */
    resends: {
      retry: failedAttempt?.kind === "turn" && !replaced ? failedAttempt : null,
      overdue: said?.action === "resend" ? overdue?.attempt ?? null : null,
    },
    /** The earlier try that these words would send again as it was: from the message box, or from a starter button. */
    resendOf: (words: string) => (phase === "idle" ? heldBefore(open, asAsked(words.trim())) : null),
    /** False once a new chat was started since: it wouldn't ask the same words afresh. */
    canAskAfresh: (attempt: TurnAttempt | null) => attempt !== null && !wasLeft(open, attempt),
    canStartNew: conversationId !== null || entries.length > 0 || alert !== null || notice !== null,
    sendText, stop, reload, newChat, chatForgotten, retry, act, updateProposal,
  };
}
