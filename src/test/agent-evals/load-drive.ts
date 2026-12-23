import { monitorEventLoopDelay } from "node:perf_hooks";

import { foreignPaths, type Fingerprint } from "./load-isolation";
import { OPERATIONS, summarise, type LoadReport, type Operation, type Sample } from "./load-stats";

/** One business's four reads. Each call is one screen load or one assistant turn, `n` numbers the calls. */
export type Reads = Record<Operation, (n: number) => Promise<unknown>>;
export type Driven = { reads: Reads; other: Fingerprint };
export type DriveInput = { small: Driven; large: Driven; workers: number; rounds: number; clock?: () => number };
export type DriveResult = Pick<LoadReport, "small" | "large" | "eventLoopDelayMs"> & { answersChecked: number; found: string[] };

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200);
const milliseconds = (nanoseconds: number) => Math.round(nanoseconds / 1e5) / 10;

/**
 * Times the small business alone, then again while `workers` people of the large
 * one repeat all four reads without a pause. Every answer of the small business
 * is checked for a row of the large one, after its time was taken. The large
 * answers are big, and checking each one would itself slow the small reads, so
 * each large read is checked once, after the timing.
 */
export async function drive({ small, large, workers, rounds, clock = () => performance.now() }: DriveInput): Promise<DriveResult> {
  const found: string[] = [];
  let answersChecked = 0;
  const check = (who: string, operation: Operation, answer: unknown, other: Fingerprint) => {
    answersChecked += 1;
    for (const path of foreignPaths(answer, other)) found.push(`${who} ${operation}, ${path}`);
  };
  const take = async (reads: Reads, operation: Operation, n: number): Promise<{ sample: Sample; answer: unknown }> => {
    const started = clock();
    try {
      const answer = await reads[operation](n);
      return { sample: { operation, ms: clock() - started, error: null }, answer };
    } catch (error) {
      return { sample: { operation, ms: clock() - started, error: reason(error) }, answer: null };
    }
  };
  const smallRounds = async () => {
    const samples: Sample[] = [];
    for (let n = 0; n < rounds; n += 1) {
      for (const operation of OPERATIONS) {
        const { sample, answer } = await take(small.reads, operation, n);
        samples.push(sample);
        if (sample.error === null) check("small business", operation, answer, small.other);
      }
    }
    return summarise(samples);
  };

  const alone = await smallRounds();
  const largeSamples: Sample[] = [];
  let driving = true;
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  // Each worker starts at another read, and goes on until every read was made at least once after the small rounds end.
  const people = Array.from({ length: workers }, async (_, worker) => {
    for (let n = 0; driving || n < OPERATIONS.length; n += 1) {
      const { sample } = await take(large.reads, OPERATIONS[(worker + n) % OPERATIONS.length], n);
      largeSamples.push(sample);
      // A read that fails at once must not keep the small business from running.
      await new Promise<void>((resolve) => { setImmediate(resolve); });
    }
  });
  let underLoad: Awaited<ReturnType<typeof smallRounds>>;
  try {
    underLoad = await smallRounds();
  } finally {
    driving = false;
    await Promise.all(people);
    delay.disable();
  }
  for (const operation of OPERATIONS) {
    const { sample, answer } = await take(large.reads, operation, 0);
    if (sample.error === null) check("large business", operation, answer, large.other);
  }
  return {
    small: { alone, underLoad }, large: summarise(largeSamples), answersChecked, found,
    eventLoopDelayMs: { p50: milliseconds(delay.percentile(50)), p95: milliseconds(delay.percentile(95)) },
  };
}
