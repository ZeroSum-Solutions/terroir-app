import type { ModelInput, ModelStep } from "@/domains/agents/model";
import type { CatalogSearchOutput } from "@/domains/agents/tools/catalog-search";
import { fitEntries, fitReply } from "../fit-reply";
import { parseOption, wineWithKind } from "../follow-up/options";
import { CATALOG_TOOL_NAME, catalogDataSchema, catalogSearchInput, PLURAL_KIND } from "../receiving/receiving-handler";
import { findSaid } from "../said/ask";
import { unitOf } from "../said/tokens";
import type { CatalogRequest } from "./parse-lookup";
import { MAX_LOOKUP_REPLY_CHARS, runLookup, say } from "./run-lookup";

const MAX_WINES = 12;
const ASKS: ReadonlySet<string> = new Set(["some", "any", "more", "all", "to", "for", "today", "another"]);
const label = (wine: CatalogSearchOutput["wines"][number]) => wineWithKind(wine.wine, wine.packageKind);

function answer(data: CatalogSearchOutput, truncated: boolean, { said, amount }: CatalogRequest, canReceive: boolean): string {
  const { rows: exact, isClose, phrase, misfit } = findSaid(said, data.wines, (wine) => parseOption(label(wine)), ASKS, amount), asked = phrase || said.map(({ raw }) => raw).join(" ").replace(/[\s?]+$/, "");
  const access = canReceive ? [] : ["Receiving is not assigned to you here, so someone else would need to record it."];
  const unread = data.matched - data.wines.length;
  // A no is about the whole list, so it takes the whole list.
  const cut = truncated || unread > 0;
  const partly = `Nothing in the part of your list this could read matches${asked ? ` “${asked}”` : " that"}`;
  if (data.wines.length === 0 && cut) return `${partly}. Ask with more of the name to look again.`;
  if (data.wines.length === 0) {
    return data.approvedPackages === 0 ? "Your wine list is empty, so nothing can be received yet. Add the wine to your list first."
      : `Not yet. Nothing on your wine list matches${asked ? ` “${asked}”` : " that"}. Add the wine to your list first.`;
  }
  // A yes needs the list to hold all that was asked. A near miss is shown as one.
  const isExact = exact.length > 0 && !isClose, wines = isExact ? exact : data.wines;
  if (isExact && exact.length === 1 && !cut) {
    const how = canReceive ? [`When it arrives, say “Receive 6 ${PLURAL_KIND[wines[0].packageKind] ?? "bottles"} of” and its name, with your own number.`] : access;
    return fitReply(`Yes. ${label(wines[0])} is on your wine list, so it can be received.`, how, MAX_LOOKUP_REPLY_CHARS);
  }
  const header = !isExact && cut ? `${partly} exactly.${misfit} The closest there:`
    : !isExact ? `Nothing on your wine list matches “${asked}” exactly.${misfit} The closest:`
    : !asked ? "These are on your wine list, so they can be received:" : `Yes. These on your wine list match “${asked}”:`;
  return fitEntries(header, wines.map((wine) => `- ${label(wine)}`), (left) => `${left} more ${left === 1 ? "isn’t" : "aren’t"} shown. Ask with more of the name to see ${left === 1 ? "it" : "them"}.`,
    [...(unread > 0 ? [`${unread} more on your list ${unread === 1 ? "wasn’t" : "weren’t"} read for this answer.`] : []), ...(isExact ? access : [])], MAX_WINES, MAX_LOOKUP_REPLY_CHARS);
}

/** Says whether a wine can be received. It only looks: nothing is prepared, whatever amount was named. */
export function handleCatalogStep(input: ModelInput, request: CatalogRequest): ModelStep {
  if (request.unnamed) return say("Say the wine’s name, such as “Can we receive Nebbiolo?”.");
  const kind = request.said.map(({ text }) => unitOf(text)).find((unit) => unit === "bottle" || unit === "can" || unit === "keg" || unit === "bag_in_box");
  return runLookup(input, {
    tool: CATALOG_TOOL_NAME, callId: "guided-list-1", data: catalogDataSchema, toolInput: { ...catalogSearchInput(request.said), ...(kind ? { packageKind: kind } : {}) }, what: "your wine list",
    answer: (data, truncated) => answer(data, truncated, request, input.context.actor.capabilities.includes("can_receive")),
  });
}
