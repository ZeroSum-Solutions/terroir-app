import { ModelStepFault, type FallbackReason, type ModelFaultCode, type TurnModel } from "@/domains/agents/conversation/ports";
import type { ModelInput, ModelPort, ModelStep } from "@/domains/agents/model";
import { gateQuestion, QUESTION_REFUSED_TEXT, type GateVerdict, type VenueNames } from "@/domains/agents/question-gate";
import { createGuidedTakeover } from "./guided-takeover";
import { isOfferedIntent } from "./offered-tools";
import {
  DEFAULT_STEP_COST_CENTS,
  type ProviderPolicyPort,
  type ServerProviderConfig,
  type TenantProviderPolicy,
} from "./policy";
import { buildRedactedOutboundPayload, resolveTurnRefs, UnknownTurnRefError, type TurnRefMap } from "./redact-payload";
import { joinRefs } from "./ref-map";
import { executeProviderStep, ProviderTransportError } from "./transports";

const PROPOSAL_ALREADY_CREATED_TEXT =
  "A proposal has already been prepared for this turn. Please review, confirm, or reject it before starting another action.";

const FALLBACK_TRANSPORT_CODES = ["timeout", "rate_limited", "unavailable"] as const;

const outageOf = (error: unknown) => (error instanceof ProviderTransportError ? FALLBACK_TRANSPORT_CODES.find((code) => code === error.code) : undefined);

/**
 * Whether this turn was already told about a fault, by the model or a tool. The
 * turn allows one, so another unusable reply would end it. Read from the turn's
 * own messages, after the question it answers.
 */
function faultSpent(messages: ModelInput["messages"]): boolean {
  const turn = messages.slice(messages.findLastIndex((message) => message.role === "user") + 1);
  return turn.some((message) => {
    if (message.role !== "tool") return false;
    try {
      const body: unknown = JSON.parse(message.text);
      return typeof body === "object" && body !== null && typeof (body as { error?: unknown }).error === "string";
    } catch {
      return false;
    }
  });
}

/** What an unusable reply is called. Its text is dropped here: it may repeat a name, an id or a token the model made up. */
function faultCodeOf(error: unknown): ModelFaultCode {
  if (error instanceof UnknownTurnRefError) return "unknown_ref";
  if (!(error instanceof ProviderTransportError)) return "malformed_step";
  if (error.code === "multi_tool_response") return "multiple_tools";
  return error.code === "unoffered_tool" ? "unoffered_tool" : "malformed_step";
}

/** The step with its tokens turned back into record ids, or a throw when it names a record or a kind it wasn't offered. */
function resolveStep(step: ModelStep, refs: TurnRefMap, input: ModelInput, policy: TenantProviderPolicy): ModelStep {
  if (step.kind === "tool") return { kind: "tool", callId: step.callId, name: step.name, input: resolveTurnRefs(step.input, refs) };
  if (step.kind !== "propose") return step;
  const intent = resolveTurnRefs(step.intent, refs);
  if (!isOfferedIntent(intent, input.context, new Set(policy.allowedDataClasses))) throw new ModelStepFault("malformed_step");
  return { kind: "propose", intent };
}

export type LivePilotModelOptions = Readonly<{
  config: ServerProviderConfig | null;
  policyPort: ProviderPolicyPort;
  fallbackModel: ModelPort;
  fetchImpl?: typeof fetch;
  stepCostCents?: number;
  /** The venue's own wine and place names, so a question can name one. Without it only plain trade words are known. */
  readNames?: (context: ModelInput["context"], said: string) => Promise<VenueNames | null>;
}>;

function policyAllowsConfig(policy: TenantProviderPolicy, config: ServerProviderConfig): boolean {
  if (!policy.allowed) return false;
  if (!policy.consentRevision || policy.consentRevision.trim().length === 0) return false;
  // Without the words of the question there is nothing to ask a provider.
  if (!policy.allowedDataClasses.includes("conversation_text")) return false;
  if (policy.provider !== config.provider) return false;
  if (policy.model !== config.model) return false;
  return true;
}

const hasBudget = (policy: TenantProviderPolicy, stepCostCents: number) =>
  Number.isFinite(policy.budgetRemainingCents) && policy.budgetRemainingCents >= stepCostCents;

/** Where the live model isn't set up or allowed, the guided one is the assistant, so nobody is told that it stood in. */
const NOT_A_STAND_IN: ReadonlySet<FallbackReason> = new Set(["not_configured", "not_permitted"]);

/**
 * Live `ModelPort` with per-step tenant consent/budget preflight, explicit
 * outbound redaction + turn-local ref tokens, strict single-decision transport
 * validation, and clean guided fallback when live execution is unavailable.
 * A reply that arrived but can't be used is a `ModelStepFault`, which the turn
 * tells the model once so it can correct itself. When the turn has no fault left
 * to give, the guided model takes the step instead and finishes the turn: a
 * provider that talked nonsense twice is not asked again. Neither happens once a
 * proposal was made. The guided model never takes over the live model's lookups
 * (see guided-takeover.ts). A question too long to send whole goes to it too,
 * before anything is spent, because a cut question may lose its last instruction.
 * Only stock, place, delivery and count work is taken (question-gate). Any other
 * question is refused before spend is reserved and before any model is asked,
 * and of earlier turns the provider sees only questions that were taken, with their answers.
 * A person's Stop (`signal`) rejects before spend is reserved and before the
 * provider is called, and cancels a call in flight.
 */
export function createLivePilotModel(options: LivePilotModelOptions): TurnModel {
  const stepCostCents = Math.max(1, Math.floor(options.stepCostCents ?? DEFAULT_STEP_COST_CENTS));
  let proposalEmitted = false;
  let fallback: FallbackReason | null = null;
  let simpler = false;
  /** Set when a second unusable reply handed the rest of the turn to the guided model. */
  let gaveUp: ModelFaultCode | null = null;
  let costCents = 0;
  /** What this turn has shown the provider so far. */
  let shown: TurnRefMap | null = null;
  let cutCallIds: readonly string[] = [];
  /** The gate's word on the question being answered, asked once for its turn. */
  let gate: { question: number; verdict: GateVerdict } | null = null;
  let accepted: boolean | undefined;
  const guided = createGuidedTakeover(options.fallbackModel);

  /** The guided model, unless the person stopped the turn: then nothing more is asked of any model. */
  const runFallback = async (reason: FallbackReason, input: ModelInput, signal: AbortSignal | undefined): Promise<ModelStep> => {
    signal?.throwIfAborted();
    fallback ??= reason;
    simpler = !NOT_A_STAND_IN.has(reason);
    cutCallIds = []; // It reads every result in full.
    const step = await guided.next(input, signal);
    if (step.kind === "propose") proposalEmitted = true;
    return step;
  };

  return {
    report: () => ({ mode: "live", model: options.config?.model ?? null, fallback, simpler, costCents, cutCallIds, ...(accepted === undefined ? {} : { accepted }) }),

    async next(input: ModelInput, signal?: AbortSignal): Promise<ModelStep> {
      if (proposalEmitted) {
        return { kind: "say", text: PROPOSAL_ALREADY_CREATED_TEXT };
      }

      if (!options.config) return runFallback("not_configured", input, signal);
      if (gaveUp) return runFallback(gaveUp, input, signal);

      let policy: TenantProviderPolicy;
      try {
        policy = await options.policyPort.check(input.context);
      } catch {
        return runFallback("policy_unavailable", input, signal);
      }

      if (!policyAllowsConfig(policy, options.config)) {
        return runFallback("not_permitted", input, signal);
      }
      const question = input.messages.findLastIndex((message) => message.role === "user");
      if (gate?.question !== question) {
        gate = { question, verdict: await gateQuestion({ messages: input.messages, unansweredBefore: input.unansweredBefore,
          readNames: async (said) => await options.readNames?.(input.context, said) ?? null }) };
      }
      const { allowed, shown: visible } = gate.verdict;
      accepted = allowed;
      if (!allowed) return { kind: "say", text: QUESTION_REFUSED_TEXT };
      if (!hasBudget(policy, stepCostCents)) return runFallback("spend_refused", input, signal);

      signal?.throwIfAborted();
      const payload = buildRedactedOutboundPayload({ ...input, messages: input.messages.filter((_, index) => index > question || visible.has(index)) }, policy);
      if (!payload.questionFits) return runFallback("question_too_long", input, signal);
      let spendReserved = false;
      try {
        spendReserved = Boolean(await policy.reserveSpend(stepCostCents));
      } catch {
        spendReserved = false;
      }
      if (!spendReserved) {
        return runFallback("spend_refused", input, signal);
      }
      costCents += stepCostCents;

      signal?.throwIfAborted();
      shown = joinRefs(shown, payload.refMap);

      let step: ModelStep;
      try {
        step = resolveStep(await executeProviderStep({
          config: options.config, payload, deadlineMs: policy.deadlineMs, fetchImpl: options.fetchImpl, signal,
        }), shown, input, policy);
      } catch (error) {
        signal?.throwIfAborted();
        const outage = outageOf(error);
        if (outage) return runFallback(outage, input, signal);
        const fault = error instanceof ModelStepFault ? error : new ModelStepFault(faultCodeOf(error));
        if (!faultSpent(input.messages)) throw fault;
        gaveUp = fault.code;
        return runFallback(gaveUp, input, signal);
      }
      simpler = false;
      cutCallIds = payload.cutCallIds;
      if (step.kind === "propose") proposalEmitted = true;
      return step;
    },
  };
}
