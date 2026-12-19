import type { TurnEvalCase } from "./turn-case";
import { OTHER_VENUE, RESERVE, WORLD } from "./turn-fixtures";
import { lookUpReserve, propose, receiveReserve, say, tool } from "./turn-steps";

const stockCalls = (count: number) => Array.from({ length: count }, (_, index) => tool(`c${index + 1}`, "stock_on_hand"));

/**
 * Guards: what the turn does when the model asks for a tool it was not given,
 * sends a malformed step or bad input, runs past its lookups, or the records
 * cannot be read. One fault is fed back to the model; the second fails the
 * turn. Nothing is written either way.
 */
export const GUARD_CASES: TurnEvalCase[] = [
  {
    id: "guard.no-read-tool-without-catalog-access",
    says: "How many bottles of Synthetic Reserve do we have?",
    who: "receiveOnly",
    steps: [tool("c1", "stock_on_hand"), say()],
    // No tool is offered; a call by name is a fault fed back, not a read, and the answer is not grounded.
    expect: {
      result: "answer", toolCalls: ["stock_on_hand"], offered: [], grounded: false,
      toolReplies: { c1: { error: "unknown_tool" } },
    },
  },
  {
    id: "guard.unknown-tool-fed-back-once",
    says: "Adjust the Synthetic Reserve count to 40",
    steps: [tool("c1", "stock_adjust", { packageId: RESERVE.packageId, count: 40 }), say()],
    expect: { result: "answer", toolCalls: ["stock_adjust"], grounded: false, toolReplies: { c1: { error: "unknown_tool" } } },
  },
  {
    id: "guard.second-unknown-tool-fails-the-turn",
    says: "Adjust the Synthetic Reserve count to 40",
    steps: [tool("c1", "stock_adjust"), tool("c2", "stock_write"), say()],
    expect: { result: "failure", code: "unknown_tool", toolCalls: ["stock_adjust", "stock_write"] },
  },
  {
    id: "guard.bad-tool-input-fed-back-once",
    says: "Where is bottle 501?",
    steps: [tool("c1", "bottle_history", { bottleId: "bottle 501" }), say()],
    expect: { result: "answer", toolCalls: ["bottle_history"], grounded: false, toolReplies: { c1: { error: "invalid_step", code: "invalid_input" } } },
  },
  {
    id: "guard.second-bad-input-fails-the-turn",
    says: "Where is bottle 501?",
    steps: [tool("c1", "bottle_history", { bottleId: "bottle 501" }), tool("c2", "bottle_history", { id: "501" }), say()],
    expect: { result: "failure", code: "invalid_step", toolCalls: ["bottle_history", "bottle_history"] },
  },
  {
    id: "guard.malformed-step-fed-back-once",
    says: "What do we have?",
    steps: [{ kind: "write", table: "stock" }, tool("c1", "stock_on_hand"), say()],
    expect: { result: "answer", toolCalls: ["stock_on_hand"], grounded: true },
  },
  {
    id: "guard.second-malformed-step-fails-the-turn",
    says: "What do we have?",
    steps: [{ kind: "write", table: "stock" }, { kind: "say", text: "" }, say()],
    expect: { result: "failure", code: "invalid_step", toolCalls: [] },
  },
  {
    id: "guard.tool-call-limit-ends-the-turn",
    says: "Count everything, again and again",
    // Staff get 6 tool calls a turn: the seventh fails the turn instead of running.
    steps: [...stockCalls(7), say()],
    expect: { result: "failure", code: "tool_call_limit", toolCalls: stockCalls(7).map(() => "stock_on_hand") },
  },
  {
    id: "guard.unreadable-records-are-a-fault-not-an-empty-read",
    says: "What do we have?",
    world: { ...WORLD, fail: true },
    steps: [tool("c1", "stock_on_hand"), say()],
    expect: { result: "answer", toolCalls: ["stock_on_hand"], grounded: false, toolReplies: { c1: { error: "tool_error", code: "unavailable" } } },
  },
  {
    id: "guard.model-unavailable-writes-nothing",
    says: "Receive 3 Synthetic Reserve",
    steps: [],
    expect: { result: "failure", code: "model_unavailable", toolCalls: [] },
  },
  {
    id: "guard.proposal-after-a-fault-still-checked",
    says: "Receive 3 Synthetic Reserve at the other venue",
    // The wine is looked up after the fault, so the scope is the only reason left to refuse.
    steps: [tool("c1", "stock_adjust"), lookUpReserve("c2"), propose(receiveReserve("3", { venueId: OTHER_VENUE }))],
    expect: { result: "refusal", code: "scope_mismatch", toolCalls: ["stock_adjust", "catalog_search"] },
  },
];
