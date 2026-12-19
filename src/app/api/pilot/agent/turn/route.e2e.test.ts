import { beforeEach, describe, expect, it, vi } from "vitest";

import { IDS, fakeClient, grant, world } from "@/adapters/agents/context/fake-client.test-helper";
import { issueConversationId } from "@/domains/agents/conversation";
import { scriptedModel } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { proposalView } from "@/domains/agents/proposal-view.test-helper";
import { createReadToolRegistry } from "@/domains/agents/tools";
import { catalogEntry, fakePorts, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";

const createClientMock = vi.hoisted(() => vi.fn());
const transportClientMock = vi.hoisted(() => vi.fn());
const turn = vi.hoisted(() => ({ script: [] as unknown[], data: {} as unknown, models: [] as { seen: { role: string; text: string }[][] }[] }));
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock, createClientWithTransport: transportClientMock }));
vi.mock("@/lib/supabase/config", () => ({ requireSupabasePublicConfig: () => ({ url: "http://127.0.0.1:58321", publishableKey: "test" }) }));
/**
 * The real composition (`resolveTurnAssistant` and slice 1's context resolver
 * over the person's client), with two seams filled: the scripted model and the
 * real read tools over in-memory ports, because the fake client does not model
 * the stock ledger. The registry is the one the route would get otherwise.
 */
vi.mock("./assistant", async (original) => {
  const real = await original<typeof import("./assistant")>();
  return { ...real, resolveTurnAssistant: (client: Parameters<typeof real.resolveTurnAssistant>[0]) => {
    const model = scriptedModel(turn.script);
    turn.models.push(model);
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
const START_KEY = "5a000000-0000-4000-8000-0000000000e2";
const OWNER = { userId: IDS.user, actorId: IDS.actor, ...here };

const post = (body: unknown, query = `businessId=${IDS.business}&venueId=${IDS.venue}`) =>
  new Request(`http://127.0.0.1:3140/api/pilot/agent/turn?${query}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const first = (message = "Receive six bottles of Synthetic Reserve.") =>
  ({ startKey: START_KEY, turn: 1, message, history: [], screen: { route: "/pilot/stock" } });

let proposals: Map<string, unknown>;

function signIn(grants = [grant({ can_receive: true })], userId: string | null = IDS.user) {
  createClientMock.mockResolvedValue(fakeClient(world(grants), { userId }).client);
}

beforeEach(() => {
  vi.clearAllMocks();
  turn.models = [];
  turn.data = STOCK;
  turn.script = [{ kind: "tool", callId: "c1", name: "stock_on_hand", input: { packageId: WINE.packageId } }, { kind: "propose", intent: SIX }];
  proposals = new Map();
  transportClientMock.mockResolvedValue({ rpc: vi.fn(async (_name: string, args: { p_id: string; p_business_id: string; p_venue_id: string; p_payload: { operationKey: string } }) => {
    if (!proposals.has(args.p_id)) {
      proposals.set(args.p_id, proposalView({ id: args.p_id, businessId: args.p_business_id, venueId: args.p_venue_id, operationKey: args.p_payload.operationKey }));
    }
    return { data: proposals.get(args.p_id), error: null };
  }) });
  signIn();
});

describe("POST /api/pilot/agent/turn over the real context resolver and read tools", () => {
  it("receives six bottles: context, a stock read, one proposal, and the same proposal on replay", async () => {
    const issued = await issueConversationId(OWNER, START_KEY);
    const response = await POST(post(first()));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.conversation).toEqual({ id: issued, turn: 1 });
    expect(body.scope).toEqual(here);
    expect(body.result).toMatchObject({ kind: "proposal", proposal: { status: "pending" } });
    const shown = turn.models[0].seen[1].at(-1)!;
    expect(shown.role).toBe("tool");
    expect(JSON.parse(shown.text).data.groups[0]).toMatchObject({ packageId: WINE.packageId, sealedPackages: 4 });

    const replay = await (await POST(post(first()))).json();
    expect(replay.result.proposal.id).toBe(body.result.proposal.id);
    expect(proposals.size).toBe(1);
  });

  it("accepts conversation ids in any letter case and answers in canonical lowercase", async () => {
    const issued = await issueConversationId(OWNER, START_KEY);
    const opened = await (await POST(post({ ...first(), startKey: START_KEY.toUpperCase() }))).json();
    expect(opened.conversation.id).toBe(issued);
    const next = await POST(post({ conversationId: issued.toUpperCase(), turn: 2, message: "And again.", history: [], screen: { route: "/pilot/stock" } }));
    expect(next.status).toBe(200);
    expect((await next.json()).conversation).toEqual({ id: issued, turn: 2 });
    expect(proposals.size).toBe(2);
  });

  it("never answers for a scope selected with uppercase ids under another spelling", async () => {
    // Today the pilot scope selection compares ids as sent and refuses (403): it fails closed. If that selection
    // starts accepting any letter case, the turn must speak for the canonical lowercase scope.
    const response = await POST(post(first(), `businessId=${IDS.business.toUpperCase()}&venueId=${IDS.venue.toUpperCase()}`));
    if (response.status === 403) {
      expect(turn.models).toHaveLength(0);
      return;
    }
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.scope).toEqual(here);
    expect(body.conversation.id).toBe(await issueConversationId(OWNER, START_KEY));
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
});
