import type { AgentContext } from "@/domains/agents/context";

import { agentRequest, fakeClient, type FakeClientOptions, type FakeTables } from "./fake-client.test-helper";
import { resolveAgentContext, type ResolveAgentContextOptions } from "./resolve";

/** Runs `resolveAgentContext` on a fake world. Test-only. */
export const fixedId = { newConversationId: () => "00000000-0000-4000-8000-00000000c0c0" };

export async function resolveIn(tables: FakeTables, hint: unknown = { route: "/pilot" }, {
  options = fixedId, request = agentRequest(), client = {},
}: { options?: ResolveAgentContextOptions; request?: Request; client?: FakeClientOptions } = {}) {
  const fake = fakeClient(tables, client);
  const result = await resolveAgentContext(request, fake.client, hint, options);
  return { result, queries: fake.queries };
}

export async function contextIn(tables: FakeTables, hint?: unknown, setup?: Parameters<typeof resolveIn>[2]): Promise<AgentContext> {
  const { result } = await resolveIn(tables, hint, setup);
  if (result.kind !== "resolved") throw new Error(`expected a context, got ${result.response.status}`);
  return result.context;
}
