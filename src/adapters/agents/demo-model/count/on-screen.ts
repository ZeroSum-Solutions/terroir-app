import type { AgentEntity } from "@/domains/agents/context";
import type { StockGroup } from "@/domains/agents/tools/stock-on-hand";
import type { CountIntentDraft } from "../parse-intent";
import { fieldMatchesTokens, groupMatchesEntity } from "../stock-reader";

/**
 * What "this" can mean. `nothing`: the page shows no bottle or wine. `unread`:
 * it shows one that this stock read doesn't name, so its wine isn't known here.
 */
export type OnScreen = { kind: "nothing" } | { kind: "unread" } | { kind: "wine"; groups: StockGroup[] };

/** All stock of the wine on screen, wherever it is. A bottle stands for its package: the same wine, vintage and size. */
export function onScreen(groups: readonly StockGroup[], entity: AgentEntity | undefined): OnScreen {
  if (!entity || (entity.kind !== "bottle" && entity.kind !== "package" && entity.kind !== "wine")) return { kind: "nothing" };
  const shown = groups.filter((group) => groupMatchesEntity(group, entity));
  if (shown.length === 0) return { kind: "unread" };
  return { kind: "wine", groups: entity.kind === "bottle" ? groups.filter((group) => group.packageId === shown[0].packageId) : shown };
}

/** Why "this" can't be counted. Another wine is never offered in its place. */
export function notOnScreenText(page: Exclude<OnScreen, { kind: "nothing" }>, { unit, wineTokens, placeTokens }: CountIntentDraft): string {
  if (page.kind === "unread") {
    return "The bottle or wine on screen wasn’t found in stock, so no count was prepared. Say the count again with the wine’s name and vintage.";
  }
  const wine = `On screen is ${[...new Set(page.groups.map((group) => group.wine))].join(" or ")}.`;
  if (!page.groups.some((group) => fieldMatchesTokens(group.wine, wineTokens))) {
    return `${wine} The other words you said don’t match it, so no count was prepared. To count another wine, say its name without “this”.`;
  }
  const stock = unit === "sealed" ? "No sealed stock of it" : "No open bottle of it";
  return `${wine} ${stock} is ${placeTokens.length > 0 ? `at a place called “${placeTokens.join(" ")}”` : "on record"}, so no count was prepared. To count another wine, say its name.`;
}
