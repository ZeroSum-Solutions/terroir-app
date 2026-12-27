import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

// Leaf modules only, not the agents or conversation barrels: the store live suite
// runs through the live-suite admission scan, which walks every local import.
import {
  ConversationRefusal, HISTORY_TURN_LIMIT, REPLY_TEXT_LIMIT, STALE_PENDING_MS, chatQuestion,
  type BeginResult, type ConversationRefusalCode, type ConversationScope, type ConversationStore,
  type StoredChat, type StoredConversation, type StoredTurn,
} from "@/domains/agents/conversation/conversation-state";
import { PROPOSAL_ERROR_CODES, ProposalError, type ProposalErrorCode } from "@/domains/agents/proposal";

/** A transport or projection fault from the conversation store: never a refusal. */
export class ConversationStoreFault extends Error {
  constructor(reason: string, options?: { cause?: unknown }) {
    super(reason, options);
    this.name = "ConversationStoreFault";
  }
}

type RpcError = { code?: string | null; message?: string | null };
/** The person's own session client: every call runs as them, under row-level security. */
export type ConversationStoreClient = Pick<SupabaseClient, "rpc" | "from">;

/** 0170's refusal codes (0171 raises its scope ones), mapped as the proposal adapter maps them. */
const PROPOSAL_CODES = new Set<string>(PROPOSAL_ERROR_CODES);

const REFUSALS = new Map<string, ConversationRefusalCode>([
  ["AGENT_CONVERSATION_UNAVAILABLE", "unavailable"],
  ["AGENT_TURN_CLOSED", "turn_closed"],
  ["AGENT_CONVERSATION_INVALID", "invalid"],
]);

/**
 * 0171 raises `AGENT_CONVERSATION_*` and `AGENT_TURN_CLOSED` as refusals and
 * the scope codes (`STOCK_AUTH_REQUIRED`, `STOCK_PERMISSION_DENIED`) as 0170
 * does. Anything else, retryable SQLSTATEs included, is a fault.
 */
export function mapConversationError(error: RpcError): Error {
  const message = (error.message ?? "").trim();
  const refusal = REFUSALS.get(message);
  if (refusal) return new ConversationRefusal(refusal, { cause: error });
  if (PROPOSAL_CODES.has(message)) return new ProposalError(message as ProposalErrorCode, { cause: error });
  return new ConversationStoreFault("conversation_unavailable", { cause: error });
}

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i).transform((value) => value.toLowerCase());
const status = z.enum(["pending", "answered", "failed"]);
const resultKind = z.enum(["answer", "proposal", "refused", "failed"]);
const turnNumber = z.number().int().min(1).max(10_000);

const storedTurnSchema = z.object({
  turn: turnNumber, status, personText: z.string(), replyText: z.string().nullable(),
  resultKind: resultKind.nullable(), proposalId: uuid.nullable(),
});
const beginSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("admitted"), readmitted: z.boolean(), lastTurn: z.number().int().min(1) }),
  z.object({ outcome: z.literal("replay"), stored: storedTurnSchema }),
  z.object({ outcome: z.enum(["in_progress", "changed", "skipped", "stale"]) }),
]);
const completeSchema = z.object({ status: z.enum(["answered", "failed"]) });
const forgetSchema = z.object({ forgotten: z.boolean() });
const turnRowSchema = z.object({
  turn: turnNumber, status, person_text: z.string(), reply_text: z.string().nullable(),
  result_kind: resultKind.nullable(), proposal_id: uuid.nullable(),
});
const readTurnRowSchema = turnRowSchema.extend({ admitted_at: z.string().min(1) });
const turnStateSchema = z.object({ status, request_hash: z.string(), person_text: z.string() });
const conversationRowSchema = z.object({ id: uuid, last_turn: z.number().int().min(0) });
const chatRowSchema = z.object({
  id: uuid, start_key: uuid, last_turn: z.number().int().min(0), created_at: z.string().min(1),
  business_id: uuid, venue_id: uuid,
});
const firstQuestionSchema = z.object({ conversation_id: uuid, person_text: z.string() });
const TURN_COLUMNS = "turn,status,person_text,reply_text,result_kind,proposal_id";

/**
 * Last in the stored reply of an accepted turn. The table has no column for it,
 * and its checked columns allow no new value, so the reply carries it. Only this
 * adapter writes or sees it: `complete` takes it off any reply that wasn't
 * accepted, and every read takes it off the words and gives `accepted` instead.
 */
export const ACCEPTED_MARK = "\n\n[accepted question]";

const withMark = (reply: string) => `${Array.from(reply).slice(0, REPLY_TEXT_LIMIT - ACCEPTED_MARK.length).join("")}${ACCEPTED_MARK}`;
function withoutMark(reply: string): string {
  let words = reply;
  while (words.endsWith(ACCEPTED_MARK)) words = words.slice(0, -ACCEPTED_MARK.length);
  return words;
}
const readMark = <Turn extends { replyText: string | null }>(turn: Turn): Turn & { accepted?: true } => (turn.replyText?.endsWith(ACCEPTED_MARK)
  ? { ...turn, replyText: withoutMark(turn.replyText), accepted: true } : turn);

const toTurn = (row: z.infer<typeof turnRowSchema>): StoredTurn => readMark({
  turn: row.turn, status: row.status, personText: row.person_text, replyText: row.reply_text,
  resultKind: row.result_kind, proposalId: row.proposal_id,
});

async function call<T>(client: ConversationStoreClient, fn: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
  let answer: { data: unknown; error: RpcError | null };
  try {
    answer = await client.rpc(fn, args);
  } catch (cause) {
    throw new ConversationStoreFault("conversation_unavailable", { cause });
  }
  if (answer.error) throw mapConversationError(answer.error);
  const parsed = schema.safeParse(answer.data);
  if (!parsed.success) throw new ConversationStoreFault("conversation_unreadable", { cause: parsed.error });
  return parsed.data;
}

/** Runs a row-level-security read; a failed or unreadable read is a fault. */
async function read<T>(query: PromiseLike<{ data: unknown; error: RpcError | null }>, schema: z.ZodType<T>): Promise<T> {
  let answer: { data: unknown; error: RpcError | null };
  try {
    answer = await query;
  } catch (cause) {
    throw new ConversationStoreFault("conversation_unavailable", { cause });
  }
  if (answer.error) throw mapConversationError(answer.error);
  const parsed = schema.safeParse(answer.data);
  if (!parsed.success) throw new ConversationStoreFault("conversation_unreadable", { cause: parsed.error });
  return parsed.data;
}

const scoped = (scope: ConversationScope) => ({ p_business_id: scope.businessId, p_venue_id: scope.venueId });

async function readScopedConversation(
  client: ConversationStoreClient,
  scope: ConversationScope,
  conversationId: string,
): Promise<z.infer<typeof conversationRowSchema> | null> {
  return read(
    client.from("agent_conversations").select("id,last_turn")
      .eq("id", conversationId).eq("business_id", scope.businessId).eq("venue_id", scope.venueId).maybeSingle(),
    conversationRowSchema.nullable(),
  );
}

/**
 * The 0171 conversation store over the person's session client. Writes go
 * through the SECURITY DEFINER functions, which re-derive the owner from the
 * session; reads are plain selects that row-level security limits to the
 * owner, filtered to the scope as well.
 */
export function createConversationStore(client: ConversationStoreClient): ConversationStore {
  return {
    begin: async (scope, request): Promise<BeginResult> => {
      const answer = await call(client, "pilot_agent_conversation_begin", {
        ...scoped(scope), p_conversation_id: request.conversationId, p_start_key: request.startKey, p_turn: request.turn,
        p_request_hash: request.requestHash, p_person_text: request.personText,
      }, beginSchema);
      if (answer.outcome === "admitted") return { outcome: "admitted", readmitted: answer.readmitted, lastTurn: answer.lastTurn };
      if (answer.outcome === "replay") return { outcome: "replay", stored: readMark(answer.stored) };
      return { outcome: answer.outcome };
    },
    complete: async (scope, request) => {
      const reply = request.replyText === null ? null : withoutMark(request.replyText);
      await call(client, "pilot_agent_conversation_complete", {
        ...scoped(scope), p_conversation_id: request.conversationId, p_turn: request.turn, p_request_hash: request.requestHash,
        p_status: request.status, p_reply_text: reply !== null && request.accepted ? withMark(reply) : reply, p_result_kind: request.resultKind, p_proposal_id: request.proposalId,
      }, completeSchema);
    },
    history: async (scope, conversationId, beforeTurn) => {
      const conversation = await readScopedConversation(client, scope, conversationId);
      if (!conversation) return [];
      const rows = await read(client.from("agent_conversation_turns").select(TURN_COLUMNS)
        .eq("conversation_id", conversation.id).eq("status", "answered").lt("turn", beforeTurn)
        .order("turn", { ascending: false }).limit(HISTORY_TURN_LIMIT), z.array(turnRowSchema).max(HISTORY_TURN_LIMIT));
      return rows.map(toTurn).reverse();
    },
    find: async (scope, conversationId, turn) => {
      const conversation = await readScopedConversation(client, scope, conversationId);
      if (!conversation) return null;
      const row = await read(client.from("agent_conversation_turns").select("status,request_hash,person_text")
        .eq("conversation_id", conversation.id).eq("turn", turn).maybeSingle(), turnStateSchema.nullable());
      return row && { status: row.status, requestHash: row.request_hash, personText: row.person_text };
    },
    read: async (scope, conversationId, limit, beforeTurn): Promise<StoredConversation | null> => {
      const conversation = await readScopedConversation(client, scope, conversationId);
      if (!conversation) return null;
      const turns = client.from("agent_conversation_turns").select(`${TURN_COLUMNS},admitted_at`).eq("conversation_id", conversation.id);
      const rows = await read((beforeTurn === undefined ? turns : turns.lt("turn", beforeTurn))
        .order("turn", { ascending: false }).limit(limit), z.array(readTurnRowSchema).max(limit));
      // Only a hint for the screen: whether the turn may really be begun again is decided by the database's own clock.
      const overdue = (row: z.infer<typeof readTurnRowSchema>) => row.status === "pending" && Date.now() - Date.parse(row.admitted_at) >= STALE_PENDING_MS;
      return { id: conversation.id, lastTurn: conversation.last_turn,
        turns: rows.map((row) => (overdue(row) ? { ...toTurn(row), overdue: true as const } : toTurn(row))).reverse() };
    },
    list: async (scope, limit): Promise<StoredChat[]> => {
      const rows = await read(client.from("agent_conversations").select("id,start_key,last_turn,created_at,business_id,venue_id")
        .eq("business_id", scope.businessId).eq("venue_id", scope.venueId)
        .order("created_at", { ascending: false }).order("id", { ascending: true }).limit(limit), z.array(chatRowSchema).max(limit));
      const here = rows.filter((row) => row.business_id === scope.businessId.toLowerCase() && row.venue_id === scope.venueId.toLowerCase());
      if (here.length === 0) return [];
      const questions = await read(client.from("agent_conversation_turns").select("conversation_id,person_text")
        .eq("turn", 1).in("conversation_id", here.map((row) => row.id)).limit(limit), z.array(firstQuestionSchema).max(limit));
      const first = new Map(questions.map((row) => [row.conversation_id, row.person_text]));
      // A chat forgotten between the two reads has no first question any more, so it is left out.
      return here.flatMap((row) => {
        const question = first.get(row.id);
        return question === undefined ? [] : [{ id: row.id, startKey: row.start_key, createdAt: row.created_at,
          lastTurn: row.last_turn, firstQuestion: chatQuestion(question) }];
      });
    },
    forget: async (scope, conversationId) =>
      (await call(client, "pilot_agent_conversation_forget", { ...scoped(scope), p_conversation_id: conversationId }, forgetSchema)).forgotten,
  };
}
