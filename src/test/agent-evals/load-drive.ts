import { monitorEventLoopDelay } from "node:perf_hooks";

import { foreignPaths, type Fingerprint } from "./load-isolation";
import { OPERATIONS, summarise, type LoadReport, type Operation, type Sample } from "./load-stats";

/** One business's four reads. Each call is one screen load or one assistant turn, `n` numbers the calls. */
export type Reads = Record<Operation, (n: number) => Promise<unknown>>;
export type Driven = {
  reads: Reads; other: Fingerprint;
  /** How many questions the assistant is asked in turn. */
  questions: number;
  /** What an answer lacks of the seeded records, or null. For the assistant, `n` is the question. */
  short: (operation: Operation, n: number, answer: unknown) => string | null;
};
export type DriveInput = { small: Driven; large: Driven; workers: number; rounds: number; clock?: () => number; random?: () => number };
export type DriveResult = Pick<LoadReport, "small" | "large" | "eventLoopDelayMs"> & { answersChecked: number; largeUnderLoad: { taken: number; checked: number }; found: string[]; unchecked: string[] };

/** The large answers of one read or question kept between its first and its last. An answer can be megabytes. */
export const SAMPLED_BETWEEN = 3;

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200);
const milliseconds = (nanoseconds: number) => Math.round(nanoseconds / 1e5) / 10;
type Asked = { operation: Operation; n: number };
/** Each read once, and the assistant once per question. */
const everyRead = ({ questions }: Driven): Asked[] =>
  OPERATIONS.flatMap((operation) => Array.from({ length: operation === "assistant" ? questions : 1 }, (_, n) => ({ operation, n })));
const nameOf = ({ operation, n }: Asked) => (operation === "assistant" ? `assistant question ${n + 1}` : operation);

type Held = { answer: unknown };
/** `passed` counts the answers that were neither the first nor, by now, the last. */
type Kept = { asked: Asked; first: Held; between: Held[]; last: Held | null; passed: number };
/** Keeps the first and the last answer, and an even random pick of those between. */
function keep(kept: Map<string, Kept>, asked: Asked, answer: unknown, random: () => number): void {
  const entry = kept.get(nameOf(asked));
  if (!entry) { kept.set(nameOf(asked), { asked, first: { answer }, between: [], last: null, passed: 0 }); return; }
  if (entry.last) {
    entry.passed += 1;
    const at = entry.passed <= SAMPLED_BETWEEN ? entry.passed - 1 : Math.floor(random() * entry.passed);
    if (at < SAMPLED_BETWEEN) entry.between[at] = entry.last;
  }
  entry.last = { answer };
}

/**
 * Times the small business alone, then again while `workers` people of the large
 * one repeat all four reads without a pause. An answer that lacks seeded records
 * is an error, never a fast time. Every answer of the small business is checked
 * for a row of the large one, after its time was taken. The large answers are
 * big, and checking each one would itself slow the small reads: of each read and
 * question the first answer taken under load, the last and a few picked evenly
 * from those between are kept and checked after the timing, and each is then
 * read and checked once more. One of those last reads that fails is named in
 * `unchecked`. `largeUnderLoad` says how many answers there were and how many
 * were checked, so what was not looked at is never silent.
 */
export async function drive({ small, large, workers, rounds, clock = () => performance.now(), random = Math.random }: DriveInput): Promise<DriveResult> {
  const found: string[] = [], unchecked: string[] = [];
  let answersChecked = 0;
  const check = (who: string, asked: Asked, answer: unknown, other: Fingerprint) => {
    answersChecked += 1;
    for (const path of foreignPaths(answer, other)) found.push(`${who} ${nameOf(asked)}, ${path}`);
  };
  const take = async (driven: Driven, { operation, n }: Asked): Promise<{ sample: Sample; answer: unknown }> => {
    const started = clock();
    let answer: unknown;
    try {
      answer = await driven.reads[operation](n);
    } catch (error) {
      return { sample: { operation, ms: clock() - started, error: reason(error) }, answer: null };
    }
    const ms = clock() - started;
    // The time is taken by now, so looking into the answer is not part of it.
    const short = driven.short(operation, n, answer);
    return { sample: { operation, ms, error: short === null ? null : `incomplete answer: ${short}` }, answer };
  };
  const roundOf = ({ questions }: Driven, operation: Operation, round: number): Asked => ({ operation, n: operation === "assistant" ? round % questions : 0 });
  const checkedSmall = new Set<string>();
  const smallRounds = async () => {
    const samples: Sample[] = [];
    for (let round = 0; round < rounds; round += 1) {
      for (const operation of OPERATIONS) {
        const asked = roundOf(small, operation, round);
        const { sample, answer } = await take(small, asked);
        samples.push(sample);
        // An answer that is only too short can still carry a row of the other business.
        if (answer !== null) check("small business", asked, answer, small.other);
        if (sample.error === null) checkedSmall.add(nameOf(asked));
      }
    }
    return summarise(samples);
  };

  const alone = await smallRounds();
  const largeSamples: Sample[] = [], kept = new Map<string, Kept>(), largeUnderLoad = { taken: 0, checked: 0 };
  let driving = true;
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  // Each worker starts at another read, and goes on until every read was made at least once after the small rounds end.
  const people = Array.from({ length: workers }, async (_, worker) => {
    for (let n = 0; driving || n < OPERATIONS.length; n += 1) {
      const asked = roundOf(large, OPERATIONS[(worker + n) % OPERATIONS.length], worker + Math.floor(n / OPERATIONS.length));
      const { sample, answer } = await take(large, asked);
      largeSamples.push(sample);
      if (answer !== null) { largeUnderLoad.taken += 1; keep(kept, asked, answer, random); }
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
  for (const { asked, first, between, last } of kept.values()) {
    for (const { answer } of [first, ...between, ...(last ? [last] : [])]) { largeUnderLoad.checked += 1; check("large business", asked, answer, large.other); }
  }
  kept.clear();
  for (const asked of everyRead(large)) {
    const { sample, answer } = await take(large, asked);
    if (answer !== null) check("large business", asked, answer, large.other);
    if (sample.error !== null) unchecked.push(`large business ${nameOf(asked)} (${sample.error})`);
  }
  for (const asked of everyRead(small)) if (!checkedSmall.has(nameOf(asked))) unchecked.push(`small business ${nameOf(asked)}`);
  return {
    small: { alone, underLoad }, large: summarise(largeSamples), answersChecked, largeUnderLoad, found, unchecked,
    eventLoopDelayMs: { p50: milliseconds(delay.percentile(50)), p95: milliseconds(delay.percentile(95)) },
  };
}
