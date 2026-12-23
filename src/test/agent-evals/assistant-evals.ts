import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { parseArgs } from "./assistant-evals-args";
import type { LaneName, LaneTurnCase } from "./turn-case";
import { compareReports, parseBaseline } from "./turn-compare";
import { GUIDED_CASES } from "./turn-guided.cases";
import { LANES } from "./turn-lanes";
import { LIVE_CASES } from "./turn-live.cases";
import { runAssistantEvals } from "./turn-runner";
import { TURN_CASES } from "./turn.cases";

/**
 * The assistant eval command. Runs one model's cases through the real turn
 * loop, writes one JSON report and exits 1 when the pass rate is under the bar
 * or, with --compare, when a case that passed in the saved report no longer
 * does. No network, no key and no provider on any model: `live` is the
 * product's live adapter over a fake provider.
 *
 *   bash scripts/local/candidate-env.sh pnpm eval:assistant \
 *     [--model scripted|guided|live] [--out test-results/assistant-evals.json] \
 *     [--bar 100] [--compare test-results/before.json]
 *
 * (`pnpm eval:assistant` is `tsx src/test/agent-evals/assistant-evals.ts`.)
 *
 * `--bar` is a percentage from 0 to 100 (default 100). The format is in
 * docs/evals/assistant-evals.md.
 */
const CASES: Readonly<Record<LaneName, readonly LaneTurnCase[]>> = { scripted: TURN_CASES, guided: GUIDED_CASES, live: LIVE_CASES };

async function main(): Promise<number> {
  const { out, bar, lane, compare } = parseArgs(process.argv.slice(2));
  // Read before the report is written: --out may name the same file.
  const baseline = compare === null ? null : parseBaseline(await readFile(resolve(compare), "utf8"));
  const report = await runAssistantEvals(CASES[lane], bar, LANES[lane]);
  const comparison = baseline && compareReports(baseline, report);
  const path = resolve(out);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`);
  const { cases, passed, passRate } = report.totals;
  for (const entry of report.cases.filter((item) => !item.pass)) console.error(`FAIL ${entry.id}: ${entry.reason}`);
  for (const entry of report.notApplicable) console.log(`NOT RUN ${entry.id}: this adapter has no ${entry.needs}`);
  for (const entry of comparison?.regressions ?? []) console.error(`REGRESSION ${entry.id}: ${entry.reason}`);
  if (baseline && comparison) {
    console.log(`compared with ${baseline.adapter.source}${comparison.sameAdapter ? " (same adapter source)" : ""}: ${comparison.regressions.length} regressed, `
      + `${comparison.fixed.length} fixed, ${comparison.added.length} new.`);
  }
  console.log(`assistant evals, ${report.adapter.lane} (${report.adapter.model}, ${report.adapter.source}): ${passed}/${cases} scored cases passed (${(passRate * 100).toFixed(1)}%), `
    + `bar ${(bar * 100).toFixed(1)}%: ${report.meetsBar ? "met" : "NOT met"}; not run: ${report.notApplicable.length}; `
    + `pending: ${report.pending.length === 0 ? "none" : report.pending.join("; ")}. Report: ${out}`);
  return report.meetsBar && (comparison?.regressions.length ?? 0) === 0 ? 0 : 1;
}

main().then((code) => { process.exitCode = code; }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
