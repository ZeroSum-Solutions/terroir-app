import type { AgentEntity } from "@/domains/agents/context";
import type { StockGroup, StockOnHandOutput } from "@/domains/agents/tools/stock-on-hand";
import type { StockIntent } from "./parse-intent";
import { fitReply, replyLength } from "./fit-reply";
import { isAuthorizationRefusal, notForYou } from "./lookups/run-lookup";
import { findSaid, type Found } from "./said/ask";
import { tokensIn } from "./said/tokens";
import { groupMatchesEntity, groupName, groupOption, type StockTurnResult } from "./stock-reader";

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

/** Words a question about stock is made of. "Left" isn't one: it may end a name. */
const ASKS = new Set(("and so ok okay but also hey hi hello no just how many much what whats which who show me us list tell about check is are was there here do does we i you have has had got get any all anything everything stock inventory "
  + "lot lots package packages sitting stored currently still current this that these those selected open opened sealed unopened closed a an for exact count amount number total").split(" "));
/** What asks how much there is, once, after the name: "Turn Left are left" still holds "Turn Left". */
const REMAINS = /\s+(?:(?:are|is|do\s+(?:we|i)(?:\s+(?:still|currently))?\s+have|have\s+(?:we|i)\s+got|we\s+have)(?:\s+(?:there|still|currently|now|left|remaining|remains?|open))*|left|remaining|remains?)(?=\s*(?:[?.!,]*$|(?:in|at|on|of|right|today|tonight|this|now|here)\b))/gi;

function matching(groups: readonly StockGroup[], { rawQuery, isThisRef, openOnly }: StockIntent, entity?: AgentEntity): Found<StockGroup> {
  const find = (text: string, rows = groups) => findSaid(tokensIn(text), rows, groupOption, ASKS);
  const asked = rawQuery.replace(REMAINS, " "), whole = find(rawQuery), named = whole.phrase !== "" && whole.rows.length > 0 && !whole.isClose ? whole : find(asked);
  // "This wine in the bar" is the wine on the page first, and the bar second. With another wine named, "this" adds nothing.
  const onPage = isThisRef && entity ? find(asked, groups.filter((group) => groupMatchesEntity(group, entity))) : null;
  const found = onPage && (onPage.rows.length > 0 || named.phrase === "" || named.isPlaceOnly || SAYS_ONLY_PLACE.test(named.phrase)) ? onPage : named;
  return { ...found, rows: found.rows.filter((group) => !openOnly || group.coverage === "partial" || group.openBottles > 0) };
}
/** "In the garage": a place and no wine. */
const SAYS_ONLY_PLACE = /^(?:in|at|on|from)\s/i;

/** "How much of this is left in the bar?" asks only for the wine on the page. */
export function namesNoWine(text: string): boolean {
  const { phrase } = findSaid(tokensIn(text.replace(REMAINS, " ")), [], groupOption, ASKS);
  return phrase === "" || SAYS_ONLY_PLACE.test(phrase);
}

const NO_THIS = "No wine is open on this page, so “this” could be any of them. Ask with its name, such as “How many bottles of Nebbiolo are left?”";

/** Whether all of the stock was read and none of it goes by the words that were said. */
export const isNotInStock = (stock: Exclude<StockTurnResult, { status: "none" }>, intent: StockIntent, entity?: AgentEntity): boolean =>
  stock.status === "ok" && !stock.truncated && !stock.output.uncountedBottles && stock.output.groups.length > 0 && matching(stock.output.groups, intent, entity).rows.length === 0;

/** Builds a grounded answer directly from the returned `stock_on_hand` result. */
export function formatStockAnswer(
  stock: Exclude<StockTurnResult, { status: "none" }>,
  intent: StockIntent,
  entity?: AgentEntity,
): string {
  if (stock.status === "refused") {
    return stock.code === "forbidden" ? "Your account can’t look up stock here. Ask the restaurant’s owner if you need it."
      : isAuthorizationRefusal(stock.code) ? notForYou("stock")
      : "Stock couldn’t be read just now, so there’s nothing to show. Ask again in a moment.";
  }
  if (stock.status === "error") return "Stock couldn’t be read just now, so there’s nothing to show. Ask again in a moment.";

  const { output, truncated } = stock, { rows: found, phrase, isClose, isPlaceOnly, misfit, closest } = matching(output.groups, intent, entity), matched = byPlace(found);
  const onPage = intent.isThisRef && (phrase === "" || SAYS_ONLY_PLACE.test(phrase));
  if (onPage && !(entity && /^(?:wine|package|bottle)$/.test(entity.kind))) return NO_THIS;

  const unseen = unseenNote(output.uncountedBottles);
  const partial = matched.some((group) => group.coverage === "partial");
  const totals = output.totalsAtActivePlaces;
  // Totals come back only when every covered place fitted, so with them the one thing left out is what `unseen` already says.
  const unfitted = truncated && !(unseen && totals);
  const missing = "This isn’t everything: some records didn’t fit, so don’t read it as a full total.";

  if (matched.length === 0) {
    // With part of the stock unread, only the part that was read can be called empty.
    const all = !unseen && !truncated;
    const none = output.groups.length === 0 ? (all ? "There’s no stock on record here." : "No stock turned up in the places this could read.")
      : onPage && phrase ? `Nothing${intent.openOnly ? " open" : ""} ${all ? "on record" : "this could read"} “${phrase}” is the wine on this page.`
      : phrase ? `Nothing${intent.openOnly ? " open" : ""} ${all ? "on record here" : "this could read"} matches “${phrase}”.${misfit}${closest}`
        : intent.openOnly ? (all ? "No bottles are open here." : "No open bottles turned up in the places this could read.")
          : `Nothing ${all ? "on record here" : "this could read"} matches that.`;
    return [none, ...(unseen ? [unseen] : []), ...(unfitted ? ["Some records didn’t fit in this lookup, so there may be more."] : [])].join("\n");
  }

  // One wine in one size adds up, once all of it was read. Different ones never do: each has its own line.
  const whole = matched.flatMap((group) => (group.coverage === "complete" ? [group] : [])), header: string[] = [];
  if (isClose) header.push(`Nothing ${!unseen && !truncated ? "on record here" : "this could read"} has exactly the name “${phrase}”. The closest:`, "");
  else if (isPlaceOnly) header.push(`“${phrase}” is a place here, not a wine. What’s there:`, "");
  else if (!intent.openOnly && !truncated && !output.uncountedBottles && whole.length > 1 && whole.length === matched.length && new Set(whole.map((group) => group.packageId)).size === 1) {
    const sealed = whole.reduce((sum, group) => sum + group.sealedPackages, 0), open = whole.reduce((sum, group) => sum + group.openBottles, 0);
    if (sealed + open > 0) header.push(`${groupName(whole[0])}: ${[...(sealed > 0 ? [`${sealed} sealed`] : []), ...(open > 0 ? [`${open} open`] : [])].join(" and ")} in all.`, "");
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
