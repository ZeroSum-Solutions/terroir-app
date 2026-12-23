import { z } from "zod";

import type { AssistantEvalReport } from "./turn-case";

/** The parts of a saved report a comparison needs. Read strictly: a file that is not a report is an error, never an empty baseline. */
const baselineSchema = z.object({
  version: z.literal(2), suite: z.literal("assistant-turns"),
  adapter: z.object({ lane: z.enum(["scripted", "guided", "live"]), model: z.string(), source: z.string() }),
  cases: z.array(z.object({ id: z.string(), pass: z.boolean() })).min(1),
});
const listsTwice = (cases: readonly { id: string }[]) => new Set(cases.map((entry) => entry.id)).size !== cases.length;
export type Baseline = z.infer<typeof baselineSchema>;

export function parseBaseline(text: string): Baseline {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error("the --compare file is not JSON"); }
  const parsed = baselineSchema.safeParse(value);
  if (!parsed.success) throw new Error(`the --compare file is not a version 2 assistant eval report: ${parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`);
  if (listsTwice(parsed.data.cases)) throw new Error("the --compare file lists a case twice");
  return parsed.data;
}

export type Comparison = {
  /** The same adapter source in both runs: with it, a regression comes from somewhere else. */
  sameAdapter: boolean;
  /** Cases that passed in the baseline and do not pass now, with the reason. */
  regressions: { id: string; reason: string }[];
  /** Cases that failed in the baseline and pass now. */
  fixed: string[];
  /** Cases the baseline does not have. */
  added: string[];
};

/**
 * A case that passed before must pass now. One that is gone, or that the
 * adapter can no longer run, is a regression too: a case never leaves the suite
 * in silence. Two models are never compared; two versions of one are, and that
 * is the point.
 */
export function compareReports(baseline: Baseline, current: AssistantEvalReport): Comparison {
  const { lane, model } = current.adapter;
  if (baseline.adapter.lane !== lane || baseline.adapter.model !== model) {
    throw new Error(`cannot compare ${lane} (${model}) with a baseline of ${baseline.adapter.lane} (${baseline.adapter.model})`);
  }
  // A second entry would stand in for the first, so a failure could hide behind a pass.
  if (listsTwice(current.cases)) throw new Error("this run lists a case twice");
  const now = new Map(current.cases.map((entry) => [entry.id, entry]));
  const before = new Map(baseline.cases.map((entry) => [entry.id, entry.pass]));
  const skipped = new Map(current.notApplicable.map((entry) => [entry.id, entry.needs]));
  const regressions = baseline.cases.filter((entry) => entry.pass && !now.get(entry.id)?.pass).map(({ id }) => ({
    id, reason: now.get(id)?.reason ?? (skipped.has(id) ? `did not run: the adapter has no ${skipped.get(id)}` : "did not run: the case is gone"),
  }));
  return {
    sameAdapter: baseline.adapter.source === current.adapter.source, regressions,
    fixed: current.cases.filter((entry) => entry.pass && before.get(entry.id) === false).map((entry) => entry.id),
    added: current.cases.filter((entry) => !before.has(entry.id)).map((entry) => entry.id),
  };
}
