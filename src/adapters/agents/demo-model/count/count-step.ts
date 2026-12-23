import type { AgentContext } from "@/domains/agents/context";
import type { ModelStep } from "@/domains/agents/model";
import { COUNT_PROPOSAL_KIND } from "@/domains/agents/proposal";
import { COUNT_TOOL_CAPABILITIES } from "@/domains/agents/tools/count-proposal";
import type { StockGroup } from "@/domains/agents/tools/stock-on-hand";
import { identifies, namesWine, phraseWords } from "../follow-up/answer";
import { choose, type Choice, type FollowUp, type Lead } from "../follow-up/choose";
import { CONFIRM_WHY, COUNT_AMOUNT, COUNT_WHICH, UNUSED, type ConfirmWhy } from "../follow-up/questions";
import type { ResolvedRequest } from "../follow-up/resolve-request";
import { isYear } from "../follow-up/amounts";
import { holdsPlace } from "../follow-up/options";
import { fitsWords } from "../follow-up/words";
import { extractCountCandidates, type CountCandidate, type StockTurnResult } from "../stock-reader";
import { describeCandidate, doubtLeft, isUnheard, matchCount, optionOf, readAgainstStock, type CountMatch } from "./match-count";

const MAX_SEALED_COUNT = 1000;
const MAX_ML_COUNT = 999_999_999;
const MAX_OPTIONS = 6;

/** For words that say a count and something more. Nothing is taken from them. */
export const COUNT_UNCLEAR_TEXT = "That didn’t read as one plain count, so no count was prepared. Say one wine at a time, such as “I counted 4 bottles of Nebbiolo in the cellar”.";
const OPENED_TEXT = "An open bottle is counted by what’s left in it, so no count was prepared. Say one bottle at a time, such as “I counted 300 ml of Chablis”. To count sealed bottles, say how many are sealed.";
const SEALED_NAMES = { bottle: "sealed bottles", can: "sealed cans", keg: "sealed kegs", bag_in_box: "sealed bags-in-box", mixed: "sealed packages" } as const;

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

function listOf(candidates: readonly CountCandidate[]): string[] {
  const names = [...new Set(candidates.map(describeCandidate))], left = names.length - MAX_OPTIONS;
  return [...names.slice(0, MAX_OPTIONS).map((name) => `- ${name}`), ...(left > 0 ? [`${left} more ${left === 1 ? "isn’t" : "aren’t"} shown.`] : [])];
}

function which(lead: Lead, candidates: readonly CountCandidate[]): ModelStep {
  const opening = lead === "which" ? COUNT_WHICH : `${UNUSED[lead]} Which one did you count?`;
  return { kind: "say", text: [`${opening} Answer with the vintage, the place or the code in brackets:`, ...listOf(candidates)].join("\n") };
}

/** What the request could be about. The page is used only for a first message: it can change before an answer. */
function matchesFor(context: AgentContext, { intent, followUp }: CountRequest, groups: readonly StockGroup[]): CountMatch[] {
  const asked = matchCount(groups, intent, followUp ? undefined : context.screen.entity);
  if (!followUp || followUp.listed.length === 0) return asked;
  const labels = new Set(followUp.listed.map((option) => option.label));
  // An answer may have moved on to another wine, or the request named none: then it is about what the last reply named.
  if (intent.wineTokens.length > 0 && asked.some(({ row }) => labels.has(describeCandidate(row)))) return asked;
  const names = new Set(followUp.listed.map((option) => option.name.join(" ")));
  const same = extractCountCandidates(groups, intent.unit).filter((item) => names.has(optionOf(item).name.join(" "))).map((row) => ({ row, why: null }));
  return intent.wineTokens.length > 0 && same.length === 0 ? asked : same;
}

/** Why the one wine that was settled on still has to be shown for a yes, or null. A yes to its own line needs nothing more. */
function doubtAbout(row: CountCandidate, { intent, followUp }: CountRequest, matches: readonly CountMatch[]): ConfirmWhy | null {
  const option = optionOf(row), { place } = option;
  const said = followUp ? [...followUp.earlier, ...(followUp.answer ? [followUp.answer] : [])].filter(identifies) : [];
  const spoken = said.flatMap((answer) => [...answer.places, ...answer.spots.map((spot) => [spot])]);
  // A place that was said is never swapped for another without a yes, however the wine was settled: "Cellar" may only be in a producer's name.
  if (spoken.length > 0 ? !spoken.every((words) => holdsPlace(place, words)) : intent.placeLoose || !holdsPlace(place, intent.placeTokens)) return "elsewhere";
  return followUp ? doubtLeft(option, intent, said, followUp.listed.length > 0) : matches.find((match) => match.row === row)?.why ?? null;
}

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

/**
 * Turns a count and this turn's stock read into one proposal, or into a
 * question. Every id comes from `stock`. `stray` is what to say when the
 * message turns out not to be an answer.
 */
export function resolveCountStep(context: AgentContext, asSaid: CountRequest, stock: Exclude<StockTurnResult, { status: "none" }>, stray: ModelStep): ModelStep {
  const { followUp } = asSaid;
  const missing = missingCountCapabilities(context.actor.capabilities);
  if (missing.length > 0) return { kind: "say", text: missingCountText(missing) };
  if (stock.status === "refused") return { kind: "say", text: "Stock couldn’t be read, so no count was prepared." };
  if (stock.status === "error") {
    return { kind: "say", text: "Stock couldn’t be read just now, so no count was prepared. Try again in a moment." };
  }

  const { groups } = stock.output, intent = readAgainstStock(groups, asSaid.intent), request = { ...asSaid, intent };
  const matches = matchesFor(context, request, groups), pool = matches.map(({ row }) => row);
  const others = followUp && isStray(followUp, pool) ? renamed(request, groups) : [];
  const asked = others.length > 0 ? others : pool;
  if (intent.opened) return { kind: "say", text: OPENED_TEXT };
  const chosen: Choice<CountCandidate> = followUp ? choose(asked, optionOf, followUp)
    : asked.length === 1 ? { kind: "one", row: asked[0], sure: false } : { kind: "which", rows: asked, lead: "which" };
  const doubt = chosen.kind === "one" && !chosen.sure ? doubtAbout(chosen.row, request, matches) : null;
  const choice: Choice<CountCandidate> = chosen.kind === "one" && doubt ? { kind: "confirm", row: chosen.row, why: doubt } : chosen;
  const open = choice.kind === "which" ? choice.rows : choice.kind === "none" ? [] : [choice.row];

  const maxAllowed = intent.unit === "sealed" ? MAX_SEALED_COUNT : MAX_ML_COUNT;
  if (intent.cases || !Number.isInteger(intent.quantity) || intent.quantity < 0 || intent.quantity > maxAllowed) {
    const kinds = new Set(open.map((item) => optionOf(item).kind));
    const unitLabel = intent.unit === "ml" ? "the ml left in the bottle" : `${SEALED_NAMES[kinds.size === 1 ? [...kinds][0] : kinds.size > 1 ? "mixed" : "bottle"]}, from 0 to ${MAX_SEALED_COUNT.toLocaleString("en-US")}`;
    // A wine nobody named is not put forward here: an amount on its own would then stand as a yes to it.
    const names = open.length === 0 || (choice.kind === "confirm" && choice.why === "unnamed") ? [] : [open.length === 1 ? "The wine is:" : "It could be:", ...listOf(open)];
    return { kind: "say", text: [`${COUNT_AMOUNT} ${unitLabel}. ${intent.cases ? "Cases hold different numbers, so no count was prepared." : "No count was prepared."}${intent.note ? ` ${intent.note}` : ""}`, ...names].join("\n") };
  }
  if (followUp && isStray(followUp, asked)) return stray;

  // With part of the stock unread another match can always exist, so no answer could settle it.
  if (stock.truncated || groups.some((group) => group.coverage !== "complete")) {
    const unread = open.length === 1 ? `there may be another match besides ${describeCandidate(open[0])}` : asked.length > 0 ? "there may be another match" : "the wine may be in the part that wasn’t";
    return { kind: "say", text: `Not all stock could be read, so ${unread}. No count was prepared. Record this one on the Count page.` };
  }
  if (asked.length === 0) {
    if (intent.wineTokens.some((word) => /^\p{N}+$/u.test(word) && !isYear(word) && isUnheard(groups, word))) return { kind: "say", text: COUNT_UNCLEAR_TEXT };
    const kindLabel = intent.unit === "sealed" ? "sealed stock" : "open bottle";
    return { kind: "say", text: `No ${kindLabel} here matches that, so no count was prepared. Ask what’s in stock to see the names and places.` };
  }
  if (choice.kind === "none") return { kind: "say", text: "Nothing else here matches that, so no count was prepared. Ask what’s in stock to see the names and places." };
  if (open.length > 1 && new Set(open.map(describeCandidate)).size === 1) {
    return { kind: "say", text: `Two places here are called ${open[0].group.place}, and both hold bottles from this delivery, so no count was prepared: the count couldn’t say which place it was for.\n- ${describeCandidate(open[0])}` };
  }
  if (choice.kind === "which") return which(choice.lead, choice.rows);
  const target = choice.row;
  if (target.kind === "sealed" && target.group.setupNeeded?.includes(`stock_lot:${target.lotId}@${target.custodyLocationId}`)) {
    return { kind: "say", text: `This stock was received and not set up yet, so it can’t be counted. On the Service page, open “Set up received bottles”, then count it again. No count was prepared.\n${describeCandidate(target)}` };
  }
  if (choice.kind === "confirm") {
    return { kind: "say", text: `${CONFIRM_WHY[choice.why]} Is it the one you counted? Say yes, or say which one it was:\n- ${describeCandidate(target)}` };
  }

  const item = target.kind === "sealed"
    ? { kind: "sealed" as const, lotId: target.lotId, custodyLocationId: target.custodyLocationId, countedPackages: intent.quantity }
    : { kind: "bottle" as const, bottleId: target.bottleId, countedRemainingMl: intent.quantity };
  return { kind: "propose", intent: { kind: COUNT_PROPOSAL_KIND, items: [item] } };
}
