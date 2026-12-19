import {
  AGENT_CONTEXT_VERSION,
  agentContextSchema,
  type AgentActor,
  type AgentContext,
  type AgentConversation,
  type AgentEntity,
  type AgentPlace,
  PERSONAL_ONLY_CAPABILITIES,
} from "./contract";
import { parseAgentHint } from "./hint";
import { roleLimits } from "./policy";

/**
 * Facts the server has verified for this request. Build them only from the
 * authenticated session, the resolved venue scope and the actor's own grants,
 * never from request input. This type is not proof of authorization by itself.
 */
export type VerifiedAgentFacts = {
  actor: AgentActor;
  place: AgentPlace;
  /** The server's own cost decision (`canViewFinancialCost`). */
  canSeeCost: boolean;
  policyRevision: string;
  /** Chosen by the server; a claimed id in the hint is never copied here. */
  conversation: AgentConversation;
};

export type BuildAgentContextInput = {
  facts: VerifiedAgentFacts;
  /** The browser's hint, unparsed. */
  hint: unknown;
  /**
   * The server's answer to "may this actor see this entity in this venue?".
   * It must check business and venue, not only row-level security.
   */
  isEntityVisible: (entity: AgentEntity) => boolean;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The contract's canonical id form: a UUID is lowercased, anything else is kept. */
const canonicalId = (value: string) => (UUID.test(value) ? value.toLowerCase() : value);

function visible(check: (entity: AgentEntity) => boolean, entity: AgentEntity): boolean {
  try {
    return check({ kind: entity.kind, id: entity.id }) === true;
  } catch {
    return false;
  }
}

/**
 * Builds the assistant's context. Pure: no clock, no random source, no I/O.
 *
 * - Identity, venue, capabilities, limits and cost visibility come from
 *   `facts`. Any of them in the hint is ignored.
 * - The hint's entity is kept only when `isEntityVisible` says yes.
 * - Cost is visible only when the server decided so AND the covering grant
 *   lists `view_cost`, so the flag and the capability list never disagree.
 * - Personal-only capabilities are never advertised in a venue context.
 * - Every UUID comes out lowercase.
 *
 * Throws if the facts themselves do not fit the contract: that is a server
 * fault, never a reason to fall back to the hint.
 */
export function buildAgentContext(input: BuildAgentContextInput): AgentContext {
  const { facts } = input;
  const hint = parseAgentHint(input.hint);
  const capabilities = [...new Set(facts.actor.capabilities)]
    .filter((capability) => !(PERSONAL_ONLY_CAPABILITIES as readonly string[]).includes(capability))
    .sort();
  const limits = roleLimits(facts.actor.role);
  const entity = hint.entity && visible(input.isEntityVisible, hint.entity) ? hint.entity : undefined;

  return agentContextSchema.parse({
    version: AGENT_CONTEXT_VERSION,
    actor: {
      userId: canonicalId(facts.actor.userId),
      memberId: canonicalId(facts.actor.memberId),
      role: facts.actor.role,
      capabilities,
      grantRevision: facts.actor.grantRevision,
    },
    place: {
      businessId: canonicalId(facts.place.businessId),
      venueId: canonicalId(facts.place.venueId),
      timezone: facts.place.timezone,
    },
    screen: { route: hint.route, ...(entity ? { entity } : {}) },
    conversation: { id: canonicalId(facts.conversation.id), turn: facts.conversation.turn },
    limits: {
      maxToolCalls: limits.maxToolCalls,
      maxRows: limits.maxRows,
      canSeeCost: facts.canSeeCost === true && capabilities.includes("view_cost"),
    },
    policyRevision: facts.policyRevision,
  });
}
