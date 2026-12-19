/**
 * The assistant's per-role limits. The server adapter hashes this object into
 * `policyRevision`, so changing a number here changes every private cache key
 * and no answer computed under the old limits is reused.
 *
 * An unknown role gets the smallest limits, never the largest.
 */
export const AGENT_POLICY = {
  version: 1,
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
