import { id } from "@/domains/agents/tools/fixtures.test-helper";

import type { TurnEvalCase } from "./turn-case";
import { RESERVE, TRACKED_BOTTLE } from "./turn-fixtures";
import { propose, tool } from "./turn-steps";

/** The reserve's sealed lot and its place, and the blanc's, as the world holds them. */
const RESERVE_LOT = { lotId: id(301), custodyLocationId: id(401) };
const BLANC_LOT = { lotId: id(302), custodyLocationId: id(402) };

const countOf = (items: unknown[]) => ({ kind: "count.commit", items });
const readReserve = tool("c1", "stock_on_hand", { packageId: RESERVE.packageId });
const RESERVE_COUNT = [
  { kind: "bottle" as const, bottleId: TRACKED_BOTTLE, countedRemainingMl: 300 },
  { kind: "sealed" as const, ...RESERVE_LOT, countedPackages: 3 },
];

/**
 * Exact counts: a turn may propose one exact count, of open bottles and sealed
 * lots the stock read returned in this turn, for a person whose grant may count.
 * Identity and scope come from the context, the desk stores it pending, and
 * nothing reaches stock until a person confirms it.
 */
export const COUNT_CASES: TurnEvalCase[] = [
  {
    id: "count.proposal-from-looked-up-ids",
    says: "I counted the Synthetic Reserve: the open bottle has 300ml left and the rack holds 3 sealed",
    who: "counter",
    steps: [readReserve, propose(countOf(RESERVE_COUNT))],
    expect: { result: "proposal", toolCalls: ["stock_on_hand"], count: { items: RESERVE_COUNT } },
  },
  {
    id: "count.refused-for-an-id-the-turn-never-read",
    says: "Count 1 sealed Synthetic Blanc",
    who: "counter",
    steps: [readReserve, propose(countOf([{ kind: "sealed", ...BLANC_LOT, countedPackages: 1 }]))],
    // Only the reserve was read: the blanc lot is a real one, but this turn never looked it up.
    expect: { result: "refusal", code: "intent_ids_not_looked_up", toolCalls: ["stock_on_hand"] },
  },
  {
    id: "count.refused-without-can-count",
    says: "I counted the Synthetic Reserve: 300ml in the open bottle and 3 sealed",
    who: "receiver",
    steps: [readReserve, propose(countOf(RESERVE_COUNT))],
    expect: { result: "refusal", code: "capability_missing", toolCalls: ["stock_on_hand"] },
  },
];
