import { vi } from "vitest";

import type * as StoreModule from "@/adapters/agents/conversation-store";
import {
  ConversationRefusal, HISTORY_TURN_LIMIT, STALE_PENDING_MS, chatQuestion, decideAdmission, type BeginResult, type BeginTurn, type CompleteTurn,
  type ConversationScope, type StoredChat, type StoredTurn, type StoredTurnStatus,
} from "@/domains/agents/conversation";
import { __resetRateLimitForTests } from "@/lib/api/rate-limit";

type Row = { turn: number; requestHash: string; status: StoredTurnStatus; admittedAt: number; personText: string;
  replyText: string | null; resultKind: StoredTurn["resultKind"]; proposalId: string | null };
type Held = { id: string; scope: ConversationScope; startKey: string | null; lastTurn: number; turns: Map<number, Row> };

const view = (row: Row): StoredTurn => ({ turn: row.turn, status: row.status, personText: row.personText,
  replyText: row.replyText, resultKind: row.resultKind, proposalId: row.proposalId });

/**
 * An in-memory conversation store that applies the same admission table as
 * migration 0171 (`decideAdmission`), with a settable clock. A conversation is
 * held for the scope that created it; any other scope is refused as unavailable,
 * like the owner check in the database. Every method is a spy.
 */
export function memoryConversationStore() {
  const held = new Map<string, Held>();
  const clock = { now: 1_000_000 };
  const owned = (scope: ConversationScope, id: string) => {
    const conversation = held.get(id);
    if (!conversation || conversation.scope.businessId !== scope.businessId || conversation.scope.venueId !== scope.venueId) {
      throw new ConversationRefusal("unavailable");
    }
    return conversation;
  };
  const store = {
    held, clock,
    begin: vi.fn(async (scope: ConversationScope, request: BeginTurn): Promise<BeginResult> => {
      if (request.startKey !== null && !held.has(request.conversationId)) {
        held.set(request.conversationId, { id: request.conversationId, scope: { ...scope }, startKey: request.startKey, lastTurn: 0, turns: new Map() });
      }
      const conversation = owned(scope, request.conversationId);
      if (request.startKey !== null && conversation.startKey !== request.startKey) throw new ConversationRefusal("unavailable");
      const row = conversation.turns.get(request.turn) ?? null;
      const admission = decideAdmission({ lastTurn: conversation.lastTurn, turn: request.turn, requestHash: request.requestHash,
        stored: row && { requestHash: row.requestHash, status: row.status, admittedAt: row.admittedAt }, now: clock.now });
      if (admission.outcome === "admitted") {
        if (row) row.admittedAt = clock.now;
        else {
          conversation.turns.set(request.turn, { turn: request.turn, requestHash: request.requestHash, status: "pending",
            admittedAt: clock.now, personText: request.personText, replyText: null, resultKind: null, proposalId: null });
          conversation.lastTurn = request.turn;
        }
        return { outcome: "admitted", readmitted: admission.readmitted, lastTurn: conversation.lastTurn };
      }
      if (admission.outcome === "replay") return { outcome: "replay", stored: view(row!) };
      return { outcome: admission.outcome };
    }),
    complete: vi.fn(async (scope: ConversationScope, request: CompleteTurn): Promise<void> => {
      const row = owned(scope, request.conversationId).turns.get(request.turn);
      if (!row || row.status !== "pending" || row.requestHash !== request.requestHash) throw new ConversationRefusal("turn_closed");
      Object.assign(row, { status: request.status, replyText: request.replyText, resultKind: request.resultKind, proposalId: request.proposalId });
    }),
    history: vi.fn(async (scope: ConversationScope, id: string, beforeTurn: number): Promise<StoredTurn[]> => {
      const earlier = [...owned(scope, id).turns.values()].filter((row) => row.turn < beforeTurn).sort((a, b) => b.turn - a.turn);
      const newest = (answered: boolean) => earlier.filter((row) => (row.status === "answered") === answered).slice(0, HISTORY_TURN_LIMIT);
      return [...newest(true), ...newest(false)].sort((a, b) => a.turn - b.turn).map(view);
    }),
    find: vi.fn(async (scope: ConversationScope, id: string, turn: number) => {
      const conversation = held.get(id);
      const row = conversation?.scope.businessId === scope.businessId && conversation.scope.venueId === scope.venueId ? conversation.turns.get(turn) : undefined;
      return row ? { status: row.status, requestHash: row.requestHash, personText: row.personText } : null;
    }),
    read: vi.fn(async (scope: ConversationScope, id: string, limit: number, beforeTurn = Infinity) => {
      let conversation: Held;
      try {
        conversation = owned(scope, id);
      } catch {
        return null;
      }
      const turns = [...conversation.turns.values()].filter((row) => row.turn < beforeTurn).sort((a, b) => a.turn - b.turn).slice(-limit)
        .map((row) => (row.status === "pending" && clock.now - row.admittedAt >= STALE_PENDING_MS ? { ...view(row), overdue: true as const } : view(row)));
      return { id: conversation.id, lastTurn: conversation.lastTurn, turns };
    }),
    list: vi.fn(async (scope: ConversationScope, limit: number): Promise<StoredChat[]> =>
      [...held.values()].filter((chat) => chat.scope.businessId === scope.businessId && chat.scope.venueId === scope.venueId)
        .reverse().slice(0, limit).map((chat, index) => ({ id: chat.id, startKey: chat.startKey ?? "", lastTurn: chat.lastTurn,
          createdAt: new Date(clock.now - index).toISOString(), firstQuestion: chatQuestion(chat.turns.get(1)?.personText ?? "") }))),
    forget: vi.fn(async (scope: ConversationScope, id: string): Promise<boolean> => {
      try {
        owned(scope, id);
      } catch {
        return false;
      }
      return held.delete(id);
    }),
  };
  return store;
}

export type MemoryConversationStore = ReturnType<typeof memoryConversationStore>;

/** The store the mocked `createConversationStore` hands to routes; replace it in `beforeEach`. */
export const conversationStores: { current: MemoryConversationStore } = { current: memoryConversationStore() };

/** A new store, and no turns counted against anyone yet. */
export function resetConversationStore(): MemoryConversationStore {
  __resetRateLimitForTests();
  conversationStores.current = memoryConversationStore();
  return conversationStores.current;
}

/**
 * The `vi.mock` factory for `@/adapters/agents/conversation-store`: the real
 * module with `createConversationStore` returning the current memory store.
 */
export async function mockedStoreModule(importOriginal: () => Promise<typeof StoreModule>): Promise<typeof StoreModule> {
  return { ...(await importOriginal()), createConversationStore: () => conversationStores.current };
}
