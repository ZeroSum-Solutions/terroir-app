import { vi } from "vitest";

import { BUSINESS, VENUE } from "@/domains/agents/proposal-view.test-helper";
import { RELOAD_TURN_LIMIT } from "@/domains/agents/conversation/conversation-state";
import type { PastChat, ReloadedTurn } from "./assistant-api";

const LIST_PATH = "/api/pilot/agent/conversations";
type Fetch = (url: string, init?: RequestInit) => unknown;

export const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const pathOf = (url: string) => new URL(url, "http://127.0.0.1").pathname;

/** The sheet reads the chat list whenever it is first shown, so that request is kept apart from the ones a test queues. */
export function splitChatList(rest: ReturnType<typeof vi.fn>, list: Fetch = async () => jsonResponse({ message: "Unavailable." }, 503)): Fetch {
  return (url, init) => (pathOf(url) === LIST_PATH ? list(url, init) : (rest as unknown as Fetch)(url, init));
}

export const scopeOf = (venueId = VENUE) => ({ businessId: BUSINESS, venueId });

export const storedTurn = (turn: number, overrides: Partial<ReloadedTurn> = {}): ReloadedTurn => ({
  turn, status: "answered", personText: `Question ${turn}?`, replyText: `Reply ${turn}.`, resultKind: "answer", proposalId: null, proposalStatus: null, ...overrides,
});

export function answerJson(conversationId: string, turn: number, message: string, venueId = VENUE) {
  return { scope: scopeOf(venueId), conversation: { id: conversationId, turn }, message,
    result: { kind: "answer", text: message, grounded: true, evidenceTrimmed: false, refusals: [], readState: "rows", reads: [], evidence: [] } };
}

/**
 * A server holding chats in memory: it lists, reads and forgets them, and
 * answers turns through `turn`. A request that is aborted rejects, as a real
 * one does.
 */
export function chatServer(chats: { chat: PastChat; turns: ReloadedTurn[] }[] = []) {
  const held = new Map(chats.map((entry) => [entry.chat.id, entry]));
  const requests: { method: string; path: string; body: Record<string, unknown> | null; signal: AbortSignal | undefined }[] = [];
  const server = {
    held, requests,
    list: vi.fn<() => Response | Promise<Response>>(() => jsonResponse({ scope: scopeOf(), conversations: [...held.values()].map((entry) => entry.chat) })),
    turn: vi.fn<(body: Record<string, unknown>) => Response | Promise<Response>>(() => jsonResponse({ message: "No answer scripted." }, 503)),
    proposal: vi.fn<() => Response | Promise<Response>>(() => jsonResponse({ message: "Unavailable." }, 503)),
    /** Awaited before a chat is forgotten; answering with a response refuses instead. */
    forget: vi.fn<() => Response | void | Promise<Response | void>>(() => undefined),
    sent: (method: string, path?: string) => requests.filter((item) => item.method === method && (path === undefined || item.path === path)),
    fetch: (url: string, init?: RequestInit): Promise<Response> => new Promise((resolve, reject) => {
      const path = pathOf(url), method = init?.method ?? "GET", signal = init?.signal ?? undefined;
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
      requests.push({ method, path, body, signal });
      const stop = () => reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
      if (signal?.aborted) return stop();
      signal?.addEventListener("abort", stop, { once: true });
      const answer = async (): Promise<Response> => {
        if (path === LIST_PATH) return server.list();
        if (path === "/api/pilot/agent/turn") return server.turn(body!);
        if (path === "/api/pilot/agent/proposals") return server.proposal();
        const id = path.slice(LIST_PATH.length + 1), entry = held.get(id);
        if (!entry) return jsonResponse({ message: "This conversation is not available here. Start a new conversation." }, 404);
        if (method === "DELETE") {
          const refused = await server.forget();
          if (refused) return refused;
          held.delete(id);
          return jsonResponse({ scope: scopeOf(), conversation: { id }, forgotten: true });
        }
        const before = Number(new URL(url, "http://127.0.0.1").searchParams.get("before") ?? Infinity);
        return jsonResponse({ scope: scopeOf(), conversation: { id, lastTurn: entry.chat.lastTurn },
          turns: entry.turns.filter((turn) => turn.turn < before).slice(-RELOAD_TURN_LIMIT) });
      };
      answer().then(resolve, reject);
    }),
  };
  return server;
}

export const pastChat = (id: string, firstQuestion: string, lastTurn = 1): PastChat =>
  ({ id, startKey: `5a000000-0000-4000-8000-${id.slice(-12)}`, createdAt: "2026-12-20T10:00:00.000Z", lastTurn, firstQuestion });
