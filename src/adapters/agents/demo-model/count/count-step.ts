import type { AgentContext } from "@/domains/agents/context";
import type { ModelStep } from "@/domains/agents/model";
import { COUNT_PROPOSAL_KIND } from "@/domains/agents/proposal";
import { COUNT_TOOL_CAPABILITIES } from "@/domains/agents/tools/count-proposal";
import { COUNT_AMOUNT, COUNT_CONFIRM, COUNT_WHICH, COUNT_WHICH_AGAIN } from "../follow-up/questions";
import type { ResolvedRequest } from "../follow-up/resolve-request";
import { normalizeText } from "../parse-intent";
import { extractCountCandidates, filterStockGroups, groupMatchesEntity, type CountCandidate, type StockTurnResult } from "../stock-reader";

const MAX_SEALED_COUNT = 1000;
const MAX_ML_COUNT = 999_999_999;
const MAX_OPTIONS = 6;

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

/** Whole words win over parts of words, so "bar" is the bar before it is Barolo. */
function narrowByWords(candidates: readonly CountCandidate[], words: readonly string[]): CountCandidate[] {
  const holds = (whole: boolean) => candidates.filter((item) => {
    const held = normalizeText(`${item.group.wine} ${item.group.place}`).split(" ");
    return words.every((word) => word === codeOf(item) || held.includes(word)
      || (!whole && word.length > 2 && !/^\d+$/.test(word) && held.some((part) => part.includes(word))));
  });
  const whole = holds(true);
  return whole.length > 0 ? whole : holds(false);
}

function which(question: string, candidates: readonly CountCandidate[]): ModelStep {
  const left = candidates.length - MAX_OPTIONS;
  const options = candidates.slice(0, MAX_OPTIONS).map((item) => `- ${describeCandidate(item)}`);
  const more = left > 0 ? [`${left} more ${left === 1 ? "isn’t" : "aren’t"} shown.`] : [];
  return { kind: "say", text: [`${question} Answer with the vintage, the place or the code in brackets:`, ...options, ...more].join("\n") };
}

/** Turns a count and this turn's stock read into one proposal, or into a question. Every id comes from `stock`. */
export function resolveCountStep(context: AgentContext, request: CountRequest, stock: Exclude<StockTurnResult, { status: "none" }>): ModelStep {
  const { intent, answers, lastReply } = request;
  const missing = missingCountCapabilities(context.actor.capabilities);
  if (missing.length > 0) return { kind: "say", text: missingCountText(missing) };
  if (stock.status === "refused") return { kind: "say", text: "Stock couldn’t be read, so no count was prepared." };
  if (stock.status === "error") {
    return { kind: "say", text: "Stock couldn’t be read just now, so no count was prepared. Try again in a moment." };
  }

  const maxAllowed = intent.unit === "sealed" ? MAX_SEALED_COUNT : MAX_ML_COUNT;
  if (!Number.isInteger(intent.quantity) || intent.quantity < 0 || intent.quantity > maxAllowed) {
    const unitLabel = intent.unit === "sealed" ? `sealed bottles, from 0 to ${MAX_SEALED_COUNT.toLocaleString("en-US")}` : "the ml left in the bottle";
    return { kind: "say", text: `${COUNT_AMOUNT} ${unitLabel}. No count was prepared.` };
  }

  const groups = filterStockGroups(stock.output.groups, intent.wineTokens, intent.placeTokens, {
    entity: context.screen.entity,
    isThisRef: intent.isThisRef,
  });
  const asked = extractCountCandidates(groups, intent.unit);
  if (asked.length === 0) {
    const kindLabel = intent.unit === "sealed" ? "sealed stock" : "open bottle";
    return { kind: "say", text: `No ${kindLabel} here matches that, so no count was prepared. Ask what’s in stock to see the names and places.` };
  }

  const before = answers.slice(0, -1).reduce(narrowByWords, asked);
  const candidates = narrowByEntity(answers.length > 0 ? narrowByWords(before, answers.at(-1)!) : asked, context);

  // With part of the stock unread another match can always exist, so no answer could settle it.
  if (stock.truncated || stock.output.groups.some((group) => group.coverage !== "complete")) {
    const besides = candidates.length === 1 ? ` besides ${describeCandidate(candidates[0])}` : "";
    return { kind: "say", text: `Not all stock could be read, so there may be another match${besides}. No count was prepared. Record this one on the Count page.` };
  }
  if (candidates.length === 0) return which(COUNT_WHICH_AGAIN, before.length > 0 ? before : asked);
  if (candidates.length > 1) return which(COUNT_WHICH, candidates);

  const target = candidates[0];
  // An answer picks from what was listed. The page or the stock can change in between, so one that wasn't listed is shown first.
  // A list that was cut can't show that, unless the request leaned on the page ("this one") and so may now mean another wine.
  const listed = lastReply === undefined || lastReply.split("\n").includes(`- ${describeCandidate(target)}`);
  const leansOnPage = intent.isThisRef || (intent.wineTokens.length === 0 && intent.placeTokens.length === 0);
  if (!listed && (leansOnPage || !/\n\d+ more (?:isn|aren)’t shown\.$/m.test(lastReply))) {
    return { kind: "say", text: `${COUNT_CONFIRM} Say yes, or say which one it was:\n- ${describeCandidate(target)}` };
  }

  const item = target.kind === "sealed"
    ? { kind: "sealed" as const, lotId: target.lotId, custodyLocationId: target.custodyLocationId, countedPackages: intent.quantity }
    : { kind: "bottle" as const, bottleId: target.bottleId, countedRemainingMl: intent.quantity };
  return { kind: "propose", intent: { kind: COUNT_PROPOSAL_KIND, items: [item] } };
}
