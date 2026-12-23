"use client";

import { useRef, useState } from "react";

import type { AnyProposalView } from "@/domains/agents";
import { TURN_UNSURE_TEXT } from "@/domains/agents/conversation/conversation-state";
import {
  createAssistantUuid, sendAgentTurn,
  type AssistantEntityContext, type AssistantScope, type PastChat,
} from "./assistant-api";
import type { AssistantThreadEntry } from "./assistant-thread-item";
import { inOrder, moment, standingOf } from "./decision-order";
import { lostTurn } from "./lost-turn";
import { proposalCard, readChat, type ChatTarget, type ShownChat } from "./read-chat";
import { alsoAlone, askedIn, findOpen, goneFrom, heldBefore, leaveBehind, mayBeTaken, notFound, remember, settleWith, unanswered, wasInterrupted, wasLeft, withoutTurn, type OpenQuestion } from "./open-questions";
import { findStoppedTurn } from "./stopped-turn";
import { entriesFromReload, entryFromTurnResponse, withEntry } from "./thread-entries";
import {
  ANSWERED_BEFORE, LEFT_UNCHECKED, MAY_BE_EARLIER, NOT_CHECKED, NOT_FOUND, OTHER_CAME_FIRST, stillFinishing, type RemovedEntity, type TurnAttempt,
} from "./turn-attempt";
import { useCurrentDecisions } from "./use-current-decisions";
import { useDrafts, type Gone } from "./use-drafts";
import { useEarlierTurns } from "./use-earlier-turns";
import { useEndLostTurn } from "./use-end-lost-turn";
import { useLookBack } from "./use-look-back";
import { useOneRequest } from "./use-one-request";
import { useOverdueQuestion } from "./use-overdue-question";
import { useThreadMessages } from "./use-thread-messages";
import { noteRead, stopWaiting, waitingIn as waitingTurns, type WaitingTurns } from "./waiting-turns";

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
  const [entries, putEntries] = useState<AssistantThreadEntry[]>([]);
  /** The one way into the thread, so that what it says about a proposal never goes back in time. */
  const setEntries = (next: (entries: AssistantThreadEntry[]) => AssistantThreadEntry[]) => putEntries((now) => inOrder(now, next(now)));
  const [pending, setPending] = useState<PendingQuestion | null>(null);
  const drafts = useDrafts(), { draft } = drafts;
  const [phase, setPhase] = useState<Phase>("idle");
  const {
    alert, setAlert, notice, setNotice, failedAttempt, setFailedAttempt, edited, setEdited, clearMessages,
  } = useThreadMessages();
  // Questions without a known end. The server may hold one whose text is back in the message box.
  const [open, setOpen] = useState<OpenQuestion[]>([]);

  const waitingRef = useRef<WaitingTurns>(new Map());
  const waitingIn = (id: string) => waitingTurns(waitingRef.current, id);
  const overdue = useOverdueQuestion(open, conversationId, entries);
  const lost = lostTurn(open, conversationId, entries);
  const announce = useCurrentDecisions({ scope, shown, conversationId, entries, setEntries });
  const earlier = useEarlierTurns({ scope, conversationId, entries, setEntries });

  /** An empty chat with a new start key. The chat that was open stays on the server. */
  function resetThread() {
    setConversationId(null);
    setStartKey(createAssistantUuid());
    setNextTurn(1);
    putEntries([]);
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

  /** Leaves the questions that couldn't be checked behind with their chat, and says so. Returns those whose words must leave the message box. */
  function leave(questions: readonly OpenQuestion[]): Gone[] {
    const left = leaveBehind(questions);
    setOpen(left.open);
    if (left.unknown) setNotice(LEFT_UNCHECKED);
    return left.gone;
  }

  /** Makes a chat the open one. A chat that was started keeps its own words, and one started here takes the words along. `gone` were asked, or can't be. */
  function moveTo(id: string, key?: string, gone: readonly Gone[] = []) {
    const same = conversationId === null ? key === startKey : id === conversationId;
    drafts.move(conversationId, same ? conversationId : id, gone);
    setConversationId(id);
  }

  /** Puts a chat on screen as the server holds it, and settles the questions that were asked in it. */
  function showChat({ chat, proposals, asOf }: ShownChat, questions: readonly OpenQuestion[], startKey?: string, asked?: number) {
    const settled = settleWith(questions, chat, startKey), left = leave(settled.open);
    moveTo(chat.conversation.id, startKey, [...settled.taken, ...left]);
    setNextTurn(chat.conversation.lastTurn + 1);
    setEntries(() => entriesFromReload(chat.conversation.id, chat.turns, asOf, proposals));
    settled.answered.forEach(answered);
    if (settled.earlier) setNotice(MAY_BE_EARLIER);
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
      drafts.clear(conversationId, [goneFrom(attempt)]);
    }
    try {
      const outcome = await sendAgentTurn({
        scope,
        message: attempt.message,
        turn: attempt.turn,
        startKey: attempt.conversationId ? undefined : attempt.startKey,
        conversationId: attempt.conversationId,
        screen: attempt.screen,
        interrupted: wasInterrupted(open, attempt),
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
        setOpen(remember(open, attempt, sentAt, mayBeTaken(outcome), outcome.code === "changed"));
        giveBack(attempt);
        return;
      }
      const { conversation } = outcome.data;
      moveTo(conversation.id, attempt.startKey, [goneFrom(attempt)]);
      setNextTurn((current) => Math.max(current, conversation.turn + 1));
      if (outcome.data.replay && outcome.data.turn.status === "failed") {
        // It got no answer then, so the person has the words to ask again, unless something may have been prepared.
        if (outcome.data.message !== TURN_UNSURE_TEXT) drafts.fill(attempt.message);
      } else if (outcome.data.replay && findOpen(open, attempt)?.missing) setNotice(ANSWERED_BEFORE);
      setOpen(withoutTurn(open, attempt));
      if (outcome.data.replay ? outcome.data.turn.status === "answered" : outcome.data.result.kind !== "failed") answered(attempt);
      stopWaiting(waitingRef.current, conversation.id, conversation.turn);
      const next = entryFromTurnResponse(attempt.message, outcome.data, running.asOf, card);
      setEntries((prev) => withEntry(prev, next));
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
      // A confirmed card is read again too: the chat doesn't say whether an undo is allowed.
      const undoable = target.id === conversationId ? entries.filter((entry) => entry.proposal && standingOf(entry.proposal) === "executed").map((entry) => entry.turn) : [];
      const outcome = await readChat({ scope, target, waitingIn: (id) => [...waitingIn(id), ...undoable], signal });
      if (request.outOfDate(running)) return;
      setPhase("idle");
      if (outcome.kind === "ok") {
        showChat(outcome, open, target.startKey);
        return;
      }
      const gone = outcome.status === 403 || outcome.status === 404;
      if (gone && conversationId && target.id === conversationId) {
        // Nothing asked in it can be found out any more.
        const asked = open.map((item) => goneFrom(item.attempt)).filter((item) => item.chat === conversationId);
        // A refused chat still exists, so words typed in it wait for it and never start another one.
        if (outcome.status === 403) drafts.move(conversationId, null, asked);
        else {
          drafts.clear(conversationId, asked);
          drafts.drop(conversationId);
        }
        resetThread();
        leave(open);
        setOpen((now) => now.filter((item) => item.attempt.conversationId !== conversationId));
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
    drafts.clear(conversationId, back.map((item) => goneFrom(item.attempt)));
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

  const recover = useEndLostTurn({
    scope, request, onStart: () => { setPhase("reloading"); clearMessages(); }, onSettled: () => setPhase("idle"), onFailed: setAlert,
    onEnded: (entry, id, outcome) => {
      stopWaiting(waitingRef.current, id, entry.turn);
      setEntries((prev) => withEntry(prev, outcome.entry));
      if (outcome.prepared) announce();
      if (outcome.askAgain) drafts.fill(entry.personText);
    },
  });

  /** What the button beside the notice does. */
  function act() {
    if (notice?.action === "check") retry();
    else if (!notice && overdue) {
      if (!locked()) void submitTurn(overdue.attempt);
    } else if (said?.action === "recover" && lost && conversationId) {
      if (!locked()) void recover(lost, conversationId);
    } else void reload();
  }

  /** Takes in the answer to a decision, or only a card that was read at `readAt`. */
  function updateProposal(entryId: string, updated: AnyProposalView, readAt?: number) {
    const asOf = readAt ?? moment();
    setEntries((prev) => prev.map((item) => (item.id === entryId ? { ...item, proposal: updated, detailsMissing: undefined, asOf } : item)));
    if (readAt !== undefined) return;
    announce();
    onProposalChanged?.();
  }

  const said = notice ?? (phase === "idle" ? stillFinishing(entries, overdue?.attempt.turn ?? null, lost?.turn ?? null) : null);
  return {
    conversationId, entries, earlier, pending, draft, alert, notice: said,
    setDraft: (text: string) => { setEdited(true); drafts.setDraft(text); },
    busy: phase === "asking" || phase === "stopping", stopping: phase === "stopping", locked: phase !== "idle" || held,
    canRetry: failedAttempt !== null && !replaced, replaced, retryOpensChat: failedAttempt?.kind === "reload" && failedAttempt.target.id === undefined,
    /** What Retry sends, when the message box doesn't hold it. */
    retrySends: failedAttempt?.kind === "turn" && !replaced && draft.trim() !== failedAttempt.message ? failedAttempt.message : null,
    unanswered: unanswered(open, conversationId, entries, failedAttempt),
    /** The very questions that Retry and Send again would send as they were first asked. */
    resends: {
      retry: failedAttempt?.kind === "turn" && !replaced ? failedAttempt : null,
      overdue: said?.action === "resend" ? overdue?.attempt ?? null : null,
    },
    /** The earlier try that these words would send again as it was: from the message box, or from a starter button. */
    resendOf: (words: string) => (phase === "idle" ? heldBefore(open, asAsked(words.trim())) : null),
    /** Whether these words may already be on the server in a chat of their own, while Ask sends them to the open one. */
    alsoAlone: (words: string) => phase === "idle" && alsoAlone(open, asAsked(words.trim())),
    /** False once a new chat was started since: it wouldn't ask the same words afresh. */
    canAskAfresh: (attempt: TurnAttempt | null) => attempt !== null && !wasLeft(open, attempt),
    canStartNew: conversationId !== null || entries.length > 0 || alert !== null || notice !== null || open.some((item) => item.missing && !item.left),
    sendText, stop, reload, newChat, chatForgotten, retry, act, updateProposal,
  };
}
