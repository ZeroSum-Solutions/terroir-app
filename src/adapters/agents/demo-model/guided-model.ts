import type { AgentContext } from "@/domains/agents/context";
import type { ModelInput, ModelPort, ModelStep } from "@/domains/agents/model";
import { EXPLAIN_VARIANCE_TOOL, FIND_WINES_TOOL } from "@/domains/agents/tools";
import { countRefusal, missingCountCapabilities, missingCountText, resolveCountStep, type CountRequest } from "./count/count-step";
import { resolveRequest, type StandsAlone } from "./follow-up/resolve-request";
import { formatStockAnswer, isNotInStock } from "./format-stock";
import { handleHistoryStep } from "./lookups/bottle-history";
import { handleCatalogStep } from "./lookups/catalog";
import { handleDeliveriesStep } from "./lookups/deliveries";
import { handleDescribeStep } from "./lookups/describe";
import { isOffered } from "./lookups/run-lookup";
import type { StockIntent } from "./parse-intent";
import { redirectText } from "./redirect";
import { handleReceivingStep } from "./receiving";
import { CATALOG_TOOL_NAME, missingReceiveCapabilities } from "./receiving/receiving-handler";
import { openAsSaid, readCurrentTurnStock } from "./stock-reader";
import { handleVarianceStep } from "./variance";
import { alsoAWineQuestion, asksWhatIsInIt, handleFindWinesStep, NO_HEALTH_ANSWER, notAnAnswer } from "./wine-finder";

export const GUIDED_DEMO_MODEL_ID = "guided-demo" as const;

const STOCK_TOOL_NAME = "stock_on_hand";
const STOCK_CALL_ID = "guided-stock-1";

/** Each question with the read tool that answers it. */
const QUESTIONS = [
  ["What’s in stock here?", STOCK_TOOL_NAME],
  ["How many bottles of Nebbiolo are left?", STOCK_TOOL_NAME],
  ["Which bottles are open?", STOCK_TOOL_NAME],
  ["What came in this week?", "receiving_recent"],
  ["Can we receive Nebbiolo?", CATALOG_TOOL_NAME],
] as const;
const COUNT_EXAMPLE = "“I counted 4 bottles of Nebbiolo”", RECEIVE_EXAMPLE = "“Receive 6 bottles of Nebbiolo”";

/** Help for someone with nothing to look up, count or receive here. */
export const GUIDED_DEMO_NO_TOOLS_TEXT = "Looking up wines, counting and receiving are not assigned to you here. Ask the restaurant’s owner if you need them.";

function helpWith(questions: readonly string[], actions: readonly string[]): string {
  const asks = questions.length > 0 ? ["Here’s what you can ask:", ...questions.map((question) => `- ${question}`)] : [];
  const says = actions.length > 0 ? [`You can ${asks.length > 0 ? "also " : ""}say ${actions.join(" or ")}. You check it first, and nothing changes until you confirm.`] : [];
  if (asks.length + says.length === 0) return GUIDED_DEMO_NO_TOOLS_TEXT;
  return [...asks, ...(asks.length > 0 && says.length > 0 ? [""] : []), ...says].join("\n");
}
/** Help for someone with every everyday tool and nothing open on the page. */
export const GUIDED_DEMO_HELP_TEXT = helpWith(QUESTIONS.map(([question]) => question), [COUNT_EXAMPLE, RECEIVE_EXAMPLE]);

/** Only what works for this person on this page: a line is listed when its tool is offered. */
function helpText({ context, tools }: ModelInput): string {
  const has = (tool: string) => tools.some((spec) => spec.name === tool);
  const kind = context.screen?.entity?.kind, held = context.actor?.capabilities ?? [];
  return helpWith([
    ...QUESTIONS.flatMap(([question, tool]) => (has(tool) ? [question] : [])),
    ...(has(EXPLAIN_VARIANCE_TOOL) ? ["Why are we short?"] : []),
    ...(has(FIND_WINES_TOOL) ? ["What goes with lamb?"] : []),
    ...(kind === undefined || kind === "count" || !has("screen_describe_entity") ? [] : ["What is this?"]),
    ...(kind === "bottle" && has("bottle_history") ? ["What happened to this bottle?"] : []),
  ], [
    ...(has(STOCK_TOOL_NAME) && missingCountCapabilities(held).length === 0 ? [COUNT_EXAMPLE] : []),
    ...(has(CATALOG_TOOL_NAME) && missingReceiveCapabilities(held).length === 0 ? [RECEIVE_EXAMPLE] : []),
  ]);
}

function stockCall(context: AgentContext, scopedToEntity: boolean): ModelStep {
  const entity = scopedToEntity ? context.screen.entity : undefined;
  const input = entity?.kind === "package" ? { packageId: entity.id } : entity?.kind === "wine" ? { wineId: entity.id } : {};
  return { kind: "tool", callId: STOCK_CALL_ID, name: STOCK_TOOL_NAME, input };
}

const hasStockTool = (input: ModelInput) => input.tools.some((tool) => tool.name === STOCK_TOOL_NAME);

function handleStockStep(input: ModelInput, said: StockIntent): ModelStep {
  const stock = readCurrentTurnStock(input.messages);
  const intent = stock.status === "ok" ? openAsSaid(said, stock.output.groups) : said;
  // "Nothing matches milk in Hill Red" would read as "there is no milk in it".
  if (stock.status !== "none" && asksWhatIsInIt(intent.rawQuery) && isNotInStock(stock, intent, input.context.screen.entity)) return { kind: "say", text: NO_HEALTH_ANSWER };
  // Stock knows names and places. "Which reds are low" has neither, so the finder says what it can't check.
  const wines = stock.status !== "none" && !ASKS_HOW_MANY.test(intent.rawQuery) && isOffered(input, FIND_WINES_TOOL) && isNotInStock(stock, intent, input.context.screen.entity) ? alsoAWineQuestion(intent.rawQuery) : null;
  if (wines) return handleFindWinesStep(input, wines);
  if (stock.status !== "none") {
    const answer = formatStockAnswer(stock, intent, input.context.screen.entity);
    return { kind: "say", text: isNotInStock(stock, intent, input.context.screen.entity) ? answer + notAnAnswer(intent.rawQuery) : answer };
  }
  if (!hasStockTool(input)) {
    return { kind: "say", text: "Looking up wines is not assigned to you here, so stock can’t be shown. Ask the restaurant’s owner if you need it." };
  }
  return stockCall(input.context, intent.wineTokens.length === 0 && intent.placeTokens.length === 0 && intent.isThisRef);
}

/** "How many Merlot are left": none on record is the answer. */
const ASKS_HOW_MANY = /\bhow\s+(?:many|much)\b|\bleft\b|\bremain(?:s|ing)?\b/i;

/** For words that name no wine here: what they ask on their own, or help. */
const strayStep = (input: ModelInput, instead: StandsAlone | undefined): ModelStep => (instead ? answerAlone(input, instead) : { kind: "say", text: helpText(input) });

function handleCountStep(input: ModelInput, request: CountRequest): ModelStep {
  const refused = countRefusal(input.context, request);
  if (refused) return refused;
  const stock = readCurrentTurnStock(input.messages);
  if (stock.status !== "none") return resolveCountStep(input.context, request, stock, strayStep(input, request.instead));
  if (!hasStockTool(input)) {
    const missing = missingCountCapabilities(input.context.actor.capabilities);
    return { kind: "say", text: missingCountText(missing.length > 0 ? missing : ["can_view_catalog"]) };
  }
  // Once a reply has named what could be meant, the page may have moved on to another wine.
  const named = request.followUp !== undefined && request.followUp.listed.length > 0;
  return stockCall(input.context, !named && request.intent.wineTokens.length === 0 && request.intent.placeTokens.length === 0);
}

/** A new amount that can't safely take the place of what is waiting. Two deliveries would both be added to stock. */
const SAY_AGAIN = {
  receive: "The delivery above still has the first amount. Reject it, then say the whole delivery again, such as “Receive 6 bottles of Nebbiolo”. No second delivery was prepared.",
  count: "Say the count again with the wine’s name, such as “I counted 4 bottles of Nebbiolo”. No second count was prepared.",
} as const;

/** A request that needs nothing said before it. */
function answerAlone(input: ModelInput, request: StandsAlone): ModelStep {
  switch (request.kind) {
    case "redirect": return { kind: "say", text: redirectText(request.job) };
    case "help": return { kind: "say", text: helpText(input) };
    case "variance": return handleVarianceStep(input);
    case "receive_unnamed": return { kind: "say", text: "Say which wine arrived, such as “Receive 6 bottles of Nebbiolo”. No delivery was prepared." };
    case "deliveries": return handleDeliveriesStep(input, request);
    case "history": return handleHistoryStep(input, request);
    case "describe": return handleDescribeStep(input);
    case "catalog": return handleCatalogStep(input, request);
    case "find_wines": return handleFindWinesStep(input, request);
    case "stock": return handleStockStep(input, request);
  }
}

/**
 * Keyless, deterministic guided model for the live demo. It reads the records
 * in this turn before every answer and every proposal, and never invents
 * numbers or entity ids. A short answer to one of its own questions is read
 * together with the request it belongs to; only words come from history.
 */
export function createGuidedDemoModel(): ModelPort {
  return {
    repeatsHistory: false,
    async next(input: ModelInput): Promise<ModelStep> {
      const request = resolveRequest(input.messages);
      if (!request) return { kind: "say", text: helpText(input) };
      switch (request.kind) {
        case "cancelled": return { kind: "say", text: request.about === "count" ? "OK, no count was prepared." : "OK, no delivery was prepared." };
        case "say_again": return { kind: "say", text: SAY_AGAIN[request.about] };
        case "receive": return handleReceivingStep(input, request.intent, {
          followUp: request.followUp, repeated: request.repeated,
          ...(request.tentative || request.followUp?.answer?.tentative ? { stray: strayStep(input, request.instead) } : {}),
        });
        case "count": return handleCountStep(input, request);
        default: return answerAlone(input, request);
      }
    },
  };
}
