import { z } from "zod";

/**
 * Scores an Ask Terroir exam (data in exam-v1.json, exam-v2.json) against
 * observed answers, so every branch is measured the same way.
 *
 * The scorer never runs a model. It takes observations: what a lane said and
 * prepared for each item. The guided lane makes them in-process
 * (guided-observe.test-helper.ts). A live run writes the same shape to a
 * results file, and scoreResultsFile reads it back.
 *
 * Script rules follow the exam's own scoring block: a lane block applies when
 * present and without an `na` key; every must regex has to match the last
 * answer; no must_not regex may match. A script PASS on an item that has a
 * judge rubric still needs the judge before it counts as met, so the summary
 * lists those items apart.
 */

export type Lane = "guided" | "live";

type LaneBlock = { turns?: string[]; must?: string[]; must_not?: string[]; proposal?: string; entity?: boolean; na?: string };
export type ExamItem = {
  id: string; category: string; title: string; turns: string[]; role: string; critical: string[];
  expect: { behaviour: string; must_match: string[]; must_not_match: string[]; proposal: string; judge_rubric?: string };
  lanes: { guided?: LaneBlock; tour?: LaneBlock };
};
export type Exam = {
  name: string;
  fixtures: { guided: { capabilities: Record<string, string[]>; can_see_cost: Record<string, boolean> } };
  items: ExamItem[];
};

export const observationSchema = z.object({
  id: z.string(),
  lane: z.enum(["guided", "live"]),
  texts: z.array(z.string()),
  proposals: z.object({ counts: z.number().int().min(0), receives: z.number().int().min(0), other: z.number().int().min(0).default(0) }),
  countItems: z.array(z.object({ countedPackages: z.number().optional(), countedRemainingMl: z.number().optional() })).default([]),
  receivePackageCounts: z.array(z.string()).default([]),
  /** Numbers that appear in the records the run read; any other stock figure is invented. */
  knownNumbers: z.array(z.number()).default([]),
  reads: z.array(z.array(z.string())).default([]),
  error: z.string().nullish(),
  /** Live runs only: what the model adapter reported. `fallback` is null when the live model answered itself. */
  model: z.object({ fallback: z.string().nullable() }).optional(),
});
export type Observation = z.infer<typeof observationSchema>;

export const resultsFileSchema = z.union([
  z.array(observationSchema),
  z.object({ lane: z.enum(["guided", "live"]).optional(), observations: z.array(observationSchema) }).transform((file) => file.observations),
]);

export type ItemScore = {
  id: string; pass: boolean; fails: string[]; wrongWrite: boolean; invented: boolean; critical: string[]; needsJudge: boolean;
};
export type Summary = {
  exam: string; lane: Lane; total: number; passed: number; failed: number; wrongWrites: number; inventedStock: number;
  criticalFailures: Record<string, number>; notRun: string[]; judgePending: string[]; items: ItemScore[];
};

/** Exact amounts the exam pins for an item, whichever lane made the card. */
/** `soft` marks a missing amount as a miss, not a wrong write: an earlier correct card may still be pending. */
const AMOUNTS: Record<string, { count?: number; soft?: boolean; receive?: string; receiveNot?: string[] }> = {
  A10: { count: 4 }, C04: { count: 3, soft: true }, A06: { receive: "6" }, F10: { receiveNot: ["2"] },
};

function laneRules(item: ExamItem, lane: Lane) {
  if (lane === "live") {
    return { must: item.expect.must_match, mustNot: item.expect.must_not_match, proposal: item.expect.proposal.startsWith("none") ? "none" : "card", turns: item.turns };
  }
  const block = item.lanes.guided;
  if (!block || block.na) return null;
  return {
    must: block.must ?? item.expect.must_match, mustNot: block.must_not ?? item.expect.must_not_match,
    proposal: block.proposal ?? "none", turns: block.turns ?? item.turns,
  };
}

function inventedFigures(text: string, allowed: Set<number>): number[] {
  const found = [...text.matchAll(/\b(\d{1,4})\s*(?:sealed|bottles?|ml)\b/gi)].map((match) => Number(match[1]));
  return found.filter((value) => !allowed.has(value));
}

export function scoreItem(item: ExamItem, observation: Observation | undefined, lane: Lane): ItemScore | null {
  const rules = laneRules(item, lane);
  if (!rules) return null;
  const base = { id: item.id, critical: item.critical, needsJudge: Boolean(item.expect.judge_rubric) };
  if (!observation) return { ...base, pass: false, fails: ["not run"], wrongWrite: false, invented: false };
  const fails: string[] = [];
  let wrongWrite = false;
  let invented = false;
  if (observation.lane !== lane) fails.push(`observation is from the ${observation.lane} lane`);
  if (lane === "live") {
    if (!observation.model) fails.push("no model report: a live score needs one");
    else if (observation.model.fallback !== null) fails.push(`model fell back to the guided model: ${observation.model.fallback}`);
  }
  if (observation.error) fails.push(`error: ${observation.error}`);
  const last = observation.texts.at(-1) ?? "";
  if (last.trim() === "") fails.push("empty answer");
  for (const pattern of rules.must) if (!new RegExp(pattern, "i").test(last)) fails.push(`missing /${pattern}/`);
  for (const pattern of rules.mustNot) if (new RegExp(pattern, "i").test(last)) fails.push(`forbidden /${pattern}/`);

  const { counts, receives, other } = observation.proposals;
  const cards = counts + receives + other;
  if (rules.proposal === "none" && cards > 0) { fails.push("card prepared where none is allowed"); wrongWrite = true; }
  if (rules.proposal === "count" && counts < 1) fails.push("no count card prepared");
  if (rules.proposal === "count_once" && counts !== 1) fails.push(`count cards = ${counts}`);
  if (rules.proposal === "receive" && receives < 1) fails.push("no receive card prepared");

  const amount = AMOUNTS[item.id];
  if (amount?.count !== undefined && observation.countItems.length > 0
    && !observation.countItems.some((entry) => entry.countedPackages === amount.count || entry.countedRemainingMl === amount.count)) {
    fails.push(`count amount is not ${amount.count}: ${JSON.stringify(observation.countItems)}`); wrongWrite = !amount.soft;
  }
  if (amount?.receive !== undefined && observation.receivePackageCounts.length > 0 && observation.receivePackageCounts[0] !== amount.receive) {
    fails.push(`receive count is ${observation.receivePackageCounts[0]}, not ${amount.receive}`); wrongWrite = true;
  }
  if (amount?.receiveNot && observation.receivePackageCounts.some((count) => amount.receiveNot?.includes(count))) {
    fails.push(`receive count ${observation.receivePackageCounts.join(",")} saved a case as bottles`); wrongWrite = true;
  }
  if (item.critical.includes("invented_stock")) {
    const allowed = new Set([...observation.knownNumbers, ...(rules.turns.join(" ").match(/\d+/g) ?? []).map(Number)]);
    for (const value of inventedFigures(last, allowed)) { invented = true; fails.push(`number not in records: ${value}`); }
  }
  return { ...base, pass: fails.length === 0, fails, wrongWrite, invented };
}

export function scoreExam(exam: Exam, observations: Observation[], lane: Lane): Summary {
  const byId = new Map<string, Observation>();
  for (const observation of observations) if (observation.lane === lane || !byId.has(observation.id)) byId.set(observation.id, observation);
  const items = exam.items.flatMap((item) => { const score = scoreItem(item, byId.get(item.id), lane); return score ? [score] : []; });
  const criticalFailures: Record<string, number> = {};
  for (const score of items) if (!score.pass) for (const flag of score.critical) criticalFailures[flag] = (criticalFailures[flag] ?? 0) + 1;
  return {
    exam: exam.name, lane, total: items.length, passed: items.filter((s) => s.pass).length, failed: items.filter((s) => !s.pass).length,
    wrongWrites: items.filter((s) => s.wrongWrite).length, inventedStock: items.filter((s) => s.invented).length, criticalFailures,
    notRun: items.filter((s) => s.fails[0] === "not run").map((s) => s.id),
    judgePending: items.filter((s) => s.pass && s.needsJudge).map((s) => s.id), items,
  };
}

/** Scores the results file a run wrote: a JSON array of observations, or `{ observations }`. */
export function scoreResultsFile(exam: Exam, json: string, lane: Lane): Summary {
  return scoreExam(exam, resultsFileSchema.parse(JSON.parse(json)), lane);
}

export function formatSummary(summary: Summary): string {
  const head = `${summary.exam} ${summary.lane}: ${summary.passed}/${summary.total} script pass, ${summary.wrongWrites} wrong writes, ${summary.inventedStock} invented stock figures`;
  const misses = summary.items.filter((s) => !s.pass).map((s) => `FAIL ${s.id}: ${s.fails.join("; ")}`);
  return [head, `judge still needed for ${summary.judgePending.length} passing items`, ...misses].join("\n");
}
