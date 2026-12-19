import { describe, expect, it } from "vitest";

import { agentContextSchema, canonicalId } from "./contract";

const UPPER = {
  user: "0000000A-0000-4000-8000-00000000AAAA",
  member: "0000000A-0000-4000-8000-0000000000A1",
  business: "0000000B-0000-4000-8000-0000000000B1",
  venue: "0000000C-0000-4000-8000-0000000000C1",
  bottle: "0000000D-0000-4000-8000-0000000000D1",
  conversation: "0000000E-0000-4000-8000-0000000000E1",
};

function contextWith(ids: typeof UPPER) {
  return {
    version: 1,
    actor: { userId: ids.user, memberId: ids.member, role: "staff", capabilities: ["can_view_catalog"], grantRevision: "grants-1" },
    place: { businessId: ids.business, venueId: ids.venue, timezone: "UTC" },
    screen: { route: "/pilot", entity: { kind: "bottle", id: ids.bottle } },
    conversation: { id: ids.conversation, turn: 1 },
    limits: { maxToolCalls: 6, maxRows: 100, canSeeCost: false },
    policyRevision: "policy-1",
  };
}

describe("agent context schema", () => {
  it("lowercases every UUID-shaped id when it parses a context", () => {
    const lower = Object.fromEntries(Object.entries(UPPER).map(([key, value]) => [key, value.toLowerCase()])) as typeof UPPER;
    expect(agentContextSchema.parse(contextWith(UPPER))).toEqual(contextWith(lower));
  });

  it("keeps an id that is not a UUID exactly as given", () => {
    expect(canonicalId("Venue-Front")).toBe("Venue-Front");
    expect(canonicalId("0000000A-0000-4000-8000-00000000AAAA-x")).toBe("0000000A-0000-4000-8000-00000000AAAA-x");
    const parsed = agentContextSchema.parse({ ...contextWith(UPPER), conversation: { id: "Chat-ABC", turn: 2 } });
    expect(parsed.conversation.id).toBe("Chat-ABC");
    // Hashes and role names are not ids and are never rewritten.
    expect(parsed.actor.grantRevision).toBe("grants-1");
  });
});
