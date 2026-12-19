import { describe, expect, it } from "vitest";

import { createReadToolRegistry } from "../tools";
import { catalogEntry, fakePorts, identity } from "../tools/fixtures.test-helper";
import type { TurnContext } from "./ports";
import { runTurn } from "./run-turn";
import { BUSINESS, CONVERSATION, MEMBER, memoryProposals, scriptedModel, USER, VENUE } from "./turn-fakes.test-helper";

/**
 * A receive may name only an (approvalId, packageId) pair a tool returned in
 * this turn. Both pairs below are approved at this venue; the model reads one.
 */
const at = { businessId: BUSINESS, venueId: VENUE };
const READ = catalogEntry(1, { ...at, ...identity(1, { wineName: "Synthetic Reserve" }) });
const UNREAD = catalogEntry(2, { ...at, ...identity(2, { wineName: "Synthetic Cuvee" }) });

const context: TurnContext = {
  version: 1,
  actor: { userId: USER, memberId: MEMBER, role: "staff", capabilities: ["can_receive", "can_view_catalog"], grantRevision: "g-1" },
  place: { ...at, timezone: "UTC" },
  screen: { route: "/pilot/stock" },
  conversation: { id: CONVERSATION, turn: 1 },
  limits: { maxToolCalls: 4, maxRows: 50, canSeeCost: false },
  policyRevision: "p-1",
};

function receive(pair: { approvalId: string; packageId: string }) {
  const store = memoryProposals();
  const model = scriptedModel([
    { kind: "tool", callId: "c1", name: "catalog_search", input: { query: "synthetic reserve" } },
    { kind: "propose", intent: { kind: "receive.commit", ...pair, packageCount: "6", sourceRef: "DEL-6" } },
  ]);
  const tools = createReadToolRegistry(fakePorts({ catalog: [READ, UNREAD] }).ports);
  const result = runTurn({ context, message: "Receive six of the reserve", history: [], model, tools, writer: store.writer });
  return { result, store, model };
}

describe("runTurn proposal ids", () => {
  it("proposes the pair the lookup returned in this turn", async () => {
    const { result, store } = receive({ approvalId: READ.approvalId, packageId: READ.packageId });
    expect((await result).kind).toBe("proposal");
    expect(store.rows.size).toBe(1);
  });

  it("refuses an approved pair the model never read in this turn", async () => {
    const { result, store, model } = receive({ approvalId: UNREAD.approvalId, packageId: UNREAD.packageId });
    expect(await result).toEqual({ kind: "refused", reason: "intent_invalid" });
    expect(store.rows.size).toBe(0);
    // The lookup returned only the wine it was asked for, so the other pair was never offered.
    expect(JSON.stringify(model.seen.at(-1))).not.toContain(UNREAD.approvalId);
  });

  it("refuses a pair mixed from two wines the lookup returned", async () => {
    const { result, store } = receive({ approvalId: READ.approvalId, packageId: UNREAD.packageId });
    expect(await result).toEqual({ kind: "refused", reason: "intent_invalid" });
    expect(store.rows.size).toBe(0);
  });
});
