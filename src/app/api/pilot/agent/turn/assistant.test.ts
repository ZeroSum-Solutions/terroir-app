import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IDS, fakeClient, grant, world } from "@/adapters/agents/context/fake-client.test-helper";
import { GUIDED_DEMO_NO_TOOLS_TEXT } from "@/adapters/agents/demo-model";
import { BUSINESS, turnContext, VENUE } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { fakePorts, identity, lot } from "@/domains/agents/tools/fixtures.test-helper";
import { resolvePilotScope } from "@/lib/pilot/scope-context";
import { OFFLINE_MODEL_TEXT, resolveTurnAssistant } from "./assistant";

const registry = vi.hoisted(() => ({ list: () => [], run: async () => { throw new Error("not used"); } }));
const toolPorts = vi.hoisted(() => ({ current: {} as unknown }));
const createRegistryMock = vi.hoisted(() => vi.fn(() => registry));
vi.mock("@/adapters/agents/tools", () => ({ createAgentReadToolRegistry: createRegistryMock, createAgentToolPorts: () => toolPorts.current }));

const CONVERSATION = { id: "00000000-0000-4000-8000-00000000c0c1", turn: 3 };
const request = () => new Request(`http://127.0.0.1:3140/api/pilot/agent/turn?businessId=${IDS.business}&venueId=${IDS.venue}`);

const originalAgentModel = process.env.TERROIR_AGENT_MODEL;

beforeEach(() => {
  createRegistryMock.mockClear();
  delete process.env.TERROIR_AGENT_MODEL;
});

afterEach(() => {
  if (originalAgentModel === undefined) delete process.env.TERROIR_AGENT_MODEL;
  else process.env.TERROIR_AGENT_MODEL = originalAgentModel;
});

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

  it("selects a fresh guided demo model when TERROIR_AGENT_MODEL=guided-demo and keeps offline text by default", async () => {
    const { client } = fakeClient(world([grant({})]));
    const defaultAssistant = resolveTurnAssistant(client)!;
    const step = { context: {} as never, messages: [{ role: "user" as const, text: "help" }], tools: [] };
    expect(await defaultAssistant.model.next(step)).toEqual({ kind: "say", text: OFFLINE_MODEL_TEXT });

    process.env.TERROIR_AGENT_MODEL = "guided-demo";
    const guidedOne = resolveTurnAssistant(client)!;
    const guidedTwo = resolveTurnAssistant(client)!;
    expect(guidedOne.model).not.toBe(guidedTwo.model);
    expect(await guidedOne.model.next(step)).toEqual({ kind: "say", text: GUIDED_DEMO_NO_TOOLS_TEXT });
    expect(await guidedTwo.model.next({
      context: { screen: { route: "/pilot/stock" } } as never,
      messages: [{ role: "user", text: "what's in stock?" }],
      tools: [{ name: "stock_on_hand", description: "Stock read", inputJsonSchema: {} }],
    })).toEqual({ kind: "tool", callId: "guided-stock-1", name: "stock_on_hand", input: {} });
  });

  it("selects a fresh live pilot model when TERROIR_AGENT_MODEL=live, which takes no step until a question is accepted, then falls back to guided-demo when unconfigured", async () => {
    const { client } = fakeClient(world([grant({})]));
    process.env.TERROIR_AGENT_MODEL = "live";
    const fetchSpy = vi.fn<typeof fetch>();
    const readNames = vi.fn(async () => ({ wines: [], places: [] }));
    const one = resolveTurnAssistant(client, { fetchImpl: fetchSpy, tools: registry, readNames })!;
    const two = resolveTurnAssistant(client, { fetchImpl: fetchSpy, tools: registry, readNames })!;
    expect(one.model).not.toBe(two.model);

    const step = { context: { screen: { route: "/pilot/stock" } } as never, messages: [{ role: "user" as const, text: "What’s in stock?" }], tools: [] };
    await expect(one.model.next(step)).rejects.toThrow("question_not_accepted");
    expect(await one.accept!(step.context, [], "Is it vegan?")).toBeNull();
    await expect(one.model.next(step)).rejects.toThrow("question_not_accepted");
    expect(await one.accept!(step.context, [], "What’s in stock?")).toEqual([]);
    expect(await one.model.next(step)).toMatchObject({ kind: "say" });
    // The yes is for the words that were read, and a later question that can't be read takes it back.
    await expect(one.model.next({ ...step, messages: [...step.messages, { role: "user", text: "Is it vegan?" }] })).rejects.toThrow("question_not_accepted");
    readNames.mockRejectedValueOnce(new Error("down"));
    await expect(one.accept!(step.context, [], "What’s in stock?")).rejects.toThrow("down");
    await expect(one.model.next(step)).rejects.toThrow("question_not_accepted");
    await expect(two.model.next(step)).rejects.toThrow("question_not_accepted");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reads the names in live mode from the same ports its tools read", async () => {
    process.env.TERROIR_AGENT_MODEL = "live";
    const at = { businessId: BUSINESS, venueId: VENUE };
    const { ports } = fakePorts({ stock: { lots: [lot(1, 1, 4, identity(1, { producerName: "Alpha", wineName: "Hill Red" }), { ...at, locationLabel: "Cellar" })] } });
    const readStock = vi.fn(ports.stock.readStock);
    toolPorts.current = { ...ports, stock: { ...ports.stock, readStock } };
    const { accept, tools } = resolveTurnAssistant(fakeClient(world([grant({})])).client)!;
    const context = turnContext({ capabilities: ["can_view_catalog"] });
    expect(await accept!(context, [], "How many Hill Red are left?")).toEqual([]);
    expect(await accept!(context, [], "How many Purple Zebra are left?")).toBeNull();
    const before = readStock.mock.calls.length;
    await tools.run(context, "stock_on_hand", {});
    expect(readStock.mock.calls.length).toBeGreaterThan(before);
  });
});
