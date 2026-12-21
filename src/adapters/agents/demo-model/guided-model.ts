import type { AgentContext } from "@/domains/agents/context";
import type { ModelInput, ModelMessage, ModelPort, ModelStep } from "@/domains/agents/model";
import { COUNT_PROPOSAL_KIND } from "@/domains/agents/proposal";
import { COUNT_TOOL_CAPABILITIES } from "@/domains/agents/tools/count-proposal";
import { formatStockAnswer } from "./format-stock";
import { parseGuidedIntent, type CountIntentDraft } from "./parse-intent";
import { handleReceivingStep, parseReceivingIntent } from "./receiving";
import {
  extractCountCandidates,
  filterStockGroups,
  groupMatchesEntity,
  readCurrentTurnStock,
  type CountCandidate,
  type StockTurnResult,
} from "./stock-reader";
import { handleVarianceStep, isVarianceQuestion } from "./variance";

export const GUIDED_DEMO_MODEL_ID = "guided-demo" as const;

export const GUIDED_DEMO_HELP_TEXT = "Guided demo assistant (keyless): Ask what's in stock, ask why you're short on closing shift, say 'I counted 4 bottles of <wine>' for a count proposal, or say 'Receive 6 bottles of <wine>' for a receiving proposal.";

const STOCK_TOOL_NAME = "stock_on_hand";
const STOCK_CALL_ID = "guided-stock-1";
const MAX_SEALED_COUNT = 1000;
const MAX_ML_COUNT = 999_999_999;

const CAPABILITY_LABELS: Readonly<Record<string, string>> = {
  can_count: "Counting",
  can_view_catalog: "Viewing the catalog",
};

function latestUserMessage(messages: readonly ModelMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "user") return messages[i].text;
  }
  return null;
}

function stockToolInput(context: AgentContext, scopedToEntity: boolean): Record<string, string> {
  if (!scopedToEntity || !context.screen.entity) return {};
  if (context.screen.entity.kind === "package") return { packageId: context.screen.entity.id };
  if (context.screen.entity.kind === "wine") return { wineId: context.screen.entity.id };
  return {};
}

function missingCountCapabilities(capabilities: readonly string[]): string[] {
  const held = new Set(capabilities);
  return COUNT_TOOL_CAPABILITIES.filter((capability) => !held.has(capability));
}

function missingPermissionText(missing: readonly string[]): string {
  const labels = missing.map((capability) => CAPABILITY_LABELS[capability] ?? capability);
  const subject = labels.length === 1 ? `${labels[0]} is` : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)!.toLowerCase()} are`;
  return `${subject} not assigned to you here, so I cannot propose a count.`;
}

function narrowByEntity(candidates: readonly CountCandidate[], context: AgentContext): CountCandidate[] {
  const entity = context.screen.entity;
  if (!entity || candidates.length <= 1) return [...candidates];
  if (entity.kind === "bottle") {
    const exactBottle = candidates.filter((item) => item.kind === "bottle" && item.bottleId === entity.id.toLowerCase());
    if (exactBottle.length > 0) return exactBottle;
  }
  const byGroup = candidates.filter((item) => groupMatchesEntity(item.group, entity));
  return byGroup.length > 0 ? byGroup : [...candidates];
}

function describeCandidate(candidate: CountCandidate): string {
  return candidate.kind === "bottle"
    ? `${candidate.group.wine} @ ${candidate.group.place} (open bottle ${candidate.bottleId.slice(0, 8)})`
    : `${candidate.group.wine} @ ${candidate.group.place} (sealed lot ${candidate.lotId.slice(0, 8)})`;
}

function resolveCountStep(context: AgentContext, intent: CountIntentDraft, stock: Exclude<StockTurnResult, { status: "none" }>): ModelStep {
  const missing = missingCountCapabilities(context.actor.capabilities);
  if (missing.length > 0) {
    return { kind: "say", text: missingPermissionText(missing) };
  }
  if (stock.status === "refused") {
    return { kind: "say", text: `Stock lookup was refused (${stock.code}), so I could not verify a countable item or prepare a count proposal.` };
  }
  if (stock.status === "error") {
    return { kind: "say", text: `Stock lookup failed (${stock.error}), so I could not prepare a count proposal.` };
  }

  const maxAllowed = intent.unit === "sealed" ? MAX_SEALED_COUNT : MAX_ML_COUNT;
  if (!Number.isInteger(intent.quantity) || intent.quantity < 0 || intent.quantity > maxAllowed) {
    const unitLabel = intent.unit === "sealed" ? `sealed packages (0–${MAX_SEALED_COUNT})` : `millilitres (0–${MAX_ML_COUNT})`;
    return { kind: "say", text: `Please give a whole number for ${unitLabel}. I did not prepare a count proposal.` };
  }

  const groups = filterStockGroups(stock.output.groups, intent.wineTokens, intent.placeTokens, {
    entity: context.screen.entity,
    isThisRef: intent.isThisRef,
  });
  const candidates = narrowByEntity(extractCountCandidates(groups, intent.unit), context);

  if (candidates.length === 0) {
    const kindLabel = intent.unit === "sealed" ? "sealed lot" : "open bottle";
    return {
      kind: "say",
      text: `No matching ${kindLabel} was found in active places (as of ${stock.output.asOf}), so I did not prepare a count proposal. Ask what's in stock to see available wines and places.`,
    };
  }

  if (candidates.length > 1) {
    const options = candidates.slice(0, 6).map((item) => `- ${describeCandidate(item)}`).join("\n");
    return {
      kind: "say",
      text: `Multiple items match that count. Please clarify the exact wine, vintage, and place:\n${options}`,
    };
  }

  const target = candidates[0];
  const hasIncompleteCoverage = stock.truncated || stock.output.groups.some((group) => group.coverage !== "complete");
  if (hasIncompleteCoverage) {
    return {
      kind: "say",
      text: `The stock read was truncated or incomplete (coverage: lower_bound), so I cannot confirm that ${describeCandidate(target)} is the only matching item. Please specify or narrow the exact wine, vintage, or bin before I prepare a count proposal.`,
    };
  }

  const item = target.kind === "sealed"
    ? { kind: "sealed" as const, lotId: target.lotId, custodyLocationId: target.custodyLocationId, countedPackages: intent.quantity }
    : { kind: "bottle" as const, bottleId: target.bottleId, countedRemainingMl: intent.quantity };

  return { kind: "propose", intent: { kind: COUNT_PROPOSAL_KIND, items: [item] } };
}

/**
 * Keyless, deterministic guided model for the live demo. Always reads live
 * stock via `stock_on_hand` before answering stock questions or proposing an
 * exact count, and never invents numbers or entity ids.
 */
export function createGuidedDemoModel(): ModelPort {
  return {
    async next(input: ModelInput): Promise<ModelStep> {
      const userText = latestUserMessage(input.messages);
      if (!userText) return { kind: "say", text: GUIDED_DEMO_HELP_TEXT };

      if (isVarianceQuestion(userText)) return handleVarianceStep(input);

      const receivingIntent = parseReceivingIntent(userText);
      if (receivingIntent) return handleReceivingStep(input, receivingIntent);

      const intent = parseGuidedIntent(userText);
      if (intent.kind === "help") return { kind: "say", text: GUIDED_DEMO_HELP_TEXT };

      const stock = readCurrentTurnStock(input.messages);
      const hasStockTool = input.tools.some((tool) => tool.name === STOCK_TOOL_NAME);

      if (intent.kind === "stock") {
        if (stock.status === "none") {
          if (!hasStockTool) {
            return { kind: "say", text: "Viewing the catalog is not assigned to you here, so stock lookup is not available. Nothing was read." };
          }
          const scoped = intent.wineTokens.length === 0 && intent.placeTokens.length === 0 && intent.isThisRef;
          return { kind: "tool", callId: STOCK_CALL_ID, name: STOCK_TOOL_NAME, input: stockToolInput(input.context, scoped) };
        }
        return { kind: "say", text: formatStockAnswer(stock, intent, input.context.screen.entity) };
      }

      if (stock.status === "none") {
        if (!hasStockTool) {
          const missing = missingCountCapabilities(input.context.actor.capabilities);
          return { kind: "say", text: missingPermissionText(missing.length > 0 ? missing : ["can_view_catalog"]) };
        }
        const scoped = intent.wineTokens.length === 0 && intent.placeTokens.length === 0;
        return { kind: "tool", callId: STOCK_CALL_ID, name: STOCK_TOOL_NAME, input: stockToolInput(input.context, scoped) };
      }

      return resolveCountStep(input.context, intent, stock);
    },
  };
}
