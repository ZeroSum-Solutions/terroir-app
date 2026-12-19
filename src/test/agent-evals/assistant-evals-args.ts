import { DEFAULT_BAR } from "./turn-runner";

/**
 * The flags of `pnpm eval:assistant` (see assistant-evals.ts). Kept apart from
 * the command so a test can import it without running the suite.
 */
export const DEFAULT_OUT = "test-results/assistant-evals.json";

export function parseArgs(argv: readonly string[]): { out: string; bar: number } {
  let out = DEFAULT_OUT;
  let bar = DEFAULT_BAR;
  const seen = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === "--out" || flag === "--bar") {
      // A repeated flag would let the last value win silently, so `--bar 100 --bar 0` would meet any run.
      if (seen.has(flag)) throw new Error(`${flag} given more than once`);
      seen.add(flag);
    }
    if (flag === "--out" && value) { out = value; index += 1; continue; }
    if (flag === "--bar") {
      if (value === undefined) throw new Error("--bar must be a percentage from 0 to 100, got nothing");
      // Number(" ") is 0, so a blank value would meet any run: only a plain decimal number is a bar.
      const percent = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : Number.NaN;
      if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw new Error(`--bar must be a percentage from 0 to 100, got ${value}`);
      bar = percent / 100;
      index += 1;
      continue;
    }
    throw new Error(`unknown argument ${flag}; use --out <path> and --bar <percent>`);
  }
  return { out, bar };
}
