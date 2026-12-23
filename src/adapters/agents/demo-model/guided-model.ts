import type { AgentContext } from "@/domains/agents/context";
import type { ModelInput, ModelPort, ModelStep } from "@/domains/agents/model";
import { missingCountCapabilities, missingCountText, resolveCountStep, type CountRequest } from "./count/count-step";
import { resolveRequest } from "./follow-up/resolve-request";
import { formatStockAnswer } from "./format-stock";
import { handleHistoryStep } from "./lookups/bottle-history";
import { handleCatalogStep } from "./lookups/catalog";
import { handleDeliveriesStep } from "./lookups/deliveries";
import { handleDescribeStep } from "./lookups/describe";
import type { StockIntent } from "./parse-intent";
import { handleReceivingStep } from "./receiving";
import { readCurrentTurnStock } from "./stock-reader";
import { handleVarianceStep } from "./variance";

export const GUIDED_DEMO_MODEL_ID = "guided-demo" as const;

const QUESTIONS = [
  "- What’s in stock here?",
  "- How many bottles of Nebbiolo are left?",
  "- Which bottles are open?",
  "- What came in this week?",
  "- Can we receive Nebbiolo?",
  "- Why are we short?",
];
const ACTIONS = "You can also say “I counted 4 bottles of Nebbiolo” or “Receive 6 bottles of Nebbiolo”. You check it first, and nothing changes until you confirm.";

const helpWith = (more: readonly string[]) => ["Here’s what you can ask:", ...QUESTIONS, ...more, "", ACTIONS].join("\n");
export const GUIDED_DEMO_HELP_TEXT = helpWith([]);

/** Questions about "this" are listed only when the page sent something they can be asked about. */
function helpText(context: AgentContext): string {
  const kind = context.screen?.entity?.kind;
  if (kind === undefined || kind === "count") return GUIDED_DEMO_HELP_TEXT;
  return helpWith(["- What is this?", ...(kind === "bottle" ? ["- What happened to this bottle?"] : [])]);
}

const STOCK_TOOL_NAME = "stock_on_hand";
const STOCK_CALL_ID = "guided-stock-1";

function stockCall(context: AgentContext, scopedToEntity: boolean): ModelStep {
  const entity = scopedToEntity ? context.screen.entity : undefined;
  const input = entity?.kind === "package" ? { packageId: entity.id } : entity?.kind === "wine" ? { wineId: entity.id } : {};
  return { kind: "tool", callId: STOCK_CALL_ID, name: STOCK_TOOL_NAME, input };
}

const hasStockTool = (input: ModelInput) => input.tools.some((tool) => tool.name === STOCK_TOOL_NAME);

function handleStockStep(input: ModelInput, intent: StockIntent): ModelStep {
  const stock = readCurrentTurnStock(input.messages);
  if (stock.status !== "none") return { kind: "say", text: formatStockAnswer(stock, intent, input.context.screen.entity) };
  if (!hasStockTool(input)) {
    return { kind: "say", text: "Looking up wines is not assigned to you here, so stock can’t be shown. Ask the restaurant’s owner if you need it." };
  }
  return stockCall(input.context, intent.wineTokens.length === 0 && intent.placeTokens.length === 0 && intent.isThisRef);
}

function handleCountStep(input: ModelInput, request: CountRequest): ModelStep {
  const stock = readCurrentTurnStock(input.messages);
  if (stock.status !== "none") return resolveCountStep(input.context, request, stock);
  if (!hasStockTool(input)) {
    const missing = missingCountCapabilities(input.context.actor.capabilities);
    return { kind: "say", text: missingCountText(missing.length > 0 ? missing : ["can_view_catalog"]) };
  }
  return stockCall(input.context, request.intent.wineTokens.length === 0 && request.intent.placeTokens.length === 0);
}

/**
 * Keyless, deterministic guided model for the live demo. It reads the records
 * in this turn before every answer and every proposal, and never invents
 * numbers or entity ids. A short answer to one of its own questions is read
 * together with the request it belongs to; only words come from history.
 */
export function createGuidedDemoModel(): ModelPort {
  return {
    async next(input: ModelInput): Promise<ModelStep> {
      const request = resolveRequest(input.messages);
      switch (request?.kind) {
        case undefined:
        case "help": return { kind: "say", text: helpText(input.context) };
        case "cancelled": return { kind: "say", text: request.about === "count" ? "OK, no count was prepared." : "OK, no delivery was prepared." };
        case "variance": return handleVarianceStep(input);
        case "receive": return handleReceivingStep(input, request.intent);
        case "deliveries": return handleDeliveriesStep(input, request);
        case "history": return handleHistoryStep(input, request);
        case "describe": return handleDescribeStep(input);
        case "catalog": return handleCatalogStep(input, request);
        case "stock": return handleStockStep(input, request);
        case "count": return handleCountStep(input, request);
      }
    },
  };
}
