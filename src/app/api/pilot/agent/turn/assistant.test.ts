import { beforeEach, describe, expect, it, vi } from "vitest";

import { IDS, fakeClient, grant, world } from "@/adapters/agents/context/fake-client.test-helper";
import { resolvePilotScope } from "@/lib/pilot/scope-context";
import { OFFLINE_MODEL_TEXT, resolveTurnAssistant } from "./assistant";

const registry = vi.hoisted(() => ({ list: () => [], run: async () => { throw new Error("not used"); } }));
const createRegistryMock = vi.hoisted(() => vi.fn(() => registry));
vi.mock("@/adapters/agents/tools", () => ({ createAgentReadToolRegistry: createRegistryMock }));

const CONVERSATION = { id: "00000000-0000-4000-8000-00000000c0c1", turn: 3 };
const request = () => new Request(`http://127.0.0.1:3140/api/pilot/agent/turn?businessId=${IDS.business}&venueId=${IDS.venue}`);

beforeEach(() => { createRegistryMock.mockClear(); });

describe("resolveTurnAssistant: the composition the route runs", () => {
  it("binds the read tools to the person's own client, the one the context is read with", () => {
    const { client } = fakeClient(world([grant({})]));
    const assistant = resolveTurnAssistant(client);
    expect(createRegistryMock).toHaveBeenCalledTimes(1);
    expect(createRegistryMock.mock.calls[0]).toEqual([client]);
    expect(assistant?.tools).toBe(registry);
  });

  it("builds a new offline model for every request, so no request sees another's inputs", async () => {
    const { client } = fakeClient(world([grant({})]));
    const one = resolveTurnAssistant(client)!;
    const two = resolveTurnAssistant(client)!;
    expect(one.model).not.toBe(two.model);
    const step = { context: {} as never, messages: [], tools: [] };
    expect(await one.model.next(step)).toEqual({ kind: "say", text: OFFLINE_MODEL_TEXT });
    expect(await two.model.next(step)).toEqual({ kind: "say", text: OFFLINE_MODEL_TEXT });
  });

  it("reads the context through slice 1's resolver on the same client and carries the verified conversation", async () => {
    const fake = fakeClient(world([grant({ can_receive: true })]));
    const pilot = await resolvePilotScope(request(), fake.client);
    if (pilot.kind !== "resolved") throw new Error("expected a pilot scope");
    const before = fake.queries.length;
    const context = await resolveTurnAssistant(fake.client)!.buildContext({ pilot, conversation: CONVERSATION, screen: { route: "/pilot/stock" } });
    expect(context).not.toBeInstanceOf(Response);
    expect(fake.queries.length).toBeGreaterThan(before);
    expect(context).toMatchObject({
      actor: { userId: IDS.user, memberId: IDS.actor },
      place: { businessId: IDS.business, venueId: IDS.venue },
      conversation: CONVERSATION,
      limits: { canSeeCost: false },
    });
  });
});
