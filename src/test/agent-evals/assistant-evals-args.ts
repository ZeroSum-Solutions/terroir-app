import type { LaneName } from "./turn-case";
import { DEFAULT_BAR } from "./turn-runner";

/**
 * The flags of `pnpm eval:assistant` (see assistant-evals.ts). Kept apart from
 * the command so a test can import it without running the suite.
 */
export const DEFAULT_OUT = "test-results/assistant-evals.json";

const LANE_NAMES: readonly LaneName[] = ["scripted", "guided", "live"];
const FLAGS = ["--out", "--bar", "--model", "--compare"] as const;
type Flag = (typeof FLAGS)[number];
export type EvalArgs = { out: string; bar: number; lane: LaneName; compare: string | null };

function parseBar(value: string): number {
  // Number(" ") is 0, so a blank value would meet any run: only a plain decimal number is a bar.
  const percent = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw new Error(`--bar must be a percentage from 0 to 100, got ${value}`);
  return percent / 100;
}

function parseLane(value: string): LaneName {
  const lane = LANE_NAMES.find((name) => name === value);
  if (!lane) throw new Error(`--model must be one of ${LANE_NAMES.join(", ")}, got ${value}`);
  return lane;
}

export function parseArgs(argv: readonly string[]): EvalArgs {
  const values = new Map<Flag, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const flag = FLAGS.find((name) => name === argv[index]);
    if (!flag) throw new Error(`unknown argument ${argv[index]}; use --model <${LANE_NAMES.join("|")}>, --out <path>, --bar <percent> and --compare <path>`);
    // A repeated flag would let the last value win silently, so `--bar 100 --bar 0` would meet any run.
    if (values.has(flag)) throw new Error(`${flag} given more than once`);
    const value = argv[index + 1];
    // The bar says what it takes instead: `parseBar` refuses a blank, a flag or nothing.
    if (flag !== "--bar" && (value === undefined || value.trim() === "" || value.startsWith("--"))) throw new Error(`${flag} needs a value`);
    values.set(flag, value ?? "nothing");
  }
  const bar = values.get("--bar");
  return {
    out: values.get("--out") ?? DEFAULT_OUT, bar: bar === undefined ? DEFAULT_BAR : parseBar(bar),
    lane: parseLane(values.get("--model") ?? "scripted"), compare: values.get("--compare") ?? null,
  };
}
