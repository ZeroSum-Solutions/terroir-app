import type { AgentContext } from "@/domains/agents/context";
import type { ModelStep } from "@/domains/agents/model";
import { COUNT_PROPOSAL_KIND } from "@/domains/agents/proposal";
import { COUNT_TOOL_CAPABILITIES } from "@/domains/agents/tools/count-proposal";
import type { StockGroup } from "@/domains/agents/tools/stock-on-hand";
import { namesWine, phraseWords } from "../follow-up/answer";
import { choose, type Choice, type FollowUp, type Lead } from "../follow-up/choose";
import { parseOption } from "../follow-up/options";
import { CONFIRM_WHY, COUNT_AMOUNT, COUNT_WHICH, UNUSED } from "../follow-up/questions";
import type { ResolvedRequest } from "../follow-up/resolve-request";
import { fitsWords } from "../follow-up/words";
import { extractCountCandidates, fieldMatchesTokens, filterStockGroups, groupMatchesEntity, type CountCandidate, type StockTurnResult } from "../stock-reader";

const MAX_SEALED_COUNT = 1000;
const MAX_ML_COUNT = 999_999_999;
const MAX_OPTIONS = 6;

/** Words that narrow a wine down but name none. */
const NOT_A_NAME = new Set(["nv", "non", "vintage", "nonvintage"]);

const REFUSALS = {
  packed: "Cases, packs, sizes and parts of a bottle aren’t counted here, so no count was prepared. Say how many single sealed bottles there are, for example “I counted 24 bottles of Nebbiolo”.",
  open: "An open bottle is counted by the ml left in it, not by number, so no count was prepared. Say it for one bottle, for example “I counted 450 ml of Nebbiolo”.",
} as const;

export type CountRequest = Extract<ResolvedRequest, { kind: "count" }>;

const CAPABILITY_LABELS: Readonly<Record<string, string>> = {
  can_count: "Counting",
  can_view_catalog: "Looking up wines",
};

export function missingCountCapabilities(capabilities: readonly string[]): string[] {
  const held = new Set(capabilities);
  return COUNT_TOOL_CAPABILITIES.filter((capability) => !held.has(capability));
}

export function missingCountText(missing: readonly string[]): string {
  const labels = missing.map((capability) => CAPABILITY_LABELS[capability] ?? capability);
  const subject = labels.length === 1 ? `${labels[0]} is` : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)!.toLowerCase()} are`;
  return `${subject} not assigned to you here, so a count can’t be prepared. Ask the restaurant’s owner if you need it.`;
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

/** The last six characters shown for a lot or bottle: the only way to tell two deliveries of one wine in one place apart. */
const codeOf = (candidate: CountCandidate) => (candidate.kind === "bottle" ? candidate.bottleId : candidate.lotId).slice(-6);

function describeCandidate(candidate: CountCandidate): string {
  return candidate.kind === "bottle"
    ? `${candidate.group.wine}, ${candidate.group.place} (open bottle ${codeOf(candidate)})`
    : `${candidate.group.wine}, ${candidate.group.place} (sealed, delivery ${codeOf(candidate)})`;
}

const optionOf = (candidate: CountCandidate) => parseOption(describeCandidate(candidate));

function listOf(candidates: readonly CountCandidate[]): string[] {
  const left = candidates.length - MAX_OPTIONS;
  return [...candidates.slice(0, MAX_OPTIONS).map((item) => `- ${describeCandidate(item)}`), ...(left > 0 ? [`${left} more ${left === 1 ? "isn’t" : "aren’t"} shown.`] : [])];
}

function which(lead: Lead, candidates: readonly CountCandidate[]): ModelStep {
  const opening = lead === "which" ? COUNT_WHICH : `${UNUSED[lead]} Which one did you count?`;
  return { kind: "say", text: [`${opening} Answer with the vintage, the place or the code in brackets:`, ...listOf(candidates)].join("\n") };
}

/** What the request could be about. The page is used only for a first message: it can change before an answer. */
function candidatesFor(context: AgentContext, { intent, followUp }: CountRequest, groups: readonly StockGroup[]): CountCandidate[] {
  const named = followUp !== undefined && followUp.listed.length > 0;
  const matching = filterStockGroups(groups, intent.wineTokens, intent.placeTokens, { entity: context.screen.entity, isThisRef: intent.isThisRef && !named });
  const found = extractCountCandidates(matching, intent.unit);
  const placed = found.filter((item) => isPlaced(item, intent.placeTokens));
  // "At Dawn" can be the end of a wine's name, but "the bar" is never part of "Barone".
  const asked = placed.length > 0 ? placed : found.filter((item) => fieldMatchesTokens(item.group.place, intent.placeTokens) || fitsWords(item.group.wine, intent.placeTokens.join(" ")));
  if (!followUp) return narrowByEntity(asked, context);
  const labels = new Set(followUp.listed.map((option) => option.label));
  // An answer may have moved on to another wine, or the request named none: then it is about what the last reply named.
  if (!named || (intent.wineTokens.length > 0 && asked.some((item) => labels.has(describeCandidate(item))))) return asked;
  const names = new Set(followUp.listed.map((option) => option.name.join(" ")));
  const same = extractCountCandidates(groups, intent.unit).filter((item) => names.has(optionOf(item).name.join(" ")));
  return intent.wineTokens.length > 0 && same.length === 0 ? asked : same;
}

/** Whether its place, in whole words, is the one that was said. */
const isPlaced = (item: CountCandidate, placeTokens: readonly string[]) => fitsWords(item.group.place, placeTokens.join(" "));

/** Whether an answer has given a place of its own, in place of the one said first. */
const saysPlace = ({ answer, earlier }: FollowUp) => [...earlier, ...(answer ? [answer] : [])].some((said) => said.places.length > 0 || said.spots.length > 0);

/** A wine taken from words the last reply did not show, which stock doesn't hold either, was never an answer. */
function isStray(followUp: FollowUp, candidates: readonly CountCandidate[]): boolean {
  return followUp.answer?.tentative === true && !candidates.some((item) => fitsWords(describeCandidate(item), phraseWords(followUp.answer!)));
}

/** "No, Chablis" after a Nebbiolo was shown: the wines in stock that the new words name. */
function renamed({ intent, followUp }: CountRequest, groups: readonly StockGroup[]): CountCandidate[] {
  const said = followUp?.answer;
  if (!said || !namesWine(said) || (!said.no && !said.yes)) return [];
  return extractCountCandidates(groups, intent.unit).filter((item) => fitsWords(item.group.wine, phraseWords(said)));
}

/** What stops a count before any stock is read: an amount that isn't single bottles. A missing right is told after the read, as before. */
export function countRefusal(context: AgentContext, { intent }: CountRequest): ModelStep | undefined {
  if (!intent.refuse || missingCountCapabilities(context.actor.capabilities).length > 0) return undefined;
  return { kind: "say", text: REFUSALS[intent.refuse] };
}

/**
 * Turns a count and this turn's stock read into one proposal, or into a
 * question. Every id comes from `stock`. `stray` is what to say when the
 * message turns out not to be an answer.
 */
export function resolveCountStep(context: AgentContext, request: CountRequest, stock: Exclude<StockTurnResult, { status: "none" }>, stray: ModelStep): ModelStep {
  const { intent, followUp } = request;
  const missing = missingCountCapabilities(context.actor.capabilities);
  if (missing.length > 0) return { kind: "say", text: missingCountText(missing) };
  if (stock.status === "refused") return { kind: "say", text: "Stock couldn’t be read, so no count was prepared." };
  if (stock.status === "error") {
    return { kind: "say", text: "Stock couldn’t be read just now, so no count was prepared. Try again in a moment." };
  }

  const pool = candidatesFor(context, request, stock.output.groups);
  const others = followUp && isStray(followUp, pool) ? renamed(request, stock.output.groups) : [];
  const asked = others.length > 0 ? others : pool;
  const chosen: Choice<CountCandidate> = followUp ? choose(asked, optionOf, followUp)
    : asked.length === 1 ? { kind: "one", row: asked[0], sure: false } : { kind: "which", rows: asked, lead: "which" };
  // A place that was said is never swapped for another without a yes, however the wine was settled.
  const swapped = chosen.kind === "one" && !chosen.sure && !isPlaced(chosen.row, intent.placeTokens) && !(followUp && saysPlace(followUp));
  const choice: Choice<CountCandidate> = swapped ? { kind: "confirm", row: chosen.row, why: "elsewhere" } : chosen;
  const open = choice.kind === "which" ? choice.rows : choice.kind === "none" ? [] : [choice.row];

  const screen = context.screen.entity;
  if (!followUp && intent.isThisRef) {
    // Before anything is listed: a bad amount must not name a wine that "this" is not.
    const away = (item: CountCandidate) => !screen || !groupMatchesEntity(item.group, screen);
    if (screen ? (choice.kind === "which" ? open.every(away) : open.some(away)) : !intent.wineTokens.some((word) => /\p{L}/u.test(word) && !NOT_A_NAME.has(word))) {
      const shown = screen ? stock.output.groups.find((group) => groupMatchesEntity(group, screen))?.wine : undefined;
      const text = !screen ? "“This” is the wine on screen, and none is open" : `“This” is the wine on screen${shown ? ` (${shown})` : ""}, and no ${intent.unit === "sealed" ? "sealed stock" : "open bottle"} of it matches that`;
      return { kind: "say", text: `${text}, so no count was prepared. Name the wine, vintage and place you counted.` };
    }
  }
  const maxAllowed = intent.unit === "sealed" ? MAX_SEALED_COUNT : MAX_ML_COUNT;
  if (!Number.isInteger(intent.quantity) || intent.quantity < 0 || intent.quantity > maxAllowed) {
    const unitLabel = intent.unit === "sealed" ? `sealed bottles, from 0 to ${MAX_SEALED_COUNT.toLocaleString("en-US")}` : "the ml left in the bottle";
    const names = open.length === 0 ? [] : [open.length === 1 ? "The wine is:" : "It could be:", ...listOf(open)];
    return { kind: "say", text: [`${COUNT_AMOUNT} ${unitLabel}. No count was prepared.`, ...names].join("\n") };
  }
  if (followUp && isStray(followUp, asked)) return stray;
  if (asked.length === 0) {
    const kindLabel = intent.unit === "sealed" ? "sealed stock" : "open bottle";
    return { kind: "say", text: `No ${kindLabel} here matches that, so no count was prepared. Ask what’s in stock to see the names and places.` };
  }

  // With part of the stock unread another match can always exist, so no answer could settle it.
  if (stock.truncated || stock.output.groups.some((group) => group.coverage !== "complete")) {
    const besides = open.length === 1 ? ` besides ${describeCandidate(open[0])}` : "";
    return { kind: "say", text: `Not all stock could be read, so there may be another match${besides}. No count was prepared. Record this one on the Count page.` };
  }
  if (choice.kind === "none") return { kind: "say", text: "Nothing else here matches that, so no count was prepared. Ask what’s in stock to see the names and places." };
  if (choice.kind === "which") return which(choice.lead, choice.rows);
  const target = choice.row;
  if (choice.kind === "confirm") {
    return { kind: "say", text: `${CONFIRM_WHY[choice.why]} Is it the one you counted? Say yes, or say which one it was:\n- ${describeCandidate(target)}` };
  }

  const item = target.kind === "sealed"
    ? { kind: "sealed" as const, lotId: target.lotId, custodyLocationId: target.custodyLocationId, countedPackages: intent.quantity }
    : { kind: "bottle" as const, bottleId: target.bottleId, countedRemainingMl: intent.quantity };
  return { kind: "propose", intent: { kind: COUNT_PROPOSAL_KIND, items: [item] } };
}
