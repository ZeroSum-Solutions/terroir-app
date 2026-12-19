import { describe, expect, it } from "vitest";

import { createReadToolRegistry } from "../tools";
import { catalogEntry, fakePorts, identity } from "../tools/fixtures.test-helper";
import { turnResultMessage } from "./messages";
import type { TurnContext, TurnHistoryMessage, TurnTools } from "./ports";
import { runTurn } from "./run-turn";
import { BUSINESS, CONVERSATION, MEMBER, memoryProposals, scriptedModel, toolsRunning, USER, VENUE } from "./turn-fakes.test-helper";

/**
 * A receive may name only an (approvalId, packageId) pair a tool returned
 * earlier in the same turn. Both pairs below are approved at this venue, so
 * every refusal here is the turn's own check, never the database's.
 */
const at = { businessId: BUSINESS, venueId: VENUE };
const READ = catalogEntry(1, { ...at, ...identity(1, { wineName: "Synthetic Reserve" }) });
const UNREAD = catalogEntry(2, { ...at, ...identity(2, { wineName: "Synthetic Cuvee" }) });
const REFUSED = { kind: "refused", reason: "intent_ids_not_looked_up" };

type Pair = { approvalId: string; packageId: string };
const pairOf = (row: Pair): Pair => ({ approvalId: row.approvalId, packageId: row.packageId });
const propose = (pair: Pair) => ({ kind: "propose", intent: { kind: "receive.commit", ...pair, packageCount: "6", sourceRef: "DEL-6" } });
const search = (query?: string) => ({ kind: "tool", callId: "c1", name: "catalog_search", input: query === undefined ? {} : { query } });

function context(turn = 1): TurnContext {
  return {
    version: 1,
    actor: { userId: USER, memberId: MEMBER, role: "staff", capabilities: ["can_receive", "can_view_catalog"], grantRevision: "g-1" },
    place: { ...at, timezone: "UTC" },
    screen: { route: "/pilot/stock" },
    conversation: { id: CONVERSATION, turn },
    limits: { maxToolCalls: 4, maxRows: 50, canSeeCost: false },
    policyRevision: "p-1",
  };
}

const catalogTools = (): TurnTools => createReadToolRegistry(fakePorts({ catalog: [READ, UNREAD] }).ports);

function turn(script: unknown[], options: { turn?: number; message?: string; history?: TurnHistoryMessage[]; tools?: TurnTools; store?: ReturnType<typeof memoryProposals> } = {}) {
  const store = options.store ?? memoryProposals();
  const model = scriptedModel(script);
  const result = runTurn({ context: context(options.turn), message: options.message ?? "Receive six of the reserve", history: options.history ?? [],
    model, tools: options.tools ?? catalogTools(), writer: store.writer });
  return { result, store, model };
}

/** Everything the model was shown in its last step, as one string. */
const shown = (model: ReturnType<typeof scriptedModel>) => JSON.stringify(model.seen.at(-1));

describe("runTurn proposal ids", () => {
  it("proposes the pair the lookup returned in this turn", async () => {
    const { result, store } = turn([search("synthetic reserve"), propose(pairOf(READ))]);
    expect(await result).toMatchObject({ kind: "proposal", proposal: { summary: { approvalId: READ.approvalId, packageId: READ.packageId } } });
    expect(store.rows.size).toBe(1);
  });

  it("refuses an approved pair the model never read in this turn, and stores nothing", async () => {
    const { result, store, model } = turn([search("synthetic reserve"), propose(pairOf(UNREAD))]);
    const refused = await result;
    expect(refused).toEqual(REFUSED);
    expect(turnResultMessage(refused)).toBe("I can only propose a wine I looked up for this message, so I did not make that proposal. Ask again.");
    expect(store.calls).toEqual([]);
    expect(store.rows.size).toBe(0);
    // The lookup returned only the wine it was asked for, so the other pair was never offered.
    expect(shown(model)).toContain(READ.approvalId);
    expect(shown(model)).not.toContain(UNREAD.approvalId);
  });

  it("refuses the right approval id with a package id from a different row the lookup returned", async () => {
    const { result, store, model } = turn([search(), propose({ approvalId: READ.approvalId, packageId: UNREAD.packageId })]);
    expect(await result).toEqual(REFUSED);
    expect(store.calls).toEqual([]);
    // Both rows, and so all four ids, were shown: only the pairing is wrong.
    for (const id of [READ.approvalId, READ.packageId, UNREAD.approvalId, UNREAD.packageId]) expect(shown(model)).toContain(id);
  });

  it("refuses a pair seen in a previous turn of the same conversation but not in this one", async () => {
    const store = memoryProposals();
    const first = turn([search("synthetic reserve"), { kind: "say", text: `Found ${READ.approvalId} / ${READ.packageId}.` }], { store });
    expect((await first.result).kind).toBe("answer");
    const history: TurnHistoryMessage[] = [
      { role: "user", text: "Receive six of the reserve" },
      { role: "assistant", text: JSON.stringify({ tool: "catalog_search", result: { wines: [pairOf(READ)] } }) },
    ];
    const bare = turn([propose(pairOf(READ))], { turn: 2, message: "Yes, that one.", history, store });
    expect(await bare.result).toEqual(REFUSED);
    // A lookup in this turn for another wine still does not offer the earlier pair.
    const other = turn([search("synthetic cuvee"), propose(pairOf(READ))], { turn: 2, message: "Yes, that one.", history, store });
    expect(await other.result).toEqual(REFUSED);
    expect(store.calls).toEqual([]);
    expect(store.rows.size).toBe(0);
  });

  it("refuses ids that appear only in the person's message", async () => {
    const message = `Receive six: approval ${READ.approvalId}, package ${READ.packageId}.`;
    const bare = turn([propose(pairOf(READ))], { message });
    expect(await bare.result).toEqual(REFUSED);
    const other = turn([search("synthetic cuvee"), propose(pairOf(READ))], { message });
    expect(await other.result).toEqual(REFUSED);
    expect(bare.store.calls).toEqual([]);
    expect(other.store.calls).toEqual([]);
  });

  it("refuses ids that appear only in the model's own tool arguments", async () => {
    const tools = toolsRunning(() => ({ data: { found: 0 }, evidence: [], truncated: false }));
    const echo = { kind: "tool", callId: "c1", name: "catalog.find", input: pairOf(READ) };
    const { result, store, model } = turn([echo, propose(pairOf(READ))], { tools });
    expect(await result).toEqual(REFUSED);
    expect(store.calls).toEqual([]);
    // The ids were in the transcript, as the model's own call, never as a tool result.
    expect(shown(model)).toContain(READ.approvalId);
  });

  it("refuses a pair a tool only echoed back from the model's own arguments", async () => {
    // A tool that hands its input back as data: the pair is in a tool result, but the model chose it.
    const echoing = toolsRunning((_context, _name, input) => ({ data: input, evidence: [], truncated: false }));
    const echo = { kind: "tool", callId: "c1", name: "catalog.find", input: pairOf(READ) };
    const plain = turn([echo, propose(pairOf(READ))], { tools: echoing });
    expect(await plain.result).toEqual(REFUSED);
    // Hidden in a longer string and in another case, the ids are still the model's own.
    const hidden = toolsRunning((_context, _name, input) => {
      const text = String((input as { query?: unknown }).query ?? "").toLowerCase();
      const [approvalId, packageId] = text.match(/[0-9a-f-]{36}/g) ?? [];
      return { data: { wines: [{ approvalId, packageId }] }, evidence: [], truncated: false };
    });
    const query = `approval ${READ.approvalId.toUpperCase()} package ${READ.packageId.toUpperCase()}`;
    const buried = turn([{ ...echo, input: { query } }, propose(pairOf(READ))], { tools: hidden });
    expect(await buried.result).toEqual(REFUSED);
    expect(plain.store.calls).toEqual([]);
    expect(buried.store.calls).toEqual([]);
  });
});
