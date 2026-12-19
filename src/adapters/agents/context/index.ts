export {
  resolveAgentContext,
  resolveAgentContextForScope,
  type AgentContextResolution,
  type AgentConversationResolver,
  type AgentConversationScope,
  type ResolveAgentContextOptions,
} from "./resolve";
export { AGENT_POLICY_REVISION, gatherAgentFacts, type GatheredAgentFacts, type ResolvedPilotScope } from "./facts";
export { lookupVisibleEntity, type EntityLookup, type EntityPlace } from "./entity-lookup";
export {
  AgentContextSourceError,
  coveringGrants,
  deriveGrantRevision,
  grantCapabilities,
  selectGrant,
  type AgentGrantRow,
} from "./grants";
