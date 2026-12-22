"use client";

import { useEffect, useRef, useState } from "react";

import type { AnyProposalView } from "@/domains/agents";
import { emitProposalChanged } from "@/lib/pilot/assistant-events";
import {
  createAssistantUuid, forgetConversation, reloadConversation, sendAgentTurn,
  type AssistantApiErrorKind, type AssistantEntityContext, type AssistantScope, type AssistantScreen,
  type ReloadedTurn, type TurnSuccessData,
} from "./assistant-api";
import { classifyReadStateBadge, type AssistantThreadEntry } from "./assistant-thread-item";

export type AlertBanner = { kind: AssistantApiErrorKind; message: string };

type FailedAttempt =
  | { kind: "turn"; turn: number; message: string; startKey?: string; conversationId?: string; screen: AssistantScreen }
  | { kind: "reload"; conversationId: string };

function entryFromTurnResponse(personText: string, data: TurnSuccessData): AssistantThreadEntry {
  const id = `${data.conversation.id}:${data.conversation.turn}`;
  if (data.replay) {
    return {
      id,
      turn: data.conversation.turn,
      personText: data.turn.personText || personText,
      replyText: data.message,
      reloadedProposal: data.turn.proposalId ? { id: data.turn.proposalId, status: null } : undefined,
    };
  }
  const { result } = data;
  return {
    id,
    turn: data.conversation.turn,
    personText,
    replyText: data.message,
    readStateBadge: classifyReadStateBadge(result),
    evidence: result.kind === "answer" ? result.evidence : undefined,
    proposal: result.kind === "proposal" ? result.proposal : undefined,
  };
}

function entriesFromReload(conversationId: string, turns: ReloadedTurn[]): AssistantThreadEntry[] {
  return turns.map((turn) => ({
    id: `${conversationId}:${turn.turn}`,
    turn: turn.turn,
    personText: turn.personText,
    replyText: turn.replyText ?? "No reply recorded.",
    readStateBadge: turn.resultKind === "failed" || turn.resultKind === "refused" ? "unavailable" : undefined,
    reloadedProposal: turn.proposalId ? { id: turn.proposalId, status: turn.proposalStatus } : undefined,
  }));
}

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
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [alert, setAlert] = useState<AlertBanner | null>(null);
  const [failedAttempt, setFailedAttempt] = useState<FailedAttempt | null>(null);

  const epochRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  // Critical invariant: switching businessId or venueId synchronously clears prior venue state.
  if (trackedScopeKey !== scopeKey) {
    setTrackedScopeKey(scopeKey);
    setConversationId(null);
    setStartKey(createAssistantUuid());
    setNextTurn(1);
    setEntries([]);
    setDraft("");
    setBusy(false);
    setReloading(false);
    setForgetting(false);
    setAlert(null);
    setFailedAttempt(null);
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
  useEffect(() => {
    const onSessionChanged = () => {
      epochRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      setConversationId(null);
      setStartKey(createAssistantUuid());
      setNextTurn(1);
      setEntries([]);
      setDraft("");
      setBusy(false);
      setReloading(false);
      setForgetting(false);
      setAlert(null);
      setFailedAttempt(null);
    };
    window.addEventListener("terroir:session-changed", onSessionChanged);
    return () => window.removeEventListener("terroir:session-changed", onSessionChanged);
  }, []);

  // Set before React can redraw, so a second Enter in the same moment finds the first request and stops.
  const underWay = () => abortRef.current !== null;
  function settle(signal: AbortSignal) {
    if (abortRef.current?.signal === signal) abortRef.current = null;
  }

  function startController(): { epoch: number; signal: AbortSignal } {
    const controller = new AbortController();
    abortRef.current = controller;
    return { epoch: epochRef.current, signal: controller.signal };
  }

  async function submitTurn(attempt: Extract<FailedAttempt, { kind: "turn" }>) {
    const { epoch, signal } = startController();
    setBusy(true);
    setAlert(null);
    setFailedAttempt(null);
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
      setBusy(false);
      if (outcome.kind !== "ok") {
        setAlert({ kind: outcome.kind, message: outcome.message });
        setFailedAttempt(attempt);
        return;
      }
      setConversationId(outcome.data.conversation.id);
      setNextTurn(outcome.data.conversation.turn + 1);
      setEntries((prev) => {
        const next = entryFromTurnResponse(attempt.message, outcome.data);
        const index = prev.findIndex((item) => item.id === next.id);
        return index >= 0 ? prev.map((item, i) => (i === index ? next : item)) : [...prev, next];
      });
      setDraft("");
      if (!outcome.data.replay && outcome.data.result.kind === "proposal" && outcome.data.result.proposal.id) {
        emitProposalChanged(scope);
      }
    } catch {
      if (epochRef.current !== epoch) return;
      setBusy(false);
    } finally {
      settle(signal);
    }
  }

  function sendText(rawText: string) {
    const message = rawText.trim();
    if (!message || underWay() || busy || reloading || forgetting) return;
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
    if (!targetId || underWay() || busy || reloading || forgetting) return;
    const { epoch, signal } = startController();
    setReloading(true);
    setAlert(null);
    setFailedAttempt(null);
    try {
      const outcome = await reloadConversation({ scope, conversationId: targetId, signal });
      if (epochRef.current !== epoch) return;
      setReloading(false);
      if (outcome.kind !== "ok") {
        setAlert({ kind: outcome.kind, message: outcome.message });
        setFailedAttempt({ kind: "reload", conversationId: targetId });
        return;
      }
      setConversationId(outcome.data.conversation.id);
      setNextTurn(outcome.data.conversation.lastTurn + 1);
      setEntries(entriesFromReload(outcome.data.conversation.id, outcome.data.turns));
    } catch {
      if (epochRef.current !== epoch) return;
      setReloading(false);
    } finally {
      settle(signal);
    }
  }

  async function forget() {
    if (underWay() || busy || reloading || forgetting) return;
    if (!conversationId) {
      setStartKey(createAssistantUuid());
      setNextTurn(1);
      setEntries([]);
      setAlert(null);
      setFailedAttempt(null);
      return;
    }
    const { epoch, signal } = startController();
    setForgetting(true);
    setAlert(null);
    try {
      const outcome = await forgetConversation({ scope, conversationId, signal });
      if (epochRef.current !== epoch) return;
      setForgetting(false);
      if (outcome.kind !== "ok" && outcome.kind !== "conflict") {
        setAlert({ kind: outcome.kind, message: outcome.message });
        return;
      }
      setConversationId(null);
      setStartKey(createAssistantUuid());
      setNextTurn(1);
      setEntries([]);
      setFailedAttempt(null);
    } catch {
      if (epochRef.current !== epoch) return;
      setForgetting(false);
    } finally {
      settle(signal);
    }
  }

  function retry() {
    if (!failedAttempt || underWay() || busy || reloading || forgetting) return;
    if (failedAttempt.kind === "turn") void submitTurn(failedAttempt);
    else void reload(failedAttempt.conversationId);
  }

  function updateProposal(entryId: string, updated: AnyProposalView) {
    setEntries((prev) => prev.map((item) => (item.id === entryId ? { ...item, proposal: updated } : item)));
    onProposalChanged?.();
  }

  return {
    conversationId, entries, draft, setDraft, busy, reloading, forgetting,
    alert, canRetry: failedAttempt !== null, sendText, reload, forget, retry, updateProposal,
  };
}
