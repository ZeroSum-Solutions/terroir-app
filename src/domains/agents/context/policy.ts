/**
 * The assistant's per-role limits. The server adapter hashes this object into
 * `policyRevision`, so changing a number here changes every private cache key
 * and no answer computed under the old limits is reused.
 *
 * An unknown role gets the smallest limits, never the largest.
 *
 * Raise `version` whenever authorization meaning changes outside this object
 * (see `policyRevision` in ./contract), and pin the new revision in
 * src/adapters/agents/context/policy-revision.test.ts.
 *
 * - Version 2: personal-only capabilities are withheld from venue contexts.
 * - Version 3: both covering grants are read in one snapshot, and cost is
 *   judged on the selected grant alone.
 */
export const AGENT_POLICY = {
  version: 3,
  timezoneFallback: "UTC",
  roles: {
    owner: { maxToolCalls: 8, maxRows: 200 },
    staff: { maxToolCalls: 6, maxRows: 100 },
  },
  unknownRole: { maxToolCalls: 4, maxRows: 50 },
} as const;

export type AgentRoleLimits = { maxToolCalls: number; maxRows: number };

export function roleLimits(role: string): AgentRoleLimits {
  const roles: Record<string, AgentRoleLimits> = AGENT_POLICY.roles;
  const limits = Object.hasOwn(roles, role) ? roles[role] : AGENT_POLICY.unknownRole;
  return { maxToolCalls: limits.maxToolCalls, maxRows: limits.maxRows };
}
