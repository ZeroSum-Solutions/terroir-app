import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { TURN_CASES } from "./turn.cases";
import { parseArgs } from "./assistant-evals-args";
import { runAssistantEvals } from "./turn-runner";

/**
 * The assistant eval command. Runs every scripted-model turn case through the
 * real turn loop, writes one JSON report and exits 1 when the pass rate is
 * under the bar. No network, no key, no model.
 *
 *   bash scripts/local/candidate-env.sh pnpm eval:assistant \
 *     [--out test-results/assistant-evals.json] [--bar 100]
 *
 * (`pnpm eval:assistant` is `tsx src/test/agent-evals/assistant-evals.ts`.)
 *
 * `--bar` is a percentage from 0 to 100 (default 100). The format is in
 * docs/evals/assistant-evals.md.
 */
async function main(): Promise<number> {
  const { out, bar } = parseArgs(process.argv.slice(2));
  const report = await runAssistantEvals(TURN_CASES, bar);
  const path = resolve(out);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`);
  const { cases, passed, passRate } = report.totals;
  for (const entry of report.cases.filter((item) => !item.pass)) console.error(`FAIL ${entry.id}: ${entry.reason}`);
  console.log(`assistant evals: ${passed}/${cases} scored cases passed (${(passRate * 100).toFixed(1)}%), bar ${(bar * 100).toFixed(1)}%: `
    + `${report.meetsBar ? "met" : "NOT met"}; pending: ${report.pending.length === 0 ? "none" : report.pending.join("; ")}. Report: ${out}`);
  return report.meetsBar ? 0 : 1;
}

main().then((code) => { process.exitCode = code; }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
