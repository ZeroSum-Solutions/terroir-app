import { z } from "zod";

import { anyProposalViewSchema, type AnyProposalView } from "@/domains/agents";
import type { StoredTurn, TurnResult } from "@/domains/agents/conversation";
import { readFetch } from "@/lib/pilot/read-fetch";

export type AssistantScope = { businessId: string; venueId: string; venueName?: string };
export type AssistantEntityKind = "bottle" | "wine" | "package" | "delivery" | "count";
export type AssistantEntityContext = { kind: AssistantEntityKind; id: string; label?: string };
export type AssistantScreen = { route: string; entity?: { kind: AssistantEntityKind; id: string } };
export type AssistantApiErrorKind = "signed-out" | "denied" | "conflict" | "unavailable";
/** `code` is the server's own name for a refusal, when it gives one. */
export type AssistantApiErrorOutcome = { kind: AssistantApiErrorKind; message: string; status?: number; code?: string };
export type AssistantApiOutcome<T> = { kind: "ok"; data: T } | AssistantApiErrorOutcome;
export type ConversationRef = { id: string; turn: number };
/** `overdue` marks a turn left unfinished for so long that its first attempt is presumed lost. */
export type ReloadedTurn = StoredTurn & { proposalStatus: string | null; proposalUndoState?: string | null; overdue?: boolean };
export type ProposalDecisionAction = "confirm" | "reject" | "undo";

export type TurnSuccessData =
  | { scope: { businessId: string; venueId: string }; conversation: ConversationRef; replay?: false; result: TurnResult; message: string }
  | { scope: { businessId: string; venueId: string }; conversation: ConversationRef; replay: true; turn: StoredTurn; message: string };

export type ReloadConversationData = {
  scope: { businessId: string; venueId: string };
  conversation: { id: string; lastTurn: number };
  turns: ReloadedTurn[];
};

/** One of the person's own chats here. `startKey` is the key this browser made when it asked the first question. */
export type PastChat = { id: string; startKey: string; createdAt: string; lastTurn: number; firstQuestion: string };

export type ForgetConversationData = {
  scope: { businessId: string; venueId: string };
  conversation: { id: string };
  forgotten: boolean;
};

export type ProposalDecisionData = {
  scope: { businessId: string; venueId: string };
  proposal: AnyProposalView;
};

export type SendAgentTurnParams = {
  scope: AssistantScope;
  message: string;
  turn: number;
  startKey?: string;
  conversationId?: string;
  screen: AssistantScreen;
  signal?: AbortSignal;
};

const scopeSchema = z.object({ businessId: z.string(), venueId: z.string() });
const messageSchema = z.object({ message: z.string().min(1), code: z.string().optional().catch(undefined) });
const storedTurnSchema = z.object({
  turn: z.number().int().min(1),
  status: z.enum(["pending", "answered", "failed"]),
  personText: z.string(),
  replyText: z.string().nullable(),
  resultKind: z.enum(["answer", "proposal", "refused", "failed"]).nullable(),
  proposalId: z.string().nullable(),
});
const reloadResponseSchema = z.object({
  scope: scopeSchema,
  conversation: z.object({ id: z.string(), lastTurn: z.number().int().min(0) }),
  turns: z.array(storedTurnSchema.extend({
    proposalStatus: z.string().nullable(), proposalUndoState: z.string().nullish(), overdue: z.boolean().optional(),
  })),
});
const listResponseSchema = z.object({
  scope: scopeSchema,
  conversations: z.array(z.object({
    id: z.string(), startKey: z.string(), createdAt: z.string(), lastTurn: z.number().int().min(0), firstQuestion: z.string(),
  })),
});
const forgetResponseSchema = z.object({
  scope: scopeSchema,
  conversation: z.object({ id: z.string() }),
  forgotten: z.boolean(),
});
const proposalResponseSchema = z.object({ scope: scopeSchema, proposal: anyProposalViewSchema });

const ROUTE_PATTERN = /^\/[A-Za-z0-9/_-]{0,200}$/;
const DEFAULT_REASON: Record<Exclude<ProposalDecisionAction, "confirm">, string> = {
  reject: "Rejected from Ask Terroir",
  undo: "Undone from Ask Terroir",
};

export function createAssistantUuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // Browsers leave randomUUID out on plain http. Every chat still needs its own key, or two chats would share one.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const text = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
}

function scopeQuery(scope: Pick<AssistantScope, "businessId" | "venueId">): string {
  return `?businessId=${encodeURIComponent(scope.businessId)}&venueId=${encodeURIComponent(scope.venueId)}`;
}

function normalizeRoute(route: string): string {
  const pathOnly = route.split(/[?#]/, 1)[0] ?? "";
  return ROUTE_PATTERN.test(pathOnly) ? pathOnly : "/pilot";
}

function classifyFailure(status: number, body: unknown): AssistantApiErrorOutcome {
  const parsed = messageSchema.safeParse(body);
  const serverMessage = parsed.success ? parsed.data.message : null;
  if (status === 401) return { kind: "signed-out", status, message: serverMessage ?? "Sign in to use Ask Terroir." };
  if (status === 403) return { kind: "denied", status, message: serverMessage ?? "Your account can’t use Ask Terroir at this venue." };
  if (status === 400 || status === 404 || status === 409 || status === 422) {
    return { kind: "conflict", status, code: parsed.data?.code, message: serverMessage ?? "This chat changed somewhere else. Reload and try again." };
  }
  return { kind: "unavailable", status, message: serverMessage ?? "Ask Terroir isn’t available right now." };
}

function networkUnavailable(): AssistantApiErrorOutcome {
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  return {
    kind: "unavailable",
    message: offline ? "You’re offline. Reconnect, then try again." : "Ask Terroir isn’t available right now. Try again in a moment.",
  };
}

async function fetchJson(
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<{ ok: true; body: unknown } | { ok: false; outcome: AssistantApiErrorOutcome }> {
  try {
    // A read has a time limit and waits out a sign-out; a write is never cut short.
    const response = init.method === "GET" ? await readFetch(url, { method: "GET", headers: init.headers, cache: "no-store", signal }) : await fetch(url, { ...init, cache: "no-store", signal });
    let body: unknown = null;
    try { body = await response.json(); } catch { body = null; }
    signal?.throwIfAborted();
    if (!response.ok) return { ok: false, outcome: classifyFailure(response.status, body) };
    return { ok: true, body };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { ok: false, outcome: networkUnavailable() };
  }
}

export async function sendAgentTurn(params: SendAgentTurnParams): Promise<AssistantApiOutcome<TurnSuccessData>> {
  const screen: AssistantScreen = params.screen.entity
    ? { route: normalizeRoute(params.screen.route), entity: { kind: params.screen.entity.kind, id: params.screen.entity.id } }
    : { route: normalizeRoute(params.screen.route) };
  const payload: Record<string, unknown> = { turn: params.turn, message: params.message, screen };
  if (params.conversationId) payload.conversationId = params.conversationId;
  else if (params.startKey) payload.startKey = params.startKey;

  const res = await fetchJson(`/api/pilot/agent/turn${scopeQuery(params.scope)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }, params.signal);
  return readTurn(res);
}

/** Ends a question that was left unfinished, by its number alone, and says how it ended. It is never asked again. */
export async function recoverAgentTurn(params: {
  scope: AssistantScope; conversationId: string; turn: number; signal?: AbortSignal;
}): Promise<AssistantApiOutcome<TurnSuccessData>> {
  return readTurn(await fetchJson(`/api/pilot/agent/turn${scopeQuery(params.scope)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ conversationId: params.conversationId, turn: params.turn, recover: true }),
  }, params.signal));
}

function readTurn(res: Awaited<ReturnType<typeof fetchJson>>): AssistantApiOutcome<TurnSuccessData> {
  if (!res.ok) return res.outcome;
  const raw = res.body && typeof res.body === "object" ? (res.body as Record<string, unknown>) : null;
  const conv = raw?.conversation && typeof raw.conversation === "object" ? (raw.conversation as Record<string, unknown>) : null;
  if (!raw || !conv || typeof conv.id !== "string" || typeof conv.turn !== "number" || typeof raw.message !== "string") {
    return { kind: "unavailable", message: "Ask Terroir’s answer couldn’t be read. Try again." };
  }
  const hasReplay = raw.replay === true && Boolean(raw.turn && typeof raw.turn === "object");
  const hasResult = !raw.replay && Boolean(raw.result && typeof raw.result === "object" && "kind" in (raw.result as object));
  if (hasReplay || hasResult) return { kind: "ok", data: raw as unknown as TurnSuccessData };
  return { kind: "unavailable", message: "Ask Terroir’s answer couldn’t be read. Try again." };
}

export async function listConversations(params: {
  scope: AssistantScope; signal?: AbortSignal;
}): Promise<AssistantApiOutcome<PastChat[]>> {
  const res = await fetchJson(`/api/pilot/agent/conversations${scopeQuery(params.scope)}`, { method: "GET" }, params.signal);
  if (!res.ok) return res.outcome;
  const parsed = listResponseSchema.safeParse(res.body);
  return parsed.success ? { kind: "ok", data: parsed.data.conversations } : { kind: "unavailable", message: "Your past chats couldn’t be loaded." };
}

/** Reads the newest turns of a chat, or the newest `before` one of them. */
export async function reloadConversation(params: {
  scope: AssistantScope; conversationId: string; before?: number; signal?: AbortSignal;
}): Promise<AssistantApiOutcome<ReloadConversationData>> {
  const url = `/api/pilot/agent/conversations/${encodeURIComponent(params.conversationId)}${scopeQuery(params.scope)}${params.before ? `&before=${params.before}` : ""}`;
  const res = await fetchJson(url, { method: "GET" }, params.signal);
  if (!res.ok) return res.outcome;
  const parsed = reloadResponseSchema.safeParse(res.body);
  return parsed.success ? { kind: "ok", data: parsed.data } : { kind: "unavailable", message: "This chat couldn’t be loaded." };
}

export async function forgetConversation(params: {
  scope: AssistantScope; conversationId: string; signal?: AbortSignal;
}): Promise<AssistantApiOutcome<ForgetConversationData>> {
  const url = `/api/pilot/agent/conversations/${encodeURIComponent(params.conversationId)}${scopeQuery(params.scope)}`;
  const res = await fetchJson(url, { method: "DELETE" }, params.signal);
  if (!res.ok) return res.outcome;
  const parsed = forgetResponseSchema.safeParse(res.body);
  return parsed.success ? { kind: "ok", data: parsed.data } : { kind: "unavailable", message: "This chat couldn’t be cleared." };
}

export async function loadProposalDetail(params: {
  scope: AssistantScope; proposalId: string; signal?: AbortSignal;
}): Promise<AssistantApiOutcome<ProposalDecisionData>> {
  const query = `?proposalId=${encodeURIComponent(params.proposalId)}&businessId=${encodeURIComponent(params.scope.businessId)}&venueId=${encodeURIComponent(params.scope.venueId)}`;
  const res = await fetchJson(`/api/pilot/agent/proposals${query}`, { method: "GET" }, params.signal);
  if (!res.ok) return res.outcome;
  const parsed = proposalResponseSchema.safeParse(res.body);
  return parsed.success ? { kind: "ok", data: parsed.data } : { kind: "unavailable", message: "The details couldn’t be loaded. Try again." };
}

export async function decideProposal(params: {
  scope: AssistantScope; proposalId: string; action: ProposalDecisionAction;
  digest?: string; reason?: string; undoKey?: string; signal?: AbortSignal;
}): Promise<AssistantApiOutcome<ProposalDecisionData>> {
  const payload: Record<string, string> = { proposalId: params.proposalId };
  if (params.digest) payload.digest = params.digest;
  if (params.action === "reject" || params.action === "undo") {
    const trimmed = params.reason?.trim() ?? "";
    payload.reason = trimmed.length > 0 ? trimmed : DEFAULT_REASON[params.action];
  }
  if (params.action === "undo") payload.undoKey = params.undoKey ?? createAssistantUuid();

  const res = await fetchJson(`/api/pilot/agent/proposals/${params.action}${scopeQuery(params.scope)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }, params.signal);
  if (!res.ok) return res.outcome;
  const parsed = proposalResponseSchema.safeParse(res.body);
  return parsed.success ? { kind: "ok", data: parsed.data } : { kind: "unavailable", message: "We couldn’t confirm whether that was saved. Check Today before trying again." };
}
