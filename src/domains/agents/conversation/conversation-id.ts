import type { AgentConversation } from "../context/contract";
import { canonicalId } from "./ids";

/**
 * Conversation ids: derived, owner-bound, unordered, and never stored.
 *
 * There is no conversation table and nothing is stored, so nothing shows that
 * the server made a given id. An id is a deterministic function of a start key
 * and an owner, which a caller can compute too (see below). What the server does
 * is CHECK the id against the authenticated owner on every request. An id is a
 * UUID (RFC 9562 version 8) in two halves:
 *
 * - the first 8 bytes are a nonce, hashed from the caller's `startKey` (a UUID
 *   the browser makes once per new conversation, so a retried first turn gets
 *   the same id and therefore the same proposal);
 * - the last 8 bytes are a binding tag, hashed from the nonce AND the owner:
 *   the signed-in user, the ledger actor, the business and the venue.
 *
 * On every request the server recomputes the tag from the id's own nonce and
 * the CURRENT authenticated owner and refuses the id when it differs. So an id
 * bound to one person in one venue does not verify for another person, another
 * ledger actor behind the same account (or another account behind the same
 * actor), another business or another venue: a venue switch ends the
 * conversation.
 *
 * What this proves, and what it does not:
 * - It proves binding to the owner, not that the server made the id. The hash
 *   is unkeyed, so anyone who knows an owner's binding inputs (user id, ledger
 *   actor id, business id, venue id) can compute an id that verifies for that
 *   owner, without the server. For a caller's own inputs that is the same as
 *   starting a new conversation. Verification only shows the id is bound to the
 *   owner making the current request; it is not a secret and grants nothing.
 * - It cannot enforce turn order. Without stored state the server cannot tell
 *   turn 7 from a skipped turn 6. Replay safety does not depend on order:
 *   proposal ids are derived from (business, venue, user, conversation, turn)
 *   and the database's propose replay returns the first proposal for the same
 *   id, or refuses a changed one (0170 `replay_proposal`, STOCK_OPERATION_CONFLICT).
 *   The same intention sent under two turn numbers gives two independent
 *   proposals.
 *
 * FOLLOW-UP, and the reason the route stays closed behind the proxy: a
 * conversation-state migration that records, atomically, the owner tuple, the
 * start-key association, the accepted turn sequence and each turn's replay
 * outcome, covering concurrent retries and skipped, stale and changed turns.
 */
const LABEL = "terroir.agent.conversation.v1";

export type ConversationOwner = { userId: string; actorId: string; businessId: string; venueId: string };

/** What the caller claims: a new conversation (`startKey`, turn 1) or an id it holds from an earlier turn. */
export type ConversationClaim = { startKey: string; conversationId?: undefined; turn: number }
  | { conversationId: string; startKey?: undefined; turn: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function sha256(parts: readonly string[]): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts))));
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

function ownerParts(owner: ConversationOwner): string[] {
  return [owner.userId, owner.actorId, owner.businessId, owner.venueId].map(canonicalId);
}

async function tagFor(owner: ConversationOwner, nonce: Uint8Array): Promise<Uint8Array> {
  const tag = (await sha256([LABEL, "bind", hex(nonce), ...ownerParts(owner)])).slice(0, 8);
  tag[0] = (tag[0] & 0x3f) | 0x80; // RFC 9562 variant.
  return tag;
}

function format(bytes: Uint8Array): string {
  const text = hex(bytes);
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
}

/** The id for a new conversation. The same owner and start key always give the same id. */
export async function deriveConversationId(owner: ConversationOwner, startKey: string): Promise<string> {
  const nonce = (await sha256([LABEL, "start", canonicalId(startKey)])).slice(0, 8);
  nonce[6] = (nonce[6] & 0x0f) | 0x80; // RFC 9562 version 8: custom.
  const bytes = new Uint8Array(16);
  bytes.set(nonce, 0);
  bytes.set(await tagFor(owner, nonce), 8);
  return format(bytes);
}

/** True only for an id derived for this owner. Any other string is false. */
export async function verifyConversationId(owner: ConversationOwner, id: string): Promise<boolean> {
  const value = canonicalId(id);
  if (!UUID.test(value)) return false;
  const bytes = Uint8Array.from(value.replaceAll("-", "").match(/../g)!, (pair) => Number.parseInt(pair, 16));
  if ((bytes[6] & 0xf0) !== 0x80) return false;
  const tag = await tagFor(owner, bytes.slice(0, 8));
  return tag.every((byte, index) => byte === bytes[8 + index]);
}

/**
 * The conversation a turn runs in, or null when the claim is refused: a start
 * key on any turn but the first, or an id not derived for this owner. A refused
 * claim is never replaced with a fresh conversation, because the caller's turn
 * numbering would then point at a conversation it never started.
 */
export async function resolveConversationClaim(owner: ConversationOwner, claim: ConversationClaim): Promise<AgentConversation | null> {
  if (!Number.isInteger(claim.turn) || claim.turn < 1) return null;
  if (claim.startKey !== undefined) {
    if (claim.conversationId !== undefined || claim.turn !== 1) return null;
    return { id: await deriveConversationId(owner, claim.startKey), turn: 1 };
  }
  if (claim.conversationId === undefined) return null;
  return await verifyConversationId(owner, claim.conversationId) ? { id: canonicalId(claim.conversationId), turn: claim.turn } : null;
}
