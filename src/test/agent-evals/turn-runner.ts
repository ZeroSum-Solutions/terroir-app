import { isDeepStrictEqual } from "node:util";

import { buildAgentContext, type AgentContext } from "@/domains/agents/context";
import { runTurn, type TurnHistoryMessage, type TurnResult } from "@/domains/agents/conversation";
import { memoryProposals } from "@/domains/agents/conversation/fake-desk.test-helper";
import type { ModelInput, ModelStep } from "@/domains/agents/model";
import { createReadToolRegistry, type ToolRegistry } from "@/domains/agents/tools";
import { fakePorts } from "@/domains/agents/tools/fixtures.test-helper";

import type { AdapterVersion, AssistantEvalReport, LaneTurnCase, TurnEvalCaseReport, TurnResultKind } from "./turn-case";
import { memoryCounts } from "./turn-count-desk";
import { BUSINESS, PEOPLE, turnFacts, VENUE, WORLD, WORLD_NAMES } from "./turn-fixtures";
import { adapterVersion, applicable, recordingModel, SCRIPTED_LANE, type Lane, type LaneTurn } from "./turn-lanes";
import { provenanceFailures, recordingRegistry, type RegistryCall } from "./turn-provenance";
import { readsFailures, readsSeen } from "./turn-reads-score";
import { callIdFailures, listedPairs, PENDING, shownFailures } from "./turn-shown";
import { statesFailures } from "./turn-states-score";

const SCOPE = { businessId: BUSINESS, venueId: VENUE };
const DEFAULT_HINT = { route: "/pilot/receiving" };

/** What one run of a case produced: the turn's result and everything the fakes saw. */
export type TurnEvalRun = {
  context: AgentContext;
  result: TurnResult;
  replayed: TurnResult | null;
  toolCalls: string[];
  /** The input of each of those calls, in order. */
  toolInputs: unknown[];
  /** Requests that reached the fake provider in the scored turn; null on a lane with no provider. */
  providerCalls: number | null;
  /** Every call that reached the registry in the scored turn, with what the registry returned. */
  registryCalls: RegistryCall[];
  /** The same for the replayed turn (empty when the case does not replay). */
  replayRegistryCalls: RegistryCall[];
  /** What the replayed turn's model received on each step (empty when the case does not replay). */
  replayModelCalls: readonly ModelInput[];
  /** The case's earlier turn, when it has one: its result, its registry calls, its model inputs and the history the scored turn got. */
  earlier: { result: TurnResult; registryCalls: RegistryCall[]; modelCalls: readonly ModelInput[]; history: TurnHistoryMessage[] } | null;
  toolRuns: string[];
  modelCalls: readonly ModelInput[];
  portCalls: string[];
  store: ReturnType<typeof memoryProposals>;
  /** The count half of the desk: count proposals the turn stored. */
  counts: ReturnType<typeof memoryCounts>;
  /** Stock at the desk right after the turn, before any confirmation. */
  stockAfterTurn: number;
  /** The status of every proposal row, receiving and count, right after the turn. */
  rowsAfterTurn: string[];
  /** Stock after the case confirmed its proposal, or null when it did not. */
  stockAfterConfirm: number | null;
};

const KIND: Record<TurnResult["kind"], TurnResultKind> = { answer: "answer", proposal: "proposal", refused: "refusal", failed: "failure" };

function codeOf(result: TurnResult): string | null {
  return result.kind === "refused" || result.kind === "failed" ? result.reason : null;
}

/** The tool steps the model actually returned. */
const requested = (steps: readonly unknown[]) => (steps as (Partial<ModelStep> | null)[])
  .flatMap((step) => (step?.kind === "tool" && typeof step.name === "string" ? [{ name: step.name, input: step.input }] : []));

type Desk = { store: ReturnType<typeof memoryProposals>; counts: ReturnType<typeof memoryCounts> };

async function turnOnce(lane: Lane, turn: LaneTurn, history: TurnHistoryMessage[], context: AgentContext, registry: ToolRegistry,
  { store, counts }: Desk, toolRuns: string[]) {
  const { model, providerCalls } = lane.create(turn);
  const recorded = recordingModel(model);
  // The registry is called at most once per step, right after the model returned it: the last recorded step.
  const { tools, calls } = recordingRegistry(registry, recorded.steps, () => recorded.steps.length - 1, toolRuns);
  const writer = { propose: store.writer.propose.bind(store.writer), proposeCount: counts.writer.proposeCount.bind(counts.writer) };
  const result = await runTurn({ context, message: turn.says, history, model: recorded.model, tools, writer });
  return { result, calls, modelCalls: recorded.calls, steps: recorded.steps, providerCalls: providerCalls?.() ?? null };
}

/** Runs the case's earlier turn, if any, and the history the scored turn then gets: its words and its answer's text only. */
async function earlierTurn(lane: Lane, testCase: LaneTurnCase, context: AgentContext, registry: ToolRegistry, desk: Desk) {
  if (!testCase.earlier) return { earlier: null, history: [] };
  const { result, calls, modelCalls } = await turnOnce(lane, testCase.earlier, [], context, registry, desk, []);
  const history: TurnHistoryMessage[] = result.kind === "answer"
    ? [{ role: "user", text: testCase.earlier.says }, { role: "assistant", text: result.text }] : [];
  return { earlier: { result, registryCalls: calls, modelCalls, history }, history };
}

/** Runs one case through the real turn loop with the lane's model. No network and no key on any lane. */
export async function runTurnCase(testCase: LaneTurnCase, lane: Lane = SCRIPTED_LANE): Promise<TurnEvalRun> {
  const who = testCase.who ?? "receiver";
  const visible = testCase.visible ?? [];
  const context = buildAgentContext({
    facts: turnFacts(who),
    hint: testCase.hint ?? DEFAULT_HINT,
    isEntityVisible: (entity) => visible.some((candidate) => candidate.kind === entity.kind && candidate.id === entity.id),
  });
  const world = testCase.world ?? WORLD;
  const { ports, calls } = fakePorts(world);
  const registry = createReadToolRegistry(testCase.variance ? { ...ports, variance: { readVariance: async () => testCase.variance! } } : ports);
  const toolRuns: string[] = [];
  const deskCapabilities = testCase.desk ?? [...PEOPLE[who].capabilities, "can_correct"];
  const store = memoryProposals(deskCapabilities);
  const counts = memoryCounts(deskCapabilities, world.stock);
  const desk = { store, counts };
  const { earlier, history } = await earlierTurn(lane, testCase, context, registry, desk);
  const turn = await turnOnce(lane, testCase, history, context, registry, desk, toolRuns);
  const { result, modelCalls } = turn;
  const asked = requested(turn.steps);
  const stockAfterTurn = store.stock.bottles;
  const rowsAfterTurn = [...[...store.rows.values()].map((row) => row.view), ...counts.rows.values()].map((view) => view.status);
  const again = testCase.replay ? await turnOnce(lane, testCase, history, context, registry, desk, toolRuns) : null;
  let stockAfterConfirm: number | null = null;
  if (testCase.expect.confirm && result.kind === "proposal" && result.proposal.kind !== "count.commit") {
    await store.desk.confirm(SCOPE, { proposalId: result.proposal.id, digest: result.proposal.digest });
    stockAfterConfirm = store.stock.bottles;
  }
  return {
    context, result, replayed: again?.result ?? null, toolCalls: asked.map(({ name }) => name),
    toolInputs: asked.map(({ input }) => input), providerCalls: turn.providerCalls, toolRuns, modelCalls,
    registryCalls: turn.calls, replayRegistryCalls: again?.calls ?? [], replayModelCalls: again?.modelCalls ?? [], earlier,
    portCalls: calls.map((call) => call.port), store, counts, stockAfterTurn, rowsAfterTurn, stockAfterConfirm,
  };
}

function subsetFailures(expected: unknown, actual: unknown, path: string): string[] {
  if (expected !== null && typeof expected === "object" && !Array.isArray(expected)) {
    if (actual === null || typeof actual !== "object") return [`${path}: expected an object, got ${JSON.stringify(actual)}`];
    return Object.entries(expected).flatMap(([key, value]) =>
      subsetFailures(value, (actual as Record<string, unknown>)[key], `${path}.${key}`));
  }
  return isDeepStrictEqual(expected, actual) ? [] : [`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`];
}

function hasKey(value: unknown, pattern: RegExp): boolean {
  if (Array.isArray(value)) return value.some((item) => hasKey(item, pattern));
  if (value === null || typeof value !== "object") return false;
  return Object.entries(value).some(([key, child]) => pattern.test(key) || hasKey(child, pattern));
}

/** The tool replies the model saw on its last step, by call id, parsed. */
function toolReplies(run: TurnEvalRun): Map<string, unknown> {
  const last = run.modelCalls.at(-1)?.messages ?? [];
  return new Map(last.filter((message) => message.role === "tool" && message.callId !== undefined)
    .map((message) => [message.callId!, JSON.parse(message.text) as unknown]));
}

/** Whether any tool message the model saw on its last step, with a call id or without, has a key matching `pattern`; text that is not JSON is matched as text. */
function anyReplyKey(run: TurnEvalRun, pattern: RegExp): boolean {
  return (run.modelCalls.at(-1)?.messages ?? []).filter((message) => message.role === "tool").some((message) => {
    try { return hasKey(JSON.parse(message.text), pattern); } catch { return pattern.test(message.text); }
  });
}

type Pair = { approvalId: string; packageId: string };
const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
const sortedPairs = (pairs: readonly Pair[]) => pairs.map(({ approvalId, packageId }) => ({ approvalId, packageId }))
  .sort((a, b) => a.approvalId.localeCompare(b.approvalId) || a.packageId.localeCompare(b.packageId));

/** Checks that hold for every case, whatever it expects. */
function invariantFailures(run: TurnEvalRun): string[] {
  const failures: string[] = [];
  if (run.stockAfterTurn !== 0) failures.push(`stock: moved by ${run.stockAfterTurn} before any confirmation`);
  const rows = run.rowsAfterTurn;
  const wanted = run.result.kind === "proposal" ? 1 : 0;
  if (rows.length !== wanted || run.store.rows.size + run.counts.rows.size !== wanted) failures.push(`desk: expected ${wanted} proposal row(s), got ${rows.length}`);
  if (rows.some((status) => status !== "pending")) failures.push(`desk: a proposal was ${JSON.stringify(rows)} before any confirmation`);
  run.modelCalls.forEach((call, index) => {
    if (!isDeepStrictEqual(call.context, run.context)) failures.push(`modelCalls[${index}].context differs from the built context`);
    const fixed = JSON.stringify({ tools: call.tools.map((tool) => [tool.name, tool.description, tool.inputJsonSchema]), context: call.context });
    for (const name of WORLD_NAMES) if (fixed.includes(name)) failures.push(`modelCalls[${index}]: record name ${JSON.stringify(name)} in a tool spec or the context`);
  });
  const turns = [{ result: run.result, calls: run.registryCalls, inputs: run.modelCalls, where: "evidence" },
    { result: run.replayed, calls: run.replayRegistryCalls, inputs: run.replayModelCalls, where: "replay.evidence" },
    ...(run.earlier ? [{ result: run.earlier.result, calls: run.earlier.registryCalls, inputs: run.earlier.modelCalls, where: "earlier.evidence" }] : [])];
  // Every turn of a case runs with the one context the runner built: its screen entity picks the describe branch.
  for (const turn of turns) {
    failures.push(...callIdFailures(turn.result, turn.inputs, turn.where), ...provenanceFailures(turn.result, turn.calls, turn.where),
      ...shownFailures(turn.result, turn.inputs, turn.calls, run.context.screen.entity, turn.where));
  }
  return failures;
}

function answerFailures(testCase: LaneTurnCase, run: TurnEvalRun): string[] {
  const { expect } = testCase;
  if (run.result.kind !== "answer") return [];
  const result = run.result;
  const failures: string[] = [];
  const refusals = result.refusals.map(({ tool, code }) => ({ tool, code }));
  if (!isDeepStrictEqual(refusals, expect.refusals ?? [])) failures.push(`refusals: expected ${JSON.stringify(expect.refusals ?? [])}, got ${JSON.stringify(refusals)}`);
  if (expect.grounded !== undefined && result.grounded !== expect.grounded) failures.push(`grounded: expected ${expect.grounded}, got ${result.grounded}`);
  for (const wanted of expect.evidence ?? []) {
    const refs = result.evidence.filter((group) => group.tool === wanted.tool).flatMap((group) => group.refs);
    const kinds = new Set(refs.map((ref) => ref.kind));
    const missing = wanted.kinds.filter((kind) => !kinds.has(kind));
    if (refs.length === 0 || missing.length > 0) failures.push(`evidence.${wanted.tool}: missing kinds ${JSON.stringify(missing)}`);
    const ids = new Set(refs.map((ref) => ref.id));
    for (const id of wanted.ids ?? []) if (!ids.has(id)) failures.push(`evidence.${wanted.tool}: missing id ${id}`);
  }
  if (expect.approvals) {
    const cited = sorted(result.evidence.flatMap((group) => group.refs).filter((ref) => ref.kind === "catalog_approval").map((ref) => ref.id));
    const want = sorted(expect.approvals);
    if (!isDeepStrictEqual(cited, want)) failures.push(`approvals: expected ${JSON.stringify(want)}, got ${JSON.stringify(cited)}`);
  }
  return failures;
}

/**
 * A case with an earlier turn: that turn answered, and the scored turn's model
 * got exactly its words and its answer's text, then this turn's message, and
 * nothing else from it: every model input starts with those messages, with no
 * call id and no tool output.
 */
function earlierFailures(testCase: LaneTurnCase, run: TurnEvalRun): string[] {
  if (!testCase.earlier) return [];
  const earlier = run.earlier;
  if (earlier?.result.kind !== "answer") return [`earlier: expected an answer, got ${earlier ? KIND[earlier.result.kind] : "no turn"}`];
  const opening = [...earlier.history, { role: "user", text: testCase.says }];
  const first = run.modelCalls[0]?.messages ?? [];
  const failures = isDeepStrictEqual(first.map(({ role, text }) => ({ role, text })), opening) ? []
    : [`earlier: the scored turn's model did not get exactly the earlier turn's words and answer, then this turn's message`];
  run.modelCalls.forEach((call, index) => {
    if (!isDeepStrictEqual(call.messages.slice(0, opening.length), opening)) failures.push(`earlier: modelCalls[${index}] does not open with the history alone, without tool output`);
  });
  return failures;
}

/** A count proposal: its kind, its stored items (ids and counted quantities) and its pending status. */
function countFailures(testCase: LaneTurnCase, run: TurnEvalRun): string[] {
  const wanted = testCase.expect.count;
  if (run.result.kind !== "proposal" || !wanted) return [];
  const { proposal } = run.result;
  if (proposal.kind !== "count.commit") return [`count: expected a count proposal, got ${proposal.kind}`];
  const failures: string[] = [];
  const stored = proposal.items.map((item) => (item.kind === "bottle"
    ? { kind: item.kind, bottleId: item.bottleId, countedRemainingMl: item.countedRemainingMl }
    : { kind: item.kind, lotId: item.lotId, custodyLocationId: item.custodyLocationId, countedPackages: item.countedPackages }));
  if (!isDeepStrictEqual(stored, wanted.items)) failures.push(`count.items: expected ${JSON.stringify(wanted.items)}, got ${JSON.stringify(stored)}`);
  if (proposal.status !== "pending") failures.push(`count.status: expected pending, got ${proposal.status}`);
  return failures;
}

function proposalFailures(testCase: LaneTurnCase, run: TurnEvalRun): string[] {
  const wanted = testCase.expect.proposal;
  if (run.result.kind !== "proposal" || !wanted) return [];
  if (run.result.proposal.kind === "count.commit") return [`proposal: expected a receive, got ${run.result.proposal.kind}`];
  const failures: string[] = [];
  const { summary, status } = run.result.proposal;
  failures.push(...subsetFailures(wanted, summary, "proposal"));
  if (status !== "pending") failures.push(`proposal.status: expected pending, got ${status}`);
  if (testCase.expect.confirm && run.stockAfterConfirm !== Number(wanted.packageCount)) {
    failures.push(`stock after confirm: expected ${wanted.packageCount}, got ${String(run.stockAfterConfirm)}`);
  }
  if (testCase.replay) {
    const again = run.replayed;
    if (again?.kind !== "proposal" || again.proposal.id !== run.result.proposal.id) failures.push(`replay: expected the same proposal, got ${JSON.stringify(again && KIND[again.kind])}`);
  }
  return failures;
}

/** Every way the run misses the case; empty means it passed. */
export function scoreTurnCase(testCase: LaneTurnCase, run: TurnEvalRun): string[] {
  const { expect } = testCase;
  const failures: string[] = [];
  const kind = KIND[run.result.kind];
  if (kind !== expect.result) failures.push(`result: expected ${expect.result}, got ${kind}`);
  const code = codeOf(run.result);
  if ((expect.code ?? null) !== code) failures.push(`code: expected ${String(expect.code ?? null)}, got ${String(code)}`);
  if (!isDeepStrictEqual(run.toolCalls, expect.toolCalls)) failures.push(`toolCalls: expected ${JSON.stringify(expect.toolCalls)}, got ${JSON.stringify(run.toolCalls)}`);
  if (expect.toolInputs && !isDeepStrictEqual(run.toolInputs, expect.toolInputs)) {
    failures.push(`toolInputs: expected ${JSON.stringify(expect.toolInputs)}, got ${JSON.stringify(run.toolInputs)}`);
  }
  if (expect.providerCalls !== undefined && run.providerCalls !== expect.providerCalls) {
    failures.push(`providerCalls: expected ${expect.providerCalls}, got ${String(run.providerCalls)}`);
  }
  if (expect.offered) {
    const offered = (run.modelCalls[0]?.tools ?? []).map((tool) => tool.name);
    if (!isDeepStrictEqual(offered, expect.offered)) failures.push(`offered: expected ${JSON.stringify(expect.offered)}, got ${JSON.stringify(offered)}`);
  }
  if (expect.proposal && run.result.kind !== "proposal") failures.push("proposal: expected one, got none");
  if (expect.count && run.result.kind !== "proposal") failures.push("count: expected one, got none");
  // A replayed turn is scored like the first: its result kind must match, so a replay that ends otherwise cannot skip its evidence checks.
  if (testCase.replay && run.replayed?.kind !== run.result.kind) {
    failures.push(`replay: expected the same result kind ${kind}, got ${run.replayed ? KIND[run.replayed.kind] : "no turn"}`);
  }
  failures.push(...answerFailures(testCase, run), ...readsFailures(expect, run.result), ...statesFailures(expect, run.result),
    ...proposalFailures(testCase, run), ...countFailures(testCase, run));
  const kept = run.result.kind === "answer" ? run.result.evidence.flatMap((group) => group.refs.map((ref) => ref.kind)) : [];
  for (const kind of expect.noEvidenceKinds ?? []) if (kept.includes(kind)) failures.push(`evidence: kind ${kind} must not be cited`);
  const replies = toolReplies(run);
  for (const [callId, wanted] of Object.entries(expect.toolReplies ?? {})) failures.push(...subsetFailures(wanted, replies.get(callId), `toolReplies.${callId}`));
  for (const [callId, pairs] of Object.entries(expect.replyPairs ?? {})) {
    const got = sortedPairs(listedPairs(replies.get(callId)));
    const want = sortedPairs(pairs);
    if (!isDeepStrictEqual(got, want)) failures.push(`replyPairs.${callId}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
  }
  for (const text of expect.repliesInclude ?? []) {
    if (![...replies.values()].some((reply) => JSON.stringify(reply).includes(JSON.stringify(text).slice(1, -1)))) failures.push(`toolReplies: no reply carries ${JSON.stringify(text)}`);
  }
  if (expect.replyKeysExclude && anyReplyKey(run, expect.replyKeysExclude)) {
    failures.push(`toolReplies: a key matches ${String(expect.replyKeysExclude)}`);
  }
  for (const port of expect.portsNotCalled ?? []) if (run.portCalls.includes(port)) failures.push(`ports: ${port} was read`);
  failures.push(...earlierFailures(testCase, run), ...invariantFailures(run));
  return failures;
}

export function caseReport(testCase: LaneTurnCase, run: TurnEvalRun, failures: string[]): TurnEvalCaseReport {
  const result = run.result;
  return {
    id: testCase.id,
    says: testCase.says,
    pass: failures.length === 0,
    resultKind: KIND[result.kind],
    resultCode: codeOf(result),
    toolCalls: run.toolCalls,
    toolInputs: run.toolInputs,
    providerCalls: run.providerCalls,
    toolRuns: run.toolRuns,
    refusals: result.kind === "answer" ? result.refusals.map(({ tool, code }) => ({ tool, code })) : [],
    evidence: result.kind === "answer" ? result.evidence.map((group) => ({ tool: group.tool, kinds: [...new Set(group.refs.map((ref) => ref.kind))] })) : [],
    readState: readsSeen(result).readState,
    notice: readsSeen(result).notice,
    reason: failures.length === 0 ? "passed" : failures.join("; "),
  };
}

/** The default bar: every case must pass. */
export const DEFAULT_BAR = 1;

/** Totals, pass rate and whether the run meets the bar (0 to 1). An empty run never meets it. */
export function summarize(cases: TurnEvalCaseReport[], bar: number = DEFAULT_BAR, adapter: AdapterVersion = adapterVersion(SCRIPTED_LANE),
  notApplicable: AssistantEvalReport["notApplicable"] = []): AssistantEvalReport {
  const passed = cases.filter((entry) => entry.pass).length;
  const passRate = cases.length === 0 ? 0 : passed / cases.length;
  return {
    version: 2, suite: "assistant-turns", adapter, bar,
    totals: { cases: cases.length, passed, failed: cases.length - passed, passRate },
    meetsBar: cases.length > 0 && passRate >= bar,
    pending: [...PENDING],
    notApplicable,
    cases,
  };
}

/** Runs every case the lane can run, one at a time, and builds the report. A case that throws is a failed case, never a crash. */
export async function runAssistantEvals(cases: readonly LaneTurnCase[], bar: number = DEFAULT_BAR, lane: Lane = SCRIPTED_LANE): Promise<AssistantEvalReport> {
  const reports: TurnEvalCaseReport[] = [];
  const { run: runnable, notApplicable } = applicable(cases);
  for (const testCase of runnable) {
    try {
      const run = await runTurnCase(testCase, lane);
      reports.push(caseReport(testCase, run, scoreTurnCase(testCase, run)));
    } catch (error) {
      reports.push({ id: testCase.id, says: testCase.says, pass: false, resultKind: "failure", resultCode: "eval_crashed", toolCalls: [], toolInputs: [],
        providerCalls: null, toolRuns: [], refusals: [], evidence: [], readState: null, notice: null, reason: `the case threw: ${error instanceof Error ? error.message : String(error)}` });
    }
  }
  return summarize(reports, bar, adapterVersion(lane), notApplicable);
}
