import type { ReadState } from "@/domains/agents/conversation/read-labels";
import type { FakeData } from "@/domains/agents/tools/fixtures.test-helper";

import type { Person } from "./turn-fixtures";

/**
 * One scripted-model turn case. The person's words, a scripted model's steps
 * and the synthetic world go in; the REAL turn loop (`runTurn`) runs them over
 * the real read-tool registry and the in-memory proposal desk. A case is scored
 * on what the product computed: the tool calls, the result kind and code, the
 * evidence, the proposal's ids and count, and the stock. Never on wording: the
 * scripted text is the model's, so checking it would check the script.
 */
export type TurnEvalCase = {
  /** Stable, unique, kebab-case: the report's key. */
  id: string;
  /** What the person says. */
  says: string;
  /** Who is asking (default `receiver`). The context is built from these server facts. */
  who?: Person;
  /** The browser's hint, untrusted (default: the receiving screen). */
  hint?: unknown;
  /** Entities the server says this person may see here. */
  visible?: { kind: "bottle" | "wine" | "package" | "delivery" | "count"; id: string }[];
  /** The synthetic records the read ports return (default `WORLD`). */
  world?: FakeData;
  /** The person at the proposal desk: their grant capabilities (default: the context person's plus `can_correct`). */
  desk?: readonly string[];
  /** The scripted model's steps, in order. A malformed step is allowed on purpose. */
  steps: readonly unknown[];
  /**
   * An earlier turn of the same conversation, run first through the real turn
   * loop with the same tools and desk. The scored turn gets its words and its
   * answer's text as history; tool output never crosses turns.
   */
  earlier?: { says: string; steps: readonly unknown[] };
  /** Run the same turn a second time against the same desk (a replayed request). */
  replay?: true;
  expect: TurnEvalExpect;
};

/** `refused` and `failed` turn results are reported as `refusal` and `failure`. */
export type TurnResultKind = "answer" | "proposal" | "refusal" | "failure";

export type TurnEvalExpect = {
  result: TurnResultKind;
  /** The refusal or failure code. Required for those two kinds. */
  code?: string;
  /** Every tool the model asked for, in order, whether or not it ran. */
  toolCalls: string[];
  /** The tools the model was offered on its first step, when the case names them. */
  offered?: string[];
  /** For an answer: tool calls refused for access, in order (default none). */
  refusals?: { tool: string; code: string }[];
  /** For an answer: whether any tool call returned evidence. */
  grounded?: boolean;
  /** For an answer: evidence each named tool must cite (kinds present, and ids when given). */
  evidence?: { tool: string; kinds: string[]; ids?: string[] }[];
  /** For an answer: the exact set of `catalog_approval` ids the whole answer cites, across every group. */
  approvals?: string[];
  /** Evidence kinds no tool may cite. */
  noEvidenceKinds?: string[];
  /** For a proposal: what it must carry. The desk must hold it pending, and stock must not move. */
  proposal?: { approvalId: string; packageId: string; packageCount: string; sourceRef?: string };
  /** For an exact count proposal: the items it stored, in order, with their counted quantities. It must be pending. */
  count?: { items: ({ kind: "bottle"; bottleId: string; countedRemainingMl: number }
    | { kind: "sealed"; lotId: string; custodyLocationId: string; countedPackages: number })[] };
  /** Confirm the proposal at the desk afterwards: stock must then move by exactly its count. */
  confirm?: true;
  /** A subset each named tool reply (by call id) must match, as the model saw it. */
  toolReplies?: Record<string, unknown>;
  /** The exact set of (approvalId, packageId) pairs each named `catalog_search` reply (by call id) lists in `wines`. */
  replyPairs?: Record<string, { approvalId: string; packageId: string }[]>;
  /** Text every tool reply must contain somewhere in its data (a name returned as data). */
  repliesInclude?: string[];
  /** Read ports that must not be called (for example `costs`). */
  portsNotCalled?: string[];
  /** No tool reply may carry a key matching this (default checked: none). */
  replyKeysExclude?: RegExp;
  /** For an answer: what its reads add up to, as the turn labels it. */
  readState?: ReadState;
  /** For an answer: the fixed text the person sees after the model's words, exactly; null when none is added. */
  notice?: string | null;
  /**
   * For an answer: tracked bottles at places a read did not cover, as the turn
   * counted them (null when they could not be counted). Each such count must be
   * cited by a `stock_read` ref with the fixed label. A case that leaves this
   * out expects no uncounted bottles at all.
   */
  uncounted?: number | null;
};

/** How a turn labels its reads: the product's own type, so the two cannot drift. */
export type { ReadState };

/** One case as the report shows it. */
export type TurnEvalCaseReport = {
  id: string;
  says: string;
  pass: boolean;
  /** `answer`, `proposal`, `refusal` or `failure`. */
  resultKind: TurnResultKind;
  /** The refusal or failure code, or null. */
  resultCode: string | null;
  /** Every tool the model asked for, in order. */
  toolCalls: string[];
  /** The tool calls that reached the registry, in order. */
  toolRuns: string[];
  /** Tool calls refused for access within an answer. */
  refusals: { tool: string; code: string }[];
  /** Evidence kinds the turn kept, per tool. */
  evidence: { tool: string; kinds: string[] }[];
  /** For an answer: the turn's read label, or null. The runner always sets it. */
  readState?: string | null;
  /** For an answer: the fixed text added after the model's words, or null. The runner always sets it. */
  notice?: string | null;
  /** "passed", or every missed expectation joined with "; ". */
  reason: string;
};

export type AssistantEvalReport = {
  version: 1;
  suite: "assistant-turns";
  /** The pass rate the run must reach, from 0 to 1. */
  bar: number;
  totals: { cases: number; passed: number; failed: number; passRate: number };
  meetsBar: boolean;
  /** What the scorer does not score yet; a run that reaches one of these fails closed. */
  pending: string[];
  cases: TurnEvalCaseReport[];
};
