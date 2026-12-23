import type { TurnContext } from "./ports";

/**
 * Proposal identity for one user turn.
 *
 * The loop, never the model, names the proposal. Both ids are derived from the
 * place, the person and the (conversation, turn) pair, so a replayed turn sends
 * the same proposal id and operation key and the database's propose replay
 * (0170 `agent_internal.replay_proposal`) returns the first proposal instead of
 * creating a second. Namespacing by place and person stops one caller from
 * pre-claiming another caller's ids with a guessed conversation id.
 *
 * Every UUID is lowercased first. `agentId` accepts either case, and lower case
 * is the canonical form (the context builder lowercases too), so the same turn
 * written in another case still derives the same ids and replays.
 */
const LABEL = "terroir.agent.turn.v1";

async function uuidFrom(parts: readonly (string | number)[]): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)));
  const bytes = new Uint8Array(digest).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80; // RFC 9562 version 8: custom, name-based.
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 9562 variant.
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Canonical form of a UUID-shaped id: lower case. */
export function canonicalId(id: string): string {
  return id.toLowerCase();
}

export type TurnIdentity = { proposalId: string; operationKey: string };

/** What the identity is derived from: the place, the person and the (conversation, turn) pair of a turn context. */
export type TurnIdentitySource = Readonly<{
  place: Pick<TurnContext["place"], "businessId" | "venueId">; actor: Pick<TurnContext["actor"], "userId">; conversation: TurnContext["conversation"];
}>;

export async function deriveTurnIdentity(context: TurnIdentitySource): Promise<TurnIdentity> {
  const base = [LABEL, canonicalId(context.place.businessId), canonicalId(context.place.venueId), canonicalId(context.actor.userId),
    canonicalId(context.conversation.id), context.conversation.turn] as const;
  const [proposalId, operationKey] = await Promise.all([uuidFrom([...base, "proposal"]), uuidFrom([...base, "operation"])]);
  return { proposalId, operationKey };
}
