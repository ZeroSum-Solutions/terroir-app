import { describe, expect, it } from "vitest";

import { privateCacheKey } from "./cache-key";
import type { AgentContext } from "./contract";

function context(overrides: { userId?: string; memberId?: string; capabilities?: string[]; grantRevision?: string;
  venueId?: string; policyRevision?: string } = {}): AgentContext {
  return {
    version: 1,
    actor: {
      userId: overrides.userId ?? "user-1",
      memberId: overrides.memberId ?? "member-1",
      role: "staff",
      capabilities: overrides.capabilities ?? ["can_view_catalog"],
      grantRevision: overrides.grantRevision ?? "grants-1",
    },
    place: { businessId: "business-1", venueId: overrides.venueId ?? "venue-1", timezone: "UTC" },
    screen: { route: "/pilot" },
    conversation: { id: "conversation-1", turn: 1 },
    limits: { maxToolCalls: 6, maxRows: 100, canSeeCost: false },
    policyRevision: overrides.policyRevision ?? "policy-1",
  };
}

describe("privateCacheKey", () => {
  it("is stable for the same actor, place and revisions", () => {
    expect(privateCacheKey(context(), "stock")).toBe(privateCacheKey(context(), "stock"));
  });

  it("differs for two members of one venue with different capabilities", () => {
    const viewer = context({ memberId: "member-1", capabilities: ["can_view_catalog"], grantRevision: "grants-a" });
    const buyer = context({ memberId: "member-2", capabilities: ["can_view_catalog", "view_cost"], grantRevision: "grants-b" });
    expect(privateCacheKey(viewer, "stock")).not.toBe(privateCacheKey(buyer, "stock"));
  });

  it("changes when the grant revision, policy revision, venue or name changes", () => {
    const base = privateCacheKey(context(), "stock");
    expect(privateCacheKey(context({ grantRevision: "grants-2" }), "stock")).not.toBe(base);
    expect(privateCacheKey(context({ policyRevision: "policy-2" }), "stock")).not.toBe(base);
    expect(privateCacheKey(context({ venueId: "venue-2" }), "stock")).not.toBe(base);
    expect(privateCacheKey(context(), "catalog")).not.toBe(base);
  });

  it("changes when only the signed-in user changes (a reassigned ledger actor)", () => {
    const before = privateCacheKey(context({ userId: "user-1", memberId: "member-1" }), "stock");
    const after = privateCacheKey(context({ userId: "user-2", memberId: "member-1" }), "stock");
    expect(after).not.toBe(before);
  });

  it("cannot be forged by a separator inside a value", () => {
    const left = privateCacheKey(context({ memberId: "a\",\"b" }), "x");
    const right = privateCacheKey(context({ memberId: "a" }), "b\",\"x");
    expect(left).not.toBe(right);
  });

  it("refuses an empty name", () => {
    expect(() => privateCacheKey(context(), "")).toThrow();
  });
});
