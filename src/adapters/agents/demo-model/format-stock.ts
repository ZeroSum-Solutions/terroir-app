import type { AgentEntity } from "@/domains/agents/context";
import type { StockGroup, StockOnHandOutput } from "@/domains/agents/tools/stock-on-hand";
import type { StockIntent } from "./parse-intent";
import { fitReply, replyLength } from "./fit-reply";
import { foldWords, holdsPlace } from "./follow-up/options";
import { isAuthorizationRefusal, notForYou } from "./lookups/run-lookup";
import { groupName, matchStock, type StockMatch, type StockTurnResult } from "./stock-reader";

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
    return least.length > 0 ? `at least ${least.join(" and ")}` : openOnly ? "not all of it could be read" : "some, but not all of it could be read";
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
    `- ${groupName(group)}: ${amounts(group, openOnly)}`,
  ]);
}

/** The question with its place as it is called here: "Bar Left" when there is one, or else the bar. */
const placedIn = (groups: readonly StockGroup[], { placeShort, ...intent }: StockIntent): StockIntent =>
  (placeShort && !groups.some((group) => holdsPlace(foldWords(group.place), intent.placeTokens)) ? { ...intent, placeTokens: placeShort } : intent);

function matching(groups: readonly StockGroup[], asked: StockIntent, entity?: AgentEntity): StockMatch {
  const intent = placedIn(groups, asked);
  const found = matchStock(groups, intent.wineTokens, intent.placeTokens, { entity, isThisRef: intent.isThisRef });
  return { ...found, groups: found.groups.filter((group) => !intent.openOnly || group.coverage === "partial" || group.openBottles > 0) };
}

const NO_THIS = "No wine is open on this page, so “this” could be any of them. Ask with its name, such as “How many bottles of Nebbiolo are left?”";

/** Whether all of the stock was read and none of it goes by the words that were said. */
export const isNotInStock = (stock: Exclude<StockTurnResult, { status: "none" }>, intent: StockIntent, entity?: AgentEntity): boolean =>
  stock.status === "ok" && !stock.truncated && !stock.output.uncountedBottles && stock.output.groups.length > 0 && matching(stock.output.groups, intent, entity).groups.length === 0;

/** Builds a grounded answer directly from the returned `stock_on_hand` result. */
export function formatStockAnswer(
  stock: Exclude<StockTurnResult, { status: "none" }>,
  said: StockIntent,
  entity?: AgentEntity,
): string {
  if (stock.status === "refused") {
    return stock.code === "forbidden" ? "Your account can’t look up stock here. Ask the restaurant’s owner if you need it."
      : isAuthorizationRefusal(stock.code) ? notForYou("stock")
      : "Stock couldn’t be read just now, so there’s nothing to show. Ask again in a moment.";
  }
  if (stock.status === "error") return "Stock couldn’t be read just now, so there’s nothing to show. Ask again in a moment.";

  const intent = placedIn(stock.output.groups, said);
  const onPage = intent.wineTokens.length === 0 && intent.isThisRef;
  if (onPage && !(entity && /^(?:wine|package|bottle)$/.test(entity.kind))) return NO_THIS;

  const { output, truncated } = stock;
  const unseen = unseenNote(output.uncountedBottles);
  const narrowed = intent.openOnly || intent.wineTokens.length > 0 || intent.placeTokens.length > 0 || (intent.isThisRef && entity !== undefined);
  const { groups: found, close, placeOnly } = matching(output.groups, intent, entity), matched = byPlace(found);
  const partial = matched.some((group) => group.coverage === "partial");
  const totals = output.totalsAtActivePlaces;
  // Totals come back only when every covered place fitted, so with them the one thing left out is what `unseen` already says.
  const unfitted = truncated && !(unseen && totals);
  const missing = "This isn’t everything: some records didn’t fit, so don’t read it as a full total.";

  const asked = [...intent.wineTokens, ...intent.placeTokens].join(" ");
  if (matched.length === 0) {
    // With part of the stock unread, only the part that was read can be called empty.
    const all = !unseen && !truncated;
    const none = output.groups.length === 0 ? (all ? "There’s no stock on record here." : "No stock turned up in the places this could read.")
      : onPage && asked ? `Nothing${intent.openOnly ? " open" : ""} ${all ? "on record" : "this could read"} in “${asked}” is the wine on this page.`
      : asked ? `Nothing${intent.openOnly ? " open" : ""} ${all ? "on record here" : "this could read"} matches “${asked}”.`
        : intent.openOnly ? (all ? "No bottles are open here." : "No open bottles turned up in the places this could read.")
          : `Nothing ${all ? "on record here" : "this could read"} matches that.`;
    return [none, ...(unseen ? [unseen] : []), ...(unfitted ? ["Some records didn’t fit in this lookup, so there may be more."] : [])].join("\n");
  }

  const header = !narrowed && totals && !truncated
    ? [`${totals.sealedPackages} sealed and ${totals.openBottles} open${totals.openBottles > 0 ? `, with ${ml(totals.openRemainingMl)} left in ${totals.openBottles === 1 ? "it" : "them"}` : ""}.`, ""] : [];
  // Asked about one wine kept in several places, a person wants the sum first. Only whole reads are added up.
  const whole = matched.flatMap((group) => (group.coverage === "complete" ? [group] : []));
  if (close) header.push(`Nothing ${!unseen && !truncated ? "on record here" : "this could read"} has exactly the name “${asked}”. The closest:`, "");
  else if (placeOnly) header.push(`“${asked}” is a place here, not a wine. What’s there:`, "");
  else if (narrowed && !intent.openOnly && !truncated && !output.uncountedBottles && whole.length > 1 && whole.length === matched.length) {
    const sealed = whole.reduce((sum, group) => sum + group.sealedPackages, 0), open = whole.reduce((sum, group) => sum + group.openBottles, 0);
    if (sealed + open > 0) header.push(`${[...(sealed > 0 ? [`${sealed} sealed`] : []), ...(open > 0 ? [`${open} open`] : [])].join(" and ")} in all.`, "");
  }
  const footer = [...(unseen ? [unseen] : []), ...(unfitted || partial ? [missing] : [])];

  const render = (shown: readonly StockGroup[]) => {
    const left = matched.length - shown.length;
    const notes = [...(left > 0 ? [`${left} more ${left === 1 ? "line isn’t" : "lines aren’t"} shown. Ask about one wine or place to see it.`] : []), ...footer];
    return { body: [...header, ...lines(shown, intent.openOnly)].join("\n"), notes };
  };
  const length = (reply: ReturnType<typeof render>) => replyLength(reply.body, reply.notes);
  let shown = matched.slice(0, MAX_DISPLAYED_GROUPS);
  while (shown.length > 1 && length(render(shown)) > MAX_ANSWER_CHARS) shown = shown.slice(0, -1);
  const { body, notes } = render(shown);
  return fitReply(body, notes, MAX_ANSWER_CHARS);
}
