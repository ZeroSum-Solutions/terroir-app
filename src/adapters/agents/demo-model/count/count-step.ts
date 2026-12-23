import type { AgentContext } from "@/domains/agents/context";
import type { ModelStep } from "@/domains/agents/model";
import { COUNT_PROPOSAL_KIND } from "@/domains/agents/proposal";
import { COUNT_TOOL_CAPABILITIES } from "@/domains/agents/tools/count-proposal";
import { parseOption, type Option } from "../follow-up/options";
import { COUNT_AMOUNT, COUNT_WHICH, listed, WHICH_HINT } from "../follow-up/questions";
import { amountOf, amountRefused, quoted, settle, type Asked } from "../said/settle";
import { extractCountCandidates, groupMatchesEntity, groupName, type CountCandidate, type StockTurnResult } from "../stock-reader";

const MAX_SEALED_COUNT = 1000;
const MAX_ML_COUNT = 999_999_999;

const AGAIN = "Say the whole count again, one wine at a time, such as “I counted 4 bottles of Nebbiolo in the cellar”.";
/** For words that say a count and something more. Nothing is taken from them. */
export const COUNT_UNCLEAR_TEXT = "That didn’t read as one plain count, so no count was prepared. Say one wine at a time, such as “I counted 4 bottles of Nebbiolo in the cellar”.";
const OPENED_TEXT = "An open bottle is counted by what’s left in it, so no count was prepared. Say one bottle at a time, such as “I counted 300 ml of Chablis”. To count sealed bottles, say how many are sealed.";
const SEALED_NAMES = { bottle: "sealed bottles", can: "sealed cans", keg: "sealed kegs", bag_in_box: "sealed bags-in-box" } as const;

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

/** The last six characters shown for a lot or bottle: the only way to tell two deliveries of one wine in one place apart. */
const codeOf = (candidate: CountCandidate) => (candidate.kind === "bottle" ? candidate.bottleId : candidate.lotId).slice(-6);

export function describeCandidate(candidate: CountCandidate): string {
  return candidate.kind === "bottle"
    ? `${groupName(candidate.group)}, ${candidate.group.place} (open bottle ${codeOf(candidate)})`
    : `${groupName(candidate.group)}, ${candidate.group.place} (sealed, delivery ${codeOf(candidate)})`;
}
const optionOf = (candidate: CountCandidate): Option => parseOption(describeCandidate(candidate));

const say = (text: string): ModelStep => ({ kind: "say", text });

function onPage(entity: AgentContext["screen"]["entity"], rows: readonly CountCandidate[]): (row: CountCandidate) => boolean {
  if (!entity) return () => false;
  const isBottle = (row: CountCandidate) => row.kind === "bottle" && row.bottleId === entity.id.toLowerCase();
  return entity.kind === "bottle" && rows.some(isBottle) ? isBottle : (row) => groupMatchesEntity(row.group, entity);
}

/**
 * Turns a count and this turn's stock read into one proposal, or into a
 * question. Every id comes from `stock`.
 */
export function resolveCountStep(context: AgentContext, asked: Asked, stock: Exclude<StockTurnResult, { status: "none" }>): ModelStep {
  const missing = missingCountCapabilities(context.actor.capabilities);
  if (missing.length > 0) return say(missingCountText(missing));
  if (stock.status === "refused") return say("Stock couldn’t be read, so no count was prepared.");
  if (stock.status === "error") return say("Stock couldn’t be read just now, so no count was prepared. Try again in a moment.");

  const { groups } = stock.output, amount = amountOf(asked), inMl = asked.statement.amount?.unit === "ml";
  const rows = extractCountCandidates(groups, inMl ? "ml" : "sealed");
  const settled = settle(rows, optionOf, onPage(context.screen.entity, rows), asked);

  // With part of the stock unread another match can always exist, so no answer could settle it.
  if (stock.truncated || groups.some((group) => group.coverage !== "complete")) {
    const unread = settled.kind === "one" ? `there may be another match besides ${describeCandidate(settled.row)}` : settled.kind === "many" ? "there may be another match" : "the wine may be in the part that wasn’t";
    return say(`Not all stock could be read, so ${unread}. No count was prepared. Record this one on the Count page.`);
  }
  switch (settled.kind) {
    case "none": return say(`No ${inMl ? "open bottle" : "sealed stock"} here matches that, so no count was prepared. Ask what’s in stock to see the names and places.`);
    case "gone": return say(`That one is no longer in stock as it was listed, so no count was prepared. ${AGAIN}`);
    case "unnamed": return say(`No wine was named, so no count was prepared. ${AGAIN}`);
    case "left": return say(!inMl && settled.words.some((words) => /\bopen(?:ed)?\b/i.test(words)) ? OPENED_TEXT
      : `${quoted(settled.words)} couldn’t be used, so no count was prepared. The closest here is ${describeCandidate(settled.row)}. ${AGAIN}`);
    case "many": {
      const labels = settled.rows.map(describeCandidate);
      if (new Set(labels).size === 1) {
        return say(`Two places here are called ${settled.rows[0].group.place}, and both hold bottles from this delivery, so no count was prepared: the count couldn’t say which place it was for.\n- ${labels[0]}`);
      }
      return say(`${COUNT_WHICH} ${WHICH_HINT}\n${listed([...new Set(labels)])}`);
    }
  }

  const target = settled.row, label = describeCandidate(target);
  if (target.kind === "sealed" && target.group.setupNeeded?.includes(`stock_lot:${target.lotId}@${target.custodyLocationId}`)) {
    return say(`This stock was received and not set up yet, so it can’t be counted. On the Service page, open “Set up received bottles”, then count it again. No count was prepared.\n${label}`);
  }
  const option = optionOf(target), refused = amountRefused(asked, option), isCases = amount?.unit === "case";
  if (!amount || isCases || refused !== null || amount.value > (inMl ? MAX_ML_COUNT : MAX_SEALED_COUNT)) {
    const unit = inMl ? "the ml left in the bottle" : `${SEALED_NAMES[option.kind]}, from 0 to ${MAX_SEALED_COUNT.toLocaleString("en-US")}`;
    return say(`${COUNT_AMOUNT} ${unit}. ${isCases ? "Cases hold different numbers, so no count was prepared." : "No count was prepared."}${refused ? ` ${refused}` : ""}\nThe wine is:\n- ${label}`);
  }
  const item = target.kind === "sealed"
    ? { kind: "sealed" as const, lotId: target.lotId, custodyLocationId: target.custodyLocationId, countedPackages: amount.value }
    : { kind: "bottle" as const, bottleId: target.bottleId, countedRemainingMl: amount.value };
  return { kind: "propose", intent: { kind: COUNT_PROPOSAL_KIND, items: [item] } };
}
