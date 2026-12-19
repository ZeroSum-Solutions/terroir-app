import { canonicalId, type AgentContext } from "./contract";

const PREFIX = "agent-private:v1:";

/**
 * A cache key for anything derived from what THIS actor may see here.
 *
 * It carries the business, venue, policy revision, member, signed-in user and
 * grant revision, so two members of one venue never share an entry, a changed
 * grant or policy misses the cache, and an account that takes over a ledger
 * actor (`actors.auth_user_id` can be reassigned) does not inherit the old
 * account's entries. The parts are a JSON array, so no value can forge
 * another key by containing a separator. Keep it server-side: it names ids.
 */
export function privateCacheKey(context: AgentContext, name: string): string {
  if (name.length === 0) throw new Error("privateCacheKey needs a name");
  // Ids are canonicalized again here: a context typed by hand, or parsed by an
  // older build, must not get a second key for the same UUID in another case.
  return PREFIX + JSON.stringify([
    canonicalId(context.place.businessId),
    canonicalId(context.place.venueId),
    context.policyRevision,
    canonicalId(context.actor.memberId),
    canonicalId(context.actor.userId),
    context.actor.grantRevision,
    name,
  ]);
}
