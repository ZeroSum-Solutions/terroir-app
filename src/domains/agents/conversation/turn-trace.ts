import {
  FALLBACK_REASONS, MODEL_MODES, type FallbackReason, type ModelTurnReport, type TurnModel, type TurnResult, type TurnTools,
} from "./ports";

/**
 * One line about one turn, for the person who runs the service. It is an
 * allowlist built field by field: counts, times, and names that come from this
 * code or the server's own settings. The message, the answer, tool inputs and
 * results, wines, people, venues and record ids are never read into it.
 */
export type TurnTraceRecord = Readonly<{
  event: "agent_turn";
  /** Random, made for this line. It names nothing else. */
  trace: string;
  mode: ModelTurnReport["mode"] | "unknown";
  model: string | null;
  /** Times a model was asked for its next step. */
  steps: number;
  /** Each tool call that ran, in order, with how long the turn waited for it. */
  tools: readonly Readonly<{ name: string; ms: number }>[];
  outcome: TurnOutcomeCode;
  fallback: FallbackReason | null;
  /** References the tool results carried. */
  evidence: number;
  costCents: number;
}>;

type ResultCode<T> = T extends { kind: infer K extends string; reason: infer R extends string } ? `${K}:${R}` : T extends { kind: infer K extends string } ? K : never;
/**
 * How a turn ended. Beside a result: `earlier_proposal` is one found from a
 * lost first attempt, `no_context` is a turn whose context couldn't be built,
 * and `error` is anything that threw.
 */
export type TurnOutcomeCode = ResultCode<TurnResult> | "earlier_proposal" | "no_context" | "error";

export function outcomeOf(result: TurnResult): TurnOutcomeCode {
  return result.kind === "refused" || result.kind === "failed" ? `${result.kind}:${result.reason}` as TurnOutcomeCode : result.kind;
}

/** A provider's public model name. The setting is typed by hand, so anything else in it could be a key. */
const MODEL_NAME = /^(?:claude|gpt|chatgpt|deepseek|o\d)[a-z0-9.-]{0,40}$/;

function modelFields(model: TurnModel | null): Pick<TurnTraceRecord, "mode" | "model" | "fallback" | "costCents"> {
  try {
    const report = model?.report?.();
    if (report) {
      return {
        mode: MODEL_MODES.find((mode) => mode === report.mode) ?? "unknown",
        model: report.model === null ? null : MODEL_NAME.test(report.model) ? report.model : "other",
        fallback: FALLBACK_REASONS.find((reason) => reason === report.fallback) ?? null,
        costCents: Number.isFinite(report.costCents) ? report.costCents : 0,
      };
    }
  } catch { /* A report that can't be read leaves the fields unknown. */ }
  return { mode: "unknown", model: null, fallback: null, costCents: 0 };
}

export type TurnTrace = {
  /** The same model, counted. */
  model(model: TurnModel): TurnModel;
  /** The same tools, timed. */
  tools(tools: TurnTools): TurnTools;
  record(outcome: TurnOutcomeCode): TurnTraceRecord;
};

/** Watches one turn. `trace` is a random id the caller makes; `now` is a clock in milliseconds. */
export function startTurnTrace(trace: string, now: () => number = Date.now): TurnTrace {
  const calls: { name: string; started: number; ended: number | null }[] = [];
  let watched: TurnModel | null = null;
  let steps = 0;
  let evidence = 0;
  return {
    model(model) {
      watched = model;
      return {
        next: (input, signal) => { steps += 1; return model.next(input, signal); },
        ...(model.repeatsHistory === undefined ? {} : { repeatsHistory: model.repeatsHistory }),
        ...(model.report ? { report: () => model.report!() } : {}),
      };
    },
    tools(tools) {
      const offered = new Set<string>();
      return {
        list(context) {
          const specs = tools.list(context);
          for (const spec of specs) offered.add(spec.name);
          return specs;
        },
        async run(context, name, input) {
          // The turn runs only tools it was offered; a name from anywhere else is not written down.
          const call = { name: offered.has(name) ? name : "other", started: now(), ended: null as number | null };
          calls.push(call);
          try {
            const output = await tools.run(context, name, input);
            if (Array.isArray(output?.evidence)) evidence += output.evidence.length;
            return output;
          } finally {
            call.ended = now();
          }
        },
      };
    },
    record: (outcome) => ({
      event: "agent_turn", trace, ...modelFields(watched), steps,
      // A read the turn stopped waiting for is timed up to now.
      tools: calls.map(({ name, started, ended }) => ({ name, ms: Math.max(0, Math.round((ended ?? now()) - started)) })),
      outcome, evidence,
    }),
  };
}
