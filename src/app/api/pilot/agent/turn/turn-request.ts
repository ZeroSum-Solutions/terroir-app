import { z } from "zod";

import { agentId } from "@/domains/agents";
import { canonicalId } from "@/domains/agents/conversation";

/** Text a person typed: tabs and newlines allowed, other control characters not. */
const turnText = (max: number) => z.string().min(1).max(max)
  .refine((value) => value.trim().length > 0 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value), "plain text");

/**
 * One user turn. Scope is not in the body: the route resolves it from the
 * session and query exactly as every pilot route does. There is no history
 * field: the server keeps the conversation (migration 0171) and builds model
 * history from its stored answered turns, so a body that sends history is
 * refused by the strict object. The limits keep a valid body inside the route's 128 KiB read cap even when
 * every character takes three UTF-8 bytes. Ids are lowercased: lower case is
 * the canonical form proposal identity is derived from.
 *
 * Conversation: the server derives the conversation id (owner-bound; see
 * conversation-id.ts) and stores its turns. A new conversation sends
 * `startKey` (a UUID the browser makes once for it) with turn 1, and the
 * response carries the derived `conversation.id`; every later turn sends that
 * id instead. Exactly one of the two. A retried turn sends the same request,
 * so it gets the stored outcome back instead of a second answer.
 */
export const turnRequestSchema = z.strictObject({
  conversationId: agentId.transform(canonicalId).optional(),
  startKey: agentId.transform(canonicalId).optional(),
  turn: z.number().int().min(1).max(10_000),
  message: turnText(4000),
  /**
   * Something else was asked after the last answer and refused before it was a
   * turn. It can only close a question, never open one, and isn't hashed, so a retry may differ in it.
   */
  interrupted: z.literal(true).optional(),
  screen: z.strictObject({
    route: z.string().regex(/^\/[A-Za-z0-9/_-]{0,200}$/),
    entity: z.strictObject({ kind: z.enum(["bottle", "wine", "package", "delivery", "count"]), id: agentId.transform(canonicalId) }).optional(),
  }),
}).refine((body) => (body.conversationId === undefined) !== (body.startKey === undefined), "conversationId or startKey")
  .refine((body) => body.startKey === undefined || body.turn === 1, "a startKey begins at turn 1");
export type TurnRequest = z.infer<typeof turnRequestSchema>;

/** Ends a turn that was left unfinished, by its number alone: the stored turn holds everything else. */
export const recoverRequestSchema = z.strictObject({
  conversationId: agentId.transform(canonicalId), turn: z.number().int().min(1).max(10_000), recover: z.literal(true),
});
export type RecoverRequest = z.infer<typeof recoverRequestSchema>;
