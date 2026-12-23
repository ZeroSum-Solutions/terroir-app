import { z } from "zod";

/** Timings of the load run, the limits a recorded run sets, and the verdict. */
export const OPERATIONS = ["stock", "sales", "receipts", "assistant"] as const;
export type Operation = (typeof OPERATIONS)[number];
export type Sample = { operation: Operation; ms: number; error: string | null };
export type Stats = { samples: number; p50: number | null; p95: number | null; errors: number; reasons: string[] };
export type OperationStats = Record<Operation, Stats>;

/** Nearest rank: always a time that was measured. */
export function percentile(values: readonly number[], rank: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((rank / 100) * sorted.length) - 1)];
}

const tenth = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);
/** A failed read counts as an error and never as a fast one: only answers are timed. */
export function summarise(samples: readonly Sample[]): OperationStats {
  return Object.fromEntries(OPERATIONS.map((operation) => {
    const own = samples.filter((sample) => sample.operation === operation);
    const times = own.filter((sample) => sample.error === null).map((sample) => sample.ms);
    const failed = own.filter((sample) => sample.error !== null);
    return [operation, {
      samples: own.length, p50: tenth(percentile(times, 50)), p95: tenth(percentile(times, 95)),
      errors: failed.length, reasons: [...new Set(failed.map((sample) => sample.error!))].slice(0, 5),
    }];
  })) as OperationStats;
}

export type RunShape = { size: string; workers: number; rounds: number };
export type LoadReport = RunShape & {
  version: 1;
  seeded: Record<"large" | "small", unknown>;
  /** Which receipt read this checkout's screen uses. */
  receiptRead: string;
  small: { alone: OperationStats; underLoad: OperationStats };
  large: OperationStats;
  /** How late timers ran while the large business was driven: the reads and the load share one process. */
  eventLoopDelayMs: { p50: number; p95: number };
  /**
   * `unchecked` names each read or assistant question of which no answer was checked, or whose last check failed.
   * `largeUnderLoad` counts the large answers taken under load and those of them that were checked: a sample, not all.
   */
  crossTenant: { answersChecked: number; largeUnderLoad: { taken: number; checked: number }; probes: number; found: string[]; unchecked: string[] };
};

const limit = z.strictObject({ p50: z.number().positive(), p95: z.number().positive() });
const thresholdsSchema = z.strictObject({
  version: z.literal(1), size: z.string(), workers: z.number().int(), rounds: z.number().int(), recordedAt: z.string(),
  /** A later run may take `margin` times the recorded time plus `slackMs`. */
  margin: z.number().min(1), slackMs: z.number().min(0),
  small: z.strictObject({ stock: limit, sales: limit, receipts: limit, assistant: limit }),
});
export type Thresholds = z.infer<typeof thresholdsSchema>;

export function parseThresholds(text: string): Thresholds {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error("the recorded thresholds are not JSON"); }
  const parsed = thresholdsSchema.safeParse(value);
  if (!parsed.success) throw new Error("the recorded thresholds are not a file this script wrote with --record");
  return parsed.data;
}

/** The small business's times under load, as the limits of later runs. Refused for a run that is not clean or not full size. */
export function thresholdsFrom(report: LoadReport, recordedAt: Date): Thresholds {
  const problems = problemsOf(report, null);
  if (report.size !== "full") throw new Error("only a full-size run is recorded as thresholds");
  if (problems.length > 0) throw new Error(`a run with problems is not recorded as thresholds: ${problems[0]}`);
  const small = Object.fromEntries(OPERATIONS.map((operation) => {
    const { p50, p95 } = report.small.underLoad[operation];
    return [operation, { p50, p95 }];
  }));
  return thresholdsSchema.parse({ version: 1, size: report.size, workers: report.workers, rounds: report.rounds, recordedAt: recordedAt.toISOString(), margin: 1.5, slackMs: 50, small });
}

/** Everything wrong with a run, in plain words. Errors, unread operations and any cross-tenant row always count. */
export function problemsOf(report: LoadReport, thresholds: Thresholds | null): string[] {
  const problems = report.crossTenant.found.map((found) => `a row of the other business was returned: ${found}`);
  if (report.crossTenant.answersChecked === 0 || report.crossTenant.probes === 0) problems.push("no answer was checked for rows of the other business");
  problems.push(...report.crossTenant.unchecked.map((unchecked) => `not checked for rows of the other business: ${unchecked}`));
  const parts: [string, OperationStats][] = [["small business alone", report.small.alone], ["small business under load", report.small.underLoad], ["large business", report.large]];
  for (const [who, stats] of parts) {
    for (const operation of OPERATIONS) {
      const { samples, errors, reasons } = stats[operation];
      if (samples === 0) problems.push(`${who}: ${operation} was never read`);
      if (errors > 0) problems.push(`${who}: ${operation} failed ${errors} of ${samples} times (${reasons.join("; ")})`);
    }
  }
  if (!thresholds) return problems;
  if (thresholds.size !== report.size || thresholds.workers !== report.workers || thresholds.rounds !== report.rounds) {
    return [...problems, `the thresholds were recorded with size ${thresholds.size}, ${thresholds.workers} workers and ${thresholds.rounds} rounds, so this run cannot be compared with them`];
  }
  for (const operation of OPERATIONS) {
    for (const rank of ["p50", "p95"] as const) {
      const allowed = tenth(thresholds.small[operation][rank] * thresholds.margin + thresholds.slackMs)!;
      const seen = report.small.underLoad[operation][rank];
      if (seen !== null && seen > allowed) problems.push(`small business under load: ${operation} ${rank} ${seen} ms is over the limit of ${allowed} ms`);
    }
  }
  return problems;
}

/** The report as lines for a person. */
export function reportLines(report: LoadReport): string[] {
  const large = report.crossTenant.largeUnderLoad;
  const row = (who: string, stats: OperationStats) => OPERATIONS.map((operation) => {
    const { samples, p50, p95, errors } = stats[operation];
    return `${who.padEnd(18)} ${operation.padEnd(10)} n=${samples} p50=${p50 ?? "none"} ms p95=${p95 ?? "none"} ms errors=${errors}`;
  });
  return [
    ...row("small alone", report.small.alone), ...row("small under load", report.small.underLoad), ...row("large", report.large),
    `timer delay under load: p50 ${report.eventLoopDelayMs.p50} ms, p95 ${report.eventLoopDelayMs.p95} ms`,
    `cross-tenant rows: ${report.crossTenant.found.length} (${report.crossTenant.answersChecked} answers and ${report.crossTenant.probes} direct reads checked)`,
    `large answers under load: ${large.checked} of ${large.taken} checked for rows of the other business, ${large.taken - large.checked} not checked`,
  ];
}
