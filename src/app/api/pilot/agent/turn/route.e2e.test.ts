import { beforeEach, describe, expect, it, vi } from "vitest";

import { IDS, fakeClient, grant, world } from "@/adapters/agents/context/fake-client.test-helper";
import { createGuidedDemoModel } from "@/adapters/agents/demo-model";
import { deriveConversationId } from "@/domains/agents/conversation";
import { scriptedModel } from "@/domains/agents/conversation/turn-fakes.test-helper";
import type { ProposalView } from "@/domains/agents/proposal";
import { proposalView } from "@/domains/agents/proposal-view.test-helper";
import { createReadToolRegistry } from "@/domains/agents/tools";
import { catalogEntry, fakePorts, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { resetConversationStore } from "./conversation-store.test-helper";

const createClientMock = vi.hoisted(() => vi.fn());
const transportClientMock = vi.hoisted(() => vi.fn());
const turn = vi.hoisted(() => ({ script: [] as unknown[], data: {} as unknown, guided: false, models: [] as { seen: { role: string; text: string }[][] }[] }));
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock, createClientWithTransport: transportClientMock }));
vi.mock("@/lib/supabase/config", () => ({ requireSupabasePublicConfig: () => ({ url: "http://127.0.0.1:58321", publishableKey: "test" }) }));
vi.mock("@/adapters/agents/conversation-store", async (importOriginal) =>
  (await import("./conversation-store.test-helper")).mockedStoreModule(importOriginal as never));
/**
 * The real composition (`resolveTurnAssistant` and slice 1's context resolver
 * over the person's client), with two seams filled: the scripted model and the
 * real read tools over in-memory ports, because the fake client does not model
 * the stock ledger. The registry is the one the route would get otherwise.
 */
vi.mock("./assistant", async (original) => {
  const real = await original<typeof import("./assistant")>();
  return { ...real, resolveTurnAssistant: (client: Parameters<typeof real.resolveTurnAssistant>[0]) => {
    const scripted = scriptedModel(turn.script);
    turn.models.push(scripted);
    const model = turn.guided ? createGuidedDemoModel() : scripted;
    return real.resolveTurnAssistant(client, { model, tools: createReadToolRegistry(fakePorts(turn.data as FakeData).ports) });
  } };
});

import { POST } from "./route";

/**
 * One synthetic venue as the context resolver sees it (grants, actors, tenants,
 * venues under row-level security) and as the read tools see it (stock rows).
 */
const here = { businessId: IDS.business, venueId: IDS.venue };
const WINE = identity(1, { wineName: "Synthetic Reserve" });
const STOCK: FakeData = { stock: { lots: [lot(1, 1, 4, WINE, here)], bottles: [] }, catalog: [catalogEntry(1, { ...here, ...WINE })] };
const SIX = { kind: "receive.commit", approvalId: catalogEntry(1).approvalId, packageId: WINE.packageId, packageCount: "6", sourceRef: "DEL-6" };
/** What the proposal must say: the submitted six bottles, named from the venue's catalog. */
const SIX_SUMMARY = {
  approvalId: SIX.approvalId, packageId: SIX.packageId, packageCount: "6", sourceRef: "DEL-6", hasCost: false,
  producerName: "Producer 1", wineName: "Synthetic Reserve", vintageKind: "year", vintageYear: 2020, packageKind: "bottle", volumeMl: 750,
};
const SIX_MESSAGE = "Here’s a delivery of 6 bottles of Synthetic Reserve 2020 to check. Nothing is in stock until you confirm it.";
const START_KEY = "5a000000-0000-4000-8000-0000000000e2";
/** The catalog lookup that returns SIX's pair: a proposal may name only a pair a tool returned in the same turn. */
const LOOKUP = { kind: "tool", callId: "c2", name: "catalog_search", input: { query: "synthetic reserve" } };
const OWNER = { userId: IDS.user, actorId: IDS.actor, ...here };

const post = (body: unknown, query = `businessId=${IDS.business}&venueId=${IDS.venue}`) =>
  new Request(`http://127.0.0.1:3140/api/pilot/agent/turn?${query}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const first = (message = "Receive six bottles of Synthetic Reserve.") =>
  ({ startKey: START_KEY, turn: 1, message, screen: { route: "/pilot/stock" } });

type ProposeArgs = { p_id: string; p_business_id: string; p_venue_id: string; p_payload: Record<string, string> };
type Stored = { request: string; view: ProposalView };
let proposals: Map<string, Stored>;

/**
 * `pilot_agent_propose` as far as this route can tell: the view is built from
 * the submitted payload and the venue's catalog, a retry of the same request
 * returns it, and a changed request under the same id is refused with the
 * conflict 0170's `replay_proposal` raises.
 */
async function proposeRpc(_name: string, args: ProposeArgs) {
  const { operationKey, approvalId, packageId, packageCount, sourceRef } = args.p_payload;
  const request = JSON.stringify([args.p_business_id, args.p_venue_id, operationKey, approvalId, packageId, packageCount, sourceRef]);
  const prior = proposals.get(args.p_id);
  if (prior) {
    return prior.request === request ? { data: prior.view, error: null } : { data: null, error: { code: "23505", message: "STOCK_OPERATION_CONFLICT" } };
  }
  const entry = (turn.data as FakeData).catalog!.find((row) => row.approvalId === approvalId && row.packageId === packageId)!;
  const view = proposalView({
    id: args.p_id, businessId: args.p_business_id, venueId: args.p_venue_id, operationKey,
    summary: {
      ...proposalView().summary, approvalId, packageId, packageCount, sourceRef, hasCost: false,
      producerName: entry.producerName, wineName: entry.wineName, vintageKind: entry.vintageKind, vintageYear: entry.vintageYear,
      packageKind: entry.packageKind, volumeMl: entry.volumeMl,
    },
  });
  proposals.set(args.p_id, { request, view });
  return { data: view, error: null };
}

function signIn(grants = [grant({ can_receive: true })], userId: string | null = IDS.user) {
  createClientMock.mockResolvedValue(fakeClient(world(grants), { userId }).client);
}

beforeEach(() => {
  vi.clearAllMocks();
  resetConversationStore();
  turn.models = [];
  turn.data = STOCK;
  turn.guided = false;
  turn.script = [{ kind: "tool", callId: "c1", name: "stock_on_hand", input: { packageId: WINE.packageId } }, LOOKUP, { kind: "propose", intent: SIX }];
  proposals = new Map();
  transportClientMock.mockResolvedValue({ rpc: vi.fn(proposeRpc) });
  signIn();
});

describe("POST /api/pilot/agent/turn over the real context resolver and read tools", () => {
  it("receives six bottles: context, a stock read, one proposal, and the stored outcome on replay", async () => {
    const derived = await deriveConversationId(OWNER, START_KEY);
    const response = await POST(post(first()));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.conversation).toEqual({ id: derived, turn: 1 });
    expect(body.scope).toEqual(here);
    expect(body.result).toMatchObject({ kind: "proposal", proposal: { status: "pending", summary: SIX_SUMMARY } });
    expect(body.message).toBe(SIX_MESSAGE);
    const shown = turn.models[0].seen[1].at(-1)!;
    expect(shown.role).toBe("tool");
    expect(JSON.parse(shown.text).data.groups[0]).toMatchObject({ packageId: WINE.packageId, sealedPackages: 4 });

    const replay = await (await POST(post(first()))).json();
    expect(replay).toMatchObject({ replay: true, conversation: { id: derived, turn: 1 }, message: SIX_MESSAGE,
      turn: { turn: 1, status: "answered", resultKind: "proposal", proposalId: body.result.proposal.id, replyText: SIX_MESSAGE } });
    expect(turn.models[1].seen).toHaveLength(0);
    expect(transportClientMock).toHaveBeenCalledTimes(1);
    expect(proposals.size).toBe(1);
  });

  it("refuses a changed message on the same turn before any model runs", async () => {
    expect((await (await POST(post(first()))).json()).message).toBe(SIX_MESSAGE);
    turn.script = [LOOKUP, { kind: "propose", intent: { ...SIX, packageCount: "7" } }];
    const changed = await POST(post(first("Receive seven bottles of Synthetic Reserve.")));
    expect(changed.status).toBe(409);
    expect(await changed.json()).toEqual({ code: "changed", message: "This turn was already sent with a different message. Reload the conversation to continue." });
    expect(turn.models[1].seen).toHaveLength(0);
    expect(proposals.size).toBe(1);
  });

  it("accepts conversation ids in any letter case and answers in canonical lowercase", async () => {
    const derived = await deriveConversationId(OWNER, START_KEY);
    const opened = await (await POST(post({ ...first(), startKey: START_KEY.toUpperCase() }))).json();
    expect(opened.conversation.id).toBe(derived);
    const next = await POST(post({ conversationId: derived.toUpperCase(), turn: 2, message: "And again.", screen: { route: "/pilot/stock" } }));
    expect(next.status).toBe(200);
    expect((await next.json()).conversation).toEqual({ id: derived, turn: 2 });
    expect(proposals.size).toBe(2);
  });

  it("answers a scope selected with uppercase ids for the canonical lowercase scope", async () => {
    // The pilot scope selection (src/lib/pilot/scope-context.ts) lowercases the query ids before it reads
    // and compares, so an uppercase spelling of a granted venue is the same venue, the same conversation
    // and the same proposal as its lowercase spelling.
    const derived = await deriveConversationId(OWNER, START_KEY);
    const response = await POST(post(first(), `businessId=${IDS.business.toUpperCase()}&venueId=${IDS.venue.toUpperCase()}`));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.scope).toEqual(here);
    expect(body.conversation).toEqual({ id: derived, turn: 1 });
    expect(body.result).toMatchObject({ kind: "proposal", proposal: { status: "pending", summary: SIX_SUMMARY } });
    const lower = await (await POST(post(first()))).json();
    expect(lower).toMatchObject({ replay: true, turn: { proposalId: body.result.proposal.id } });
    expect(proposals.size).toBe(1);
  });

  it("refuses a person without can_view_catalog before any model runs: pilot access needs it", async () => {
    signIn([grant({ can_receive: true, can_view_catalog: false })]);
    const response = await POST(post(first("What is on hand?")));
    expect(response.status).toBe(403);
    expect(turn.models).toHaveLength(0);
    expect(proposals.size).toBe(0);
  });

  it("refuses a signed-out caller with 401 before any model or tool runs", async () => {
    signIn(undefined, null);
    const response = await POST(post(first()));
    expect(response.status).toBe(401);
    expect(turn.models).toHaveLength(0);
    expect(transportClientMock).not.toHaveBeenCalled();
  });

  it("refuses a venue the person holds no grant for, before any model runs", async () => {
    const response = await POST(post(first(), `businessId=${IDS.business}&venueId=${IDS.otherVenue}`));
    expect(response.status).toBe(403);
    expect(turn.models).toHaveLength(0);
  });

  it("joins a short answer to the guided question before it, across two stored turns", async () => {
    const wine = (n: number, vintageYear: number) => identity(n, { producerName: "Producer 1", wineName: "Synthetic Reserve", vintageYear });
    turn.guided = true;
    turn.data = { ...STOCK, catalog: [catalogEntry(1, { ...here, ...wine(1, 2019) }), catalogEntry(2, { ...here, ...wine(2, 2020) })] };
    const asked = await (await POST(post(first("Receive 6 bottles of Synthetic Reserve")))).json();
    expect(asked.message).toContain("Which one arrived?");
    expect(asked.result.kind).toBe("answer");
    expect(proposals.size).toBe(0);

    const answered = await (await POST(post({ conversationId: asked.conversation.id, turn: 2, message: "1", screen: { route: "/pilot/stock" } }))).json();
    expect(answered.message).toBe("Here’s a delivery of 6 bottles of Synthetic Reserve 2019 to check. Nothing is in stock until you confirm it.");
    expect(answered.result).toMatchObject({ kind: "proposal", proposal: { status: "pending", summary: { packageId: wine(1, 2019).packageId, packageCount: "6" } } });
    expect(proposals.size).toBe(1);
  });

  it("never joins a short answer to a question that something else was asked after, though that was refused before it was stored", async () => {
    turn.guided = true;
    turn.data = { ...STOCK, catalog: [catalogEntry(1, { ...here, ...identity(1, { producerName: "Producer 1", wineName: "Synthetic Reserve", vintageYear: 2019 }) })] };
    const asked = await (await POST(post(first("Receive 2 cases of Synthetic Reserve")))).json();
    expect(asked.message).toContain("say how many bottles arrived");
    const second = { conversationId: asked.conversation.id, turn: 2, message: "12", screen: { route: "/pilot/stock" } };
    const answered = await (await POST(post({ ...second, interrupted: true }))).json();
    expect(answered.result.kind).toBe("answer");
    expect(proposals.size).toBe(0);
    // Said again after that, it still joins nothing older.
    expect((await (await POST(post({ ...second, turn: 3 }))).json()).result.kind).toBe("answer");
    expect(proposals.size).toBe(0);
  });
});
