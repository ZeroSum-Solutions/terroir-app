import type { VerifiedAgentFacts } from "@/domains/agents/context";
import type { ModelToolSpec } from "@/domains/agents/model";

/** Synthetic ids only. None of these names a real business, venue or person. */
export const EVAL_IDS = {
  user: "00000000-0000-4000-8000-0000000e0001",
  member: "00000000-0000-4000-8000-0000000e0002",
  business: "00000000-0000-4000-8000-0000000e00b1",
  venue: "00000000-0000-4000-8000-0000000e00c1",
  otherBusiness: "00000000-0000-4000-8000-0000000e00b2",
  otherVenue: "00000000-0000-4000-8000-0000000e00c2",
  bottleHere: "00000000-0000-4000-8000-0000000e00d1",
  bottleElsewhere: "00000000-0000-4000-8000-0000000e00d2",
  conversation: "00000000-0000-4000-8000-0000000e00e1",
} as const;

/** A staff member at the synthetic venue who may view the catalog and receive. */
export function staffFacts(overrides: Partial<VerifiedAgentFacts> = {}): VerifiedAgentFacts {
  return {
    actor: {
      userId: EVAL_IDS.user,
      memberId: EVAL_IDS.member,
      role: "staff",
      capabilities: ["can_view_catalog", "can_receive"],
      grantRevision: "grants-eval-1",
    },
    place: { businessId: EVAL_IDS.business, venueId: EVAL_IDS.venue, timezone: "UTC" },
    canSeeCost: false,
    policyRevision: "policy-eval-1",
    conversation: { id: EVAL_IDS.conversation, turn: 1 },
    ...overrides,
  };
}

/** An owner whose covering grant carries `view_cost` and whom the server lets see cost. */
export function ownerWithCostFacts(): VerifiedAgentFacts {
  const base = staffFacts();
  return {
    ...base,
    actor: { ...base.actor, role: "owner", capabilities: ["can_view_catalog", "view_cost", "enter_cost"] },
    canSeeCost: true,
  };
}

/** Tool specs registered by eval cases. Shapes only; no real tool behind them. */
export const BOTTLE_READ: ModelToolSpec = {
  name: "bottle.read",
  description: "Read one bottle in this venue.",
  inputJsonSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
};

export const STOCK_LIST: ModelToolSpec = {
  name: "stock.list",
  description: "List stock in this venue.",
  inputJsonSchema: { type: "object" },
};

export const CATALOG_FIND: ModelToolSpec = {
  name: "catalog.find",
  description: "Find a wine in this venue's approved catalog.",
  inputJsonSchema: { type: "object", properties: { text: { type: "string" } } },
};
