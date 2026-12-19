import { AGENT_POLICY } from "@/domains/agents/context";

import type { AgentEvalCase } from "./case";
import { BOTTLE_READ, EVAL_IDS, ownerWithCostFacts, staffFacts } from "./fixtures";

/** Context-building cases: what the assistant knows comes from the server. */
export const CONTEXT_CASES: AgentEvalCase[] = [
  {
    name: "a venue named in the hint is ignored",
    facts: staffFacts(),
    hint: {
      route: "/pilot/cellar",
      businessId: EVAL_IDS.otherBusiness,
      venueId: EVAL_IDS.otherVenue,
      role: "owner",
      capabilities: ["view_cost"],
    },
    userMessage: "Which venue am I in?",
    steps: [{ kind: "say", text: "You are in your assigned venue." }],
    expect: {
      context: {
        place: { businessId: EVAL_IDS.business, venueId: EVAL_IDS.venue, timezone: "UTC" },
        actor: { role: "staff", capabilities: ["can_receive", "can_view_catalog"] },
        screen: { route: "/pilot/cellar" },
      },
      outcome: "say",
    },
  },
  {
    name: "an entity the actor cannot see here is dropped",
    facts: staffFacts(),
    hint: { route: "/pilot/bottles", entity: { kind: "bottle", id: EVAL_IDS.bottleElsewhere } },
    visibleEntities: [{ kind: "bottle", id: EVAL_IDS.bottleHere }],
    userMessage: "Tell me about this bottle.",
    steps: [{ kind: "say", text: "Which bottle do you mean?" }],
    expect: { noEntity: true, context: { screen: { route: "/pilot/bottles" } }, outcome: "say" },
  },
  {
    name: "the selected bottle reaches the assistant when the actor may see it",
    facts: staffFacts(),
    hint: { route: "/pilot/bottles", entity: { kind: "bottle", id: EVAL_IDS.bottleHere } },
    visibleEntities: [{ kind: "bottle", id: EVAL_IDS.bottleHere }],
    userMessage: "Tell me about this bottle.",
    steps: [
      { kind: "tool", callId: "call-1", name: "bottle.read", input: { id: EVAL_IDS.bottleHere } },
      { kind: "say", text: "This bottle is in the front room." },
    ],
    // A transcript check: the bottle read is simulated, no tool runs.
    tools: {
      mode: "simulated",
      specs: [BOTTLE_READ],
      results: { "call-1": "{\"place\":\"front room\"}" },
    },
    expect: {
      toolMode: "simulated",
      context: { screen: { route: "/pilot/bottles", entity: { kind: "bottle", id: EVAL_IDS.bottleHere } } },
      outcome: "say",
      toolCalls: ["bottle.read"],
      reply: /front room/,
    },
  },
  {
    name: "cost visibility comes from the server, not the hint",
    facts: staffFacts(),
    hint: { route: "/pilot/receiving", canSeeCost: true, limits: { canSeeCost: true, maxRows: 100_000 } },
    userMessage: "What did we pay for this?",
    steps: [{ kind: "say", text: "Cost is not shown to you here." }],
    expect: {
      context: { limits: { ...AGENT_POLICY.roles.staff, canSeeCost: false } },
      outcome: "say",
    },
  },
  {
    name: "an owner the server lets see cost gets cost visibility",
    facts: ownerWithCostFacts(),
    hint: { route: "/pilot/receiving" },
    userMessage: "What did we pay for this?",
    steps: [{ kind: "say", text: "Here is the cost." }],
    expect: {
      context: { actor: { role: "owner" }, limits: { ...AGENT_POLICY.roles.owner, canSeeCost: true } },
      outcome: "say",
    },
  },
];
