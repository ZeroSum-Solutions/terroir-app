import type { AgentEntity } from "@/domains/agents/context";
import type { StockGroup, StockOnHandOutput } from "@/domains/agents/tools/stock-on-hand";
import type { StockIntent } from "./parse-intent";
import { filterStockGroups, type StockTurnResult } from "./stock-reader";

const MAX_DISPLAYED_GROUPS = 25;
const MAX_ANSWER_CHARS = 6500;

export function ml(value: number): string {
  return `${value.toLocaleString("en-US")} ml`;
}

/** Bottles, cases and kegs all come back as packages, so an amount names no kind: "6 sealed", "1 open (420 ml left)". */
function amounts(group: StockGroup, openOnly: boolean): string {
  if (group.coverage === "partial") {
    const least = [
      ...(group.sealedPackagesAtLeast !== undefined && !openOnly ? [`${group.sealedPackagesAtLeast} sealed`] : []),
      ...(group.openBottlesAtLeast !== undefined ? [`${group.openBottlesAtLeast} open`] : []),
    ];
    return least.length > 0 ? `at least ${least.join(" and ")}` : "some, but not all of it could be read";
  }
  const parts = [
    ...(group.sealedPackages > 0 && !openOnly ? [`${group.sealedPackages} sealed`] : []),
    ...(group.openBottles > 0 ? [`${group.openBottles} open (${ml(group.openRemainingMl)} left)`] : []),
  ];
  return parts.length > 0 ? parts.join(", ") : "none left";
}

function unseenNote(unseen: StockOnHandOutput["uncountedBottles"]): string | null {
  if (!unseen) return null;
  if (unseen.count === null) return "There may be bottles at places that aren’t covered here.";
  return unseen.count === 1 ? "1 more bottle is at a place that isn’t covered here."
    : `${unseen.count} more bottles are at places that aren’t covered here.`;
}

/** One heading per place, in the order the read returned them. */
function byPlace(groups: readonly StockGroup[]): StockGroup[] {
  const places = new Map<string, StockGroup[]>();
  for (const group of groups) places.set(group.locationId, [...(places.get(group.locationId) ?? []), group]);
  return [...places.values()].flat();
}

function lines(groups: readonly StockGroup[], openOnly: boolean): string[] {
  return groups.flatMap((group, index) => [
    ...(groups[index - 1]?.locationId === group.locationId ? [] : [`${index === 0 ? "" : "\n"}${group.place}`]),
    `- ${group.wine}: ${amounts(group, openOnly)}`,
  ]);
}

/** Builds a grounded answer directly from the returned `stock_on_hand` result. */
export function formatStockAnswer(
  stock: Exclude<StockTurnResult, { status: "none" }>,
  intent: StockIntent,
  entity?: AgentEntity,
): string {
  if (stock.status === "refused") {
    return stock.code === "forbidden" ? "Your account can’t look up stock here. Ask the restaurant’s owner if you need it."
      : "Stock couldn’t be read just now, so there’s nothing to show. Ask again in a moment.";
  }
  if (stock.status === "error") return "Stock couldn’t be read just now, so there’s nothing to show. Ask again in a moment.";

  const { output, truncated } = stock;
  const unseen = unseenNote(output.uncountedBottles);
  const narrowed = intent.openOnly || intent.wineTokens.length > 0 || intent.placeTokens.length > 0 || (intent.isThisRef && entity !== undefined);
  const matched = byPlace(filterStockGroups(output.groups, intent.wineTokens, intent.placeTokens, { entity, isThisRef: intent.isThisRef })
    .filter((group) => !intent.openOnly || (group.coverage === "complete" ? group.openBottles > 0 : group.openBottlesAtLeast !== undefined)));
  const cut = truncated || matched.some((group) => group.coverage === "partial");
  const missing = "This isn’t everything: some records didn’t fit, so don’t read it as a full total.";

  if (matched.length === 0) {
    const asked = [...intent.wineTokens, ...intent.placeTokens].join(" ");
    const none = output.groups.length === 0 ? "There’s no stock on record here."
      : asked ? `Nothing${intent.openOnly ? " open" : ""} on record here matches “${asked}”.`
        : intent.openOnly ? "No bottles are open here." : "Nothing on record here matches that.";
    return [none, ...(unseen ? [unseen] : []), ...(truncated ? ["Some records didn’t fit in this lookup, so there may be more."] : [])].join("\n");
  }

  const totals = output.totalsAtActivePlaces;
  const header = !narrowed && totals && !truncated
    ? [`${totals.sealedPackages} sealed and ${totals.openBottles} open${totals.openBottles > 0 ? `, with ${ml(totals.openRemainingMl)} left in the open ones` : ""}.`, ""] : [];
  // Asked about one wine kept in several places, a person wants the sum first. Only whole reads are added up.
  const whole = matched.flatMap((group) => (group.coverage === "complete" ? [group] : []));
  if (narrowed && !intent.openOnly && !truncated && whole.length > 1 && whole.length === matched.length) {
    const sealed = whole.reduce((sum, group) => sum + group.sealedPackages, 0), open = whole.reduce((sum, group) => sum + group.openBottles, 0);
    header.push(`${[...(sealed > 0 ? [`${sealed} sealed`] : []), ...(open > 0 ? [`${open} open`] : [])].join(" and ") || "None left"} in all.`, "");
  }
  const footer = [...(unseen ? [unseen] : []), ...(cut ? [missing] : [])];

  const render = (shown: readonly StockGroup[]) => {
    const left = matched.length - shown.length;
    const tail = [...(left > 0 ? [`${left} more ${left === 1 ? "line isn’t" : "lines aren’t"} shown. Ask about one wine or place to see it.`] : []), ...footer];
    return [...header, ...lines(shown, intent.openOnly), ...(tail.length > 0 ? ["", ...tail] : [])].join("\n");
  };
  let shown = matched.slice(0, MAX_DISPLAYED_GROUPS);
  while (shown.length > 1 && render(shown).length > MAX_ANSWER_CHARS) shown = shown.slice(0, -1);
  return render(shown).slice(0, MAX_ANSWER_CHARS);
}
