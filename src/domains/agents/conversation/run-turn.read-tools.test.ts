import { describe, expect, it } from "vitest";

import { evidenceRefSchema, TOOL_ROW_CEILING } from "../tools/contract";
import { createReadToolRegistry, type ToolPorts } from "../tools";
import {
  bottle, bottleRecord, catalogEntry, costRow, fakePorts, identity, lot, receiptLine, type FakeData,
} from "../tools/fixtures.test-helper";
import type { ModelStep, TurnContext, TurnModel, TurnResult } from "./ports";
import { TURN_EVIDENCE_LIMIT } from "./evidence";
import { MAX_SIZE } from "./json-value";
import { historyFromTurns, turnCompletion } from "./conversation-state";
import { turnResultMessage } from "./messages";
import { WINE_FACTS_NOTICE, usedWineFacts } from "./read-labels";
import { runTurn } from "./run-turn";
import { BUSINESS, CONVERSATION, MEMBER, memoryProposals, OTHER_VENUE, scriptedModel, USER, VENUE } from "./turn-fakes.test-helper";

/**
 * The real read tools (slice 2) through the real turn loop (slice 3), over
 * in-memory ports: the registry, its refusals, its evidence and its cost rule
 * are the ones the route composes, only the rows are synthetic.
 */
const at = { businessId: BUSINESS, venueId: VENUE };
const WINE = identity(1, { wineName: "Synthetic Reserve" });
const NV = identity(2, { vintageKind: "non_vintage", vintageYear: null });
const UNKNOWN = identity(3, { vintageKind: "unknown", vintageYear: null });

function context(overrides: { capabilities?: string[]; maxToolCalls?: number; maxRows?: number; entity?: TurnContext["screen"]["entity"] } = {}): TurnContext {
  return {
    version: 1,
    actor: { userId: USER, memberId: MEMBER, role: "staff", capabilities: overrides.capabilities ?? ["can_receive", "can_view_catalog"], grantRevision: "g-1" },
    place: { businessId: BUSINESS, venueId: VENUE, timezone: "UTC" },
    screen: { route: "/pilot/stock", ...(overrides.entity ? { entity: overrides.entity } : {}) },
    conversation: { id: CONVERSATION, turn: 1 },
    limits: { maxToolCalls: overrides.maxToolCalls ?? 8, maxRows: overrides.maxRows ?? 50, canSeeCost: false },
    policyRevision: "p-1",
  };
}

const world: FakeData = {
  stock: {
    lots: [lot(1, 1, 4, WINE, at), lot(2, 2, 2, NV, at), lot(3, 1, 1, UNKNOWN, at)],
    bottles: [bottle(1, 1, 1, "open", 450, WINE, at)],
  },
  bottles: [bottleRecord({ ...at, identity: WINE, wineId: WINE.wineId })],
  receipts: [receiptLine(1, 1, 6, "2026-06-14T09:00:00.000Z", { ...at, packageId: WINE.packageId, wineName: WINE.wineName })],
  costs: [costRow(1, 1, at)],
  catalog: [catalogEntry(1, { ...at, ...WINE })],
};

const call = (callId: string, name: string, input: unknown = {}) => ({ kind: "tool", callId, name, input });
const say = { kind: "say", text: "Here is what the records show." };

function run(script: unknown[], ctx = context(), data = world, store = memoryProposals()) {
  const ports: ToolPorts = fakePorts(data).ports;
  const model = scriptedModel(script);
  const result = runTurn({ context: ctx, message: "What do we have?", history: [], model, tools: createReadToolRegistry(ports), writer: store.writer });
  return { result, model, store };
}

function answer(result: TurnResult) {
  if (result.kind !== "answer") throw new Error(`expected an answer, got ${JSON.stringify(result)}`);
  return result;
}

const toolReplies = (seen: { role: string; text: string }[][]) =>
  seen.at(-1)!.filter((message) => message.role === "tool").map((message) => JSON.parse(message.text) as Record<string, unknown>);

describe("runTurn over the real read tools", () => {
  it("runs the stock, bottle, receiving and screen tools in one turn and answers grounded in their evidence", async () => {
    const { result, model } = run([
      call("c1", "stock_on_hand"), call("c2", "bottle_history", { bottleId: bottleRecord().bottleId }),
      call("c3", "receiving_recent"), call("c4", "screen_describe_entity"), say,
    ], context({ entity: { kind: "wine", id: WINE.wineId } }));
    const done = answer(await result);
    expect(done).toMatchObject({ grounded: true, refusals: [], evidenceTrimmed: false });
    expect(done.evidence.map((group) => group.tool)).toEqual(["stock_on_hand", "bottle_history", "receiving_recent", "screen_describe_entity"]);
    const refs = done.evidence.flatMap((group) => group.refs);
    const kinds = new Set(refs.map((ref) => ref.kind));
    expect(kinds).toEqual(new Set(["stock_lot", "bottle", "receipt_line"]));
    for (const ref of refs) expect(evidenceRefSchema.safeParse(ref).success).toBe(true);
    const replies = toolReplies(model.seen);
    expect(replies).toHaveLength(4);
    for (const reply of replies) expect(reply).not.toHaveProperty("error");
    expect(JSON.stringify(replies)).toContain("Synthetic Reserve");
  });

  it("offers no tool to a caller without can_view_catalog, and a call by name is a fault, not a read", async () => {
    const { result, model } = run([call("c1", "stock_on_hand"), say], context({ capabilities: ["can_receive"] }));
    const done = answer(await result);
    expect(done).toMatchObject({ grounded: false, evidence: [] });
    expect(toolReplies(model.seen)).toEqual([{ error: "unknown_tool" }]);
  });

  it("refuses a record from another venue, then recovers with a read that is allowed", async () => {
    const foreign = { ...world, bottles: [bottleRecord({ venueId: OTHER_VENUE, businessId: BUSINESS, identity: WINE })] };
    const { result, model } = run([
      call("c1", "bottle_history", { bottleId: bottleRecord().bottleId }), call("c2", "stock_on_hand"), say,
    ], context(), foreign);
    const done = answer(await result);
    expect(done.refusals).toEqual([{ callId: "c1", tool: "bottle_history", code: "scope_mismatch" }]);
    expect(done).toMatchObject({ grounded: true });
    expect(done.evidence.map((group) => group.tool)).toEqual(["stock_on_hand"]);
    const [refused, read] = toolReplies(model.seen);
    expect(refused).toMatchObject({ refused: "scope_mismatch" });
    expect(read).toHaveProperty("data");
  });

  // Cost shown or hidden is proven over the real context builder and grants in
  // src/adapters/agents/context/turn-cost.test.ts: a context here never claims cost.

  it("keeps several evidence-heavy reads with long Unicode labels and mixed vintages inside every bound", async () => {
    const long = "🍷".repeat(300);
    const wines = Array.from({ length: 260 }, (_, n) => identity(n + 10, {
      producerName: `${long} ${n}`, wineName: `Cuvée ${long}`,
      ...(n % 3 === 0 ? { vintageKind: "non_vintage" as const, vintageYear: null }
        : n % 3 === 1 ? { vintageKind: "unknown" as const, vintageYear: null } : { vintageYear: 1990 + (n % 30) }),
    }));
    const heavy: FakeData = { ...world, stock: {
      lots: wines.map((wine, n) => lot(n + 10, (n % 40) + 1, 1 + (n % 5), wine, { ...at, locationLabel: `Étagère ${long}` })),
      bottles: [],
    } };
    const { result, model } = run([call("c1", "stock_on_hand"), call("c2", "stock_on_hand"), call("c3", "stock_on_hand"), say],
      context({ maxToolCalls: 8, maxRows: 200 }), heavy);
    const done = answer(await result);
    const refs = done.evidence.flatMap((group) => group.refs);
    expect(refs.length).toBeLessThanOrEqual(TURN_EVIDENCE_LIMIT);
    expect(done.evidenceTrimmed).toBe(true);
    // 260 groups per read: the row ceiling (200) and the evidence ceiling (200) both bind in every result, and
    // three such reads share one turn budget of 200: a fair share each, the rest counted as dropped.
    expect(done.evidence.map((group) => [group.refs.length, group.observed, group.dropped, group.trimmed]))
      .toEqual([[67, 200, 133, true], [67, 200, 133, true], [66, 200, 134, true]]);
    for (const ref of refs) {
      expect(evidenceRefSchema.safeParse(ref).success).toBe(true);
      expect(ref.label.length).toBeLessThanOrEqual(500);
      expect(ref.label).not.toMatch(/[\uD800-\uDBFF]$/);
    }
    const replies = toolReplies(model.seen);
    expect(replies).toHaveLength(3);
    // The model sees each whole result (data, not the evidence refs), mixed vintages named apart.
    for (const reply of replies) {
      expect(Object.keys(reply)).toEqual(["data", "truncated"]);
      expect(reply.truncated).toBe(true);
      expect((reply.data as { groups: unknown[] }).groups).toHaveLength(TOOL_ROW_CEILING);
    }
    // Worst-case labels make each reply about 440,000 UTF-16 code units of JSON (string length, not bytes): inside
    // the 2,000,000-code-unit snapshot cap (MAX_SIZE), far past a model context. Sizing a transcript budget is left
    // to the change that connects a real model (see the PR's deferrals).
    for (const message of model.seen.at(-1)!.filter((entry) => entry.role === "tool")) {
      expect(message.text.length).toBeGreaterThan(400_000);
      expect(message.text.length).toBeLessThan(MAX_SIZE);
    }
    const shown = JSON.stringify(replies[0]);
    expect(shown).toContain(" · NV · ");
    expect(shown).toContain("vintage unknown");
    expect(shown).toMatch(/ · 20[01][0-9] · /);
  });

  it("receives six bottles: reads, proposes once, and a replay of the same turn returns the same proposal", async () => {
    const store = memoryProposals();
    const script = [
      call("c1", "catalog_search", { query: "synthetic reserve" }),
      { kind: "propose", intent: { kind: "receive.commit", approvalId: catalogEntry(1).approvalId, packageId: WINE.packageId, packageCount: "6", sourceRef: "DEL-6" } },
    ];
    const first = await run(script, context(), world, store).result;
    const again = await run(script, context(), world, store).result;
    expect(first.kind).toBe("proposal");
    expect(again.kind).toBe("proposal");
    if (first.kind !== "proposal" || again.kind !== "proposal") return;
    expect(again.proposal.id).toBe(first.proposal.id);
    expect(store.rows.size).toBe(1);
    expect(store.stock.bottles).toBe(0);
  });

  it("receives a wine never stocked here: the model proposes with the ids it read from the lookup", async () => {
    const store = memoryProposals();
    const approved = catalogEntry(1, { ...at, ...WINE });
    // Nothing but the approval exists: no stock, no bottle, no earlier receipt to borrow ids from.
    const tools = createReadToolRegistry(fakePorts({ catalog: [approved] }).ports);
    const replies: { match: string; wines: { approvalId: string; packageId: string }[] }[] = [];
    const model: TurnModel = {
      async next({ messages }) {
        const reply = messages.filter((message) => message.role === "tool").at(-1);
        if (!reply) return call("c1", "catalog_search", { query: "synthetic resreve" }) as ModelStep;
        const { data } = JSON.parse(reply.text) as { data: (typeof replies)[number] };
        replies.push(data);
        const [wine] = data.wines;
        return { kind: "propose", intent: { kind: "receive.commit", approvalId: wine.approvalId, packageId: wine.packageId, packageCount: "6", sourceRef: "DEL-6" } } as ModelStep;
      },
    };
    const done = await runTurn({ context: context(), message: "Receive six Synthetic Resreve, delivery DEL-6", history: [], model, tools, writer: store.writer });
    expect(done.kind).toBe("proposal");
    expect(replies).toEqual([expect.objectContaining({ match: "close", matched: 1, approvedPackages: 1 })]);
    expect(replies[0].wines).toEqual([expect.objectContaining({ approvalId: approved.approvalId, packageId: approved.packageId })]);
    expect(store.rows.size).toBe(1);
    expect(JSON.stringify([...store.rows.values()])).toContain(approved.approvalId);
    expect(store.stock.bottles).toBe(0);
  });

  it("answers which wines can be received here, grounded in the catalog read even when none is approved", async () => {
    const listed = answer(await run([call("c1", "catalog_search"), say]).result);
    expect(listed).toMatchObject({ grounded: true, refusals: [] });
    expect(listed.evidence.map((group) => group.tool)).toEqual(["catalog_search"]);
    const empty = answer(await run([call("c1", "catalog_search", { query: "sancerre" }), say], context(), { ...world, catalog: [] }).result);
    expect(empty).toMatchObject({ grounded: true });
    expect(empty.evidence.flatMap((group) => group.refs).map((ref) => ref.kind)).toEqual(["catalog_read"]);
  });
});

describe("an answer given after one that used wine facts", () => {
  const talk = async (repeatsHistory: boolean | undefined) => {
    const model = { ...scriptedModel(Array.from({ length: 12 }, () => ({ kind: "say", text: "It is the big one." }))), ...(repeatsHistory === undefined ? {} : { repeatsHistory }) };
    const turns = [{ turn: 1, personText: "Which wine is full?", ...turnCompletion({ kind: "answer", text: "", evidence: [], toolCalls: [] } as never, `Hill Syrah.\n\n${WINE_FACTS_NOTICE}`) }];
    for (let turn = 2; turn <= 13; turn += 1) {
      const result = await runTurn({ context: context(), model, tools: createReadToolRegistry(fakePorts(world).ports), writer: memoryProposals(), history: historyFromTurns(turns, turn), message: "And?" } as never);
      turns.push({ turn, personText: "And?", ...turnCompletion(result, turnResultMessage(result)) });
    }
    return turns.slice(1).map((turn) => usedWineFacts(turn.replyText!));
  };

  it("is marked too, long after the first one has left the history", async () => {
    expect(await talk(undefined)).toEqual(Array(12).fill(true));
  });

  it("is not marked for a model that never repeats what was said", async () => {
    expect(await talk(false)).toEqual(Array(12).fill(false));
  });
});
