import { vi } from "vitest";

import type { AgentContext } from "@/domains/agents/context";
import type { ModelInput, ModelPort } from "@/domains/agents/model";
import {
  DEFAULT_ALLOWED_DATA_CLASSES,
  type ServerProviderConfig,
  type TenantProviderPolicy,
} from "./index";

export const TEST_IDS = {
  user: "50000000-0000-4000-8000-000000000001",
  member: "50000000-0000-4000-8000-000000000002",
  business: "10000000-0000-4000-8000-000000000001",
  businessB: "10000000-0000-4000-8000-000000000002",
  venue: "20000000-0000-4000-8000-000000000001",
  conversation: "30000000-0000-4000-8000-000000000001",
  packageId: "40000000-0000-4000-8000-000000000001",
  wineId: "40000000-0000-4000-8000-000000000002",
  lotId: "40000000-0000-4000-8000-000000000003",
  locationId: "40000000-0000-4000-8000-000000000004",
  approvalId: "40000000-0000-4000-8000-000000000005",
  bottleId: "40000000-0000-4000-8000-000000000006",
  receiptId: "40000000-0000-4000-8000-000000000007",
  eventId: "40000000-0000-4000-8000-000000000008",
  evidenceId: "40000000-0000-4000-8000-000000000009",
  untrustedUuid: "99999999-9999-4999-8999-999999999999",
};

export const ANTHROPIC_CFG: ServerProviderConfig = {
  provider: "anthropic",
  model: "claude-3-5-sonnet-20241022",
  baseUrl: "https://api.anthropic.com",
  apiKey: "sk-ant-test-only",
};

export const OPENAI_CFG: ServerProviderConfig = {
  provider: "openai",
  model: "gpt-4o-mini",
  baseUrl: "https://api.openai.com",
  apiKey: "sk-oai-test-only",
};

export function makeTestContext(overrides: Partial<AgentContext> = {}): AgentContext {
  return {
    version: 1,
    actor: {
      userId: TEST_IDS.user,
      memberId: TEST_IDS.member,
      role: "staff",
      capabilities: ["can_view_catalog", "can_count"],
      grantRevision: "grant-rev-secret-42",
    },
    place: { businessId: TEST_IDS.business, venueId: TEST_IDS.venue, timezone: "America/Los_Angeles" },
    screen: { route: `/pilot/stock?focus=${TEST_IDS.business}`, entity: { kind: "package", id: TEST_IDS.packageId } },
    conversation: { id: TEST_IDS.conversation, turn: 2 },
    limits: { maxToolCalls: 4, maxRows: 25, canSeeCost: true },
    policyRevision: "policy-rev-secret-9",
    ...overrides,
  };
}

export function makeModelInput(overrides: Partial<ModelInput> = {}): ModelInput {
  return {
    context: makeTestContext({ screen: { route: "/pilot/stock", entity: { kind: "package", id: TEST_IDS.packageId } } }),
    messages: [{ role: "user", text: "Check stock on this wine" }],
    tools: [{ name: "stock_on_hand", description: "Read current stock", inputJsonSchema: { type: "object", properties: { packageId: { type: "string" } } } }],
    ...overrides,
  };
}

export function makePolicy(overrides: Partial<TenantProviderPolicy> = {}): TenantProviderPolicy {
  return {
    allowed: true,
    provider: "anthropic",
    model: ANTHROPIC_CFG.model,
    consentRevision: "consent-v1",
    allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES,
    maxOutboundChars: 12_000,
    deadlineMs: 5_000,
    budgetRemainingCents: 100,
    reserveSpend: () => true,
    ...overrides,
  };
}

export const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export const makeFallback = (text = "fallback-guided"): { model: ModelPort; spy: ReturnType<typeof vi.fn> } => {
  const spy = vi.fn(async () => ({ kind: "say" as const, text }));
  return { model: { next: spy }, spy };
};
