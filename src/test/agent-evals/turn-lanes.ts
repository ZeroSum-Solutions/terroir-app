import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { createGuidedDemoModel, GUIDED_DEMO_MODEL_ID } from "@/adapters/agents/demo-model";
import { ScriptedModel, type ModelInput, type ModelPort, type ModelStep } from "@/domains/agents/model";

import type { AdapterVersion, Behaviour, LaneName, LaneTurnCase, ProviderScript } from "./turn-case";
import { createLiveOverFakeProvider, LIVE_EVAL_MODEL } from "./turn-live-lane";

/** What a turn's model is built from: the case's words, and its steps or provider script when it has them. */
export type LaneTurn = { says: string; steps?: readonly unknown[]; provider?: ProviderScript };
/** `providerCalls` counts the requests that reached the fake provider; absent on a lane with no provider. */
export type LaneModel = { model: ModelPort; providerCalls?: () => number };

/**
 * Which model answers the cases. Each turn gets a new model, as each request
 * does in the product. `sources` are the adapter's own files: their hash is the
 * version the report records.
 */
export type Lane = { name: LaneName; model: string; sources: readonly string[]; create: (turn: LaneTurn) => LaneModel };

const GUIDED_SOURCES = ["src/adapters/agents/demo-model"];

export const SCRIPTED_LANE: Lane = {
  name: "scripted", model: "scripted", sources: ["src/domains/agents/model/scripted.ts"],
  create: (turn) => ({ model: new ScriptedModel(turn.steps as ModelStep[]) }),
};

/** The assistant people get today: the product's keyless guided model, unchanged. */
export const GUIDED_LANE: Lane = {
  name: "guided", model: GUIDED_DEMO_MODEL_ID, sources: GUIDED_SOURCES,
  create: () => ({ model: createGuidedDemoModel() }),
};

/** The product's live adapter over a fake fetch, with the guided model as its fallback. Nothing leaves the process. */
export const LIVE_LANE: Lane = {
  name: "live", model: LIVE_EVAL_MODEL, sources: ["src/adapters/llm/pilot-model", ...GUIDED_SOURCES],
  create: (turn) => {
    if (!turn.provider) throw new Error("a live-lane case needs a provider script");
    return createLiveOverFakeProvider(turn.provider, createGuidedDemoModel());
  },
};

export const LANES: Readonly<Record<LaneName, Lane>> = { scripted: SCRIPTED_LANE, guided: GUIDED_LANE, live: LIVE_LANE };

/** Records every input a model was given and every step it returned, whatever the model is. */
export function recordingModel(model: ModelPort) {
  const calls: ModelInput[] = [];
  const steps: ModelStep[] = [];
  const recorded: ModelPort = {
    next: async (input) => {
      calls.push(structuredClone(input));
      const step = await model.next(input);
      steps.push(structuredClone(step));
      return step;
    },
  };
  return { model: recorded, calls, steps };
}

/** Every command and every test runs from the repository root. */
const ROOT = process.cwd();

function sourceFiles(path: string): string[] {
  if (statSync(join(ROOT, path)).isFile()) return [path];
  return readdirSync(join(ROOT, path), { withFileTypes: true }).flatMap((entry) => {
    const child = `${path}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(child);
    return /\.ts$/.test(entry.name) && !/\.test(?:-helper)?\.ts$/.test(entry.name) ? [child] : [];
  });
}

/** The lane's model id and a hash of its adapter's source files (tests left out): any change to the adapter changes it. */
export function adapterVersion(lane: Lane): AdapterVersion {
  const hash = createHash("sha256");
  for (const file of lane.sources.flatMap(sourceFiles).sort()) hash.update(`${file}\0${readFileSync(join(ROOT, file), "utf8")}\0`);
  return { lane: lane.name, model: lane.model, source: `sha256:${hash.digest("hex").slice(0, 12)}` };
}

/**
 * Whether the guided adapter's source has a behaviour. Read from the source,
 * never from an answer: an adapter that has the behaviour and gets it wrong
 * must fail its cases, not skip them.
 */
const HAS: Readonly<Record<Behaviour, (file: string, text: string) => boolean>> = {
  "delivery-lookup": (_file, text) => text.includes('"receiving_recent"'),
  "follow-ups": (file) => file.includes("/follow-up/"),
};

export function hasBehaviour(behaviour: Behaviour): boolean {
  return GUIDED_SOURCES.flatMap(sourceFiles).some((file) => HAS[behaviour](file, readFileSync(join(ROOT, file), "utf8")));
}

/** The cases the lane can run, and the ones it cannot yet, by name. */
export function applicable<T extends LaneTurnCase>(cases: readonly T[], has: (behaviour: Behaviour) => boolean = hasBehaviour) {
  const run: T[] = [];
  const notApplicable: { id: string; needs: Behaviour }[] = [];
  for (const testCase of cases) {
    if (testCase.needs && !has(testCase.needs)) notApplicable.push({ id: testCase.id, needs: testCase.needs });
    else run.push(testCase);
  }
  return { run, notApplicable };
}
