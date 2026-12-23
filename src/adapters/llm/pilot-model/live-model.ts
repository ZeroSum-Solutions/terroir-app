import { ModelStepFault, type ModelFaultCode } from "@/domains/agents/conversation/ports";
import type { ModelInput, ModelPort, ModelStep } from "@/domains/agents/model";
import { isOfferedIntent } from "./offered-tools";
import {
  DEFAULT_STEP_COST_CENTS,
  type ProviderPolicyPort,
  type ServerProviderConfig,
  type TenantProviderPolicy,
} from "./policy";
import { buildRedactedOutboundPayload, resolveTurnRefs, UnknownTurnRefError, type RedactedOutboundPayload } from "./redact-payload";
import { executeProviderStep, ProviderTransportError } from "./transports";

const PROPOSAL_ALREADY_CREATED_TEXT =
  "A proposal has already been prepared for this turn. Please review, confirm, or reject it before starting another action.";

const FALLBACK_TRANSPORT_CODES = new Set<ProviderTransportError["code"]>(["timeout", "rate_limited", "unavailable"]);

/** What an unusable reply is called. Its text is dropped here: it may repeat a name, an id or a token the model made up. */
function faultCodeOf(error: unknown): ModelFaultCode {
  if (error instanceof UnknownTurnRefError) return "unknown_ref";
  if (!(error instanceof ProviderTransportError)) return "malformed_step";
  if (error.code === "multi_tool_response") return "multiple_tools";
  return error.code === "unoffered_tool" ? "unoffered_tool" : "malformed_step";
}

/** The step with its tokens turned back into record ids, or a throw when it names a record or a kind it wasn't offered. */
function resolveStep(step: ModelStep, payload: RedactedOutboundPayload, input: ModelInput, policy: TenantProviderPolicy): ModelStep {
  if (step.kind === "tool") return { kind: "tool", callId: step.callId, name: step.name, input: resolveTurnRefs(step.input, payload.refMap) };
  if (step.kind !== "propose") return step;
  const intent = resolveTurnRefs(step.intent, payload.refMap);
  if (!isOfferedIntent(intent, input.context, new Set(policy.allowedDataClasses))) throw new ModelStepFault("malformed_step");
  return { kind: "propose", intent };
}

export type LivePilotModelOptions = Readonly<{
  config: ServerProviderConfig | null;
  policyPort: ProviderPolicyPort;
  fallbackModel: ModelPort;
  fetchImpl?: typeof fetch;
  stepCostCents?: number;
}>;

function policyAllowsConfig(policy: TenantProviderPolicy, config: ServerProviderConfig, stepCostCents: number): boolean {
  if (!policy.allowed) return false;
  if (!policy.consentRevision || policy.consentRevision.trim().length === 0) return false;
  // Without the words of the question there is nothing to ask a provider.
  if (!policy.allowedDataClasses.includes("conversation_text")) return false;
  if (policy.provider !== config.provider) return false;
  if (policy.model !== config.model) return false;
  if (!Number.isFinite(policy.budgetRemainingCents) || policy.budgetRemainingCents < stepCostCents) return false;
  return true;
}

/**
 * Live `ModelPort` with per-step tenant consent/budget preflight, explicit
 * outbound redaction + turn-local ref tokens, strict single-decision transport
 * validation, and clean guided fallback when live execution is unavailable.
 * A reply that arrived but can't be used is a `ModelStepFault`, which the turn
 * tells the model once so it can correct itself.
 * A person's Stop (`signal`) rejects before spend is reserved and before the
 * provider is called, and cancels a call in flight.
 */
export function createLivePilotModel(options: LivePilotModelOptions): ModelPort {
  const stepCostCents = Math.max(1, Math.floor(options.stepCostCents ?? DEFAULT_STEP_COST_CENTS));
  let proposalEmitted = false;

  /** The guided model, unless the person stopped the turn: then nothing more is asked of any model. */
  const runFallback = async (input: ModelInput, signal: AbortSignal | undefined): Promise<ModelStep> => {
    signal?.throwIfAborted();
    const step = await options.fallbackModel.next(input, signal);
    if (step.kind === "propose") proposalEmitted = true;
    return step;
  };

  return {
    async next(input: ModelInput, signal?: AbortSignal): Promise<ModelStep> {
      if (proposalEmitted) {
        return { kind: "say", text: PROPOSAL_ALREADY_CREATED_TEXT };
      }

      if (!options.config) {
        return runFallback(input, signal);
      }

      let policy: TenantProviderPolicy;
      try {
        policy = await options.policyPort.check(input.context);
      } catch {
        return runFallback(input, signal);
      }

      if (!policyAllowsConfig(policy, options.config, stepCostCents)) {
        return runFallback(input, signal);
      }

      signal?.throwIfAborted();
      let spendReserved = false;
      try {
        spendReserved = Boolean(await policy.reserveSpend(stepCostCents));
      } catch {
        spendReserved = false;
      }
      if (!spendReserved) {
        return runFallback(input, signal);
      }

      signal?.throwIfAborted();
      const payload = buildRedactedOutboundPayload(input, policy);

      let step: ModelStep;
      try {
        step = resolveStep(await executeProviderStep({
          config: options.config, payload, deadlineMs: policy.deadlineMs, fetchImpl: options.fetchImpl, signal,
        }), payload, input, policy);
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof ProviderTransportError && FALLBACK_TRANSPORT_CODES.has(error.code)) return runFallback(input, signal);
        throw error instanceof ModelStepFault ? error : new ModelStepFault(faultCodeOf(error));
      }
      if (step.kind === "propose") proposalEmitted = true;
      return step;
    },
  };
}
