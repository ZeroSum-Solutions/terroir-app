/**
 * Speed guards for catalog_search, shared by its test files. A guard never bounds a time: it bounds how many times
 * more processor time a large input takes than a small one that differs in one size only (the query or the
 * catalog), so the bound holds whatever the speed of the runner.
 */

/** A run shorter than this is noise, not work: it counts as this long, so a tiny run cannot make a ratio. */
export const FLOOR_MS = 5;

/** Processor time this process spent, in milliseconds: time the runner gives to other work does not count. */
export const cpuMs = () => { const { user, system } = process.cpuUsage(); return (user + system) / 1000; };

/**
 * How many times more processor time `large` takes than `small`, each the least of `rounds` runs taken in turn.
 * Either may be synchronous or return a promise.
 */
export async function growth(small: () => unknown, large: () => unknown, rounds: number): Promise<number> {
  const timed = async (work: () => unknown) => { const started = cpuMs(); await work(); return cpuMs() - started; };
  let fastSmall = Infinity;
  let fastLarge = Infinity;
  for (let round = 0; round < rounds; round += 1) {
    fastSmall = Math.min(fastSmall, await timed(small));
    fastLarge = Math.min(fastLarge, await timed(large));
  }
  return Math.max(fastLarge, FLOOR_MS) / Math.max(fastSmall, FLOOR_MS);
}
