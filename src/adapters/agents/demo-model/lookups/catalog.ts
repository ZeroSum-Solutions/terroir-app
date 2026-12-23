import type { ModelInput, ModelStep } from "@/domains/agents/model";
import type { CatalogSearchOutput } from "@/domains/agents/tools/catalog-search";
import { fitEntries, fitReply } from "../fit-reply";
import { wineWithKind } from "../follow-up/options";
import { CATALOG_TOOL_NAME, catalogDataSchema, PLURAL_KIND } from "../receiving/receiving-handler";
import { fitsName } from "../receiving/same-name";
import type { CatalogRequest } from "./parse-lookup";
import { MAX_LOOKUP_REPLY_CHARS, runLookup, say } from "./run-lookup";

const MAX_WINES = 12;
const label = (wine: CatalogSearchOutput["wines"][number]) => wineWithKind(wine.wine, wine.packageKind);

function answer(data: CatalogSearchOutput, truncated: boolean, { details }: CatalogRequest, canReceive: boolean): string {
  const kind = details.packageKind === undefined ? undefined : details.wineQuery ? `${PLURAL_KIND[details.packageKind]} of` : PLURAL_KIND[details.packageKind];
  const asked = [kind, details.wineQuery, details.vintage, details.volumeMl === undefined ? undefined : `${details.volumeMl} ml`].filter(Boolean).join(" ");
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
  // A yes needs the list to hold what was asked. A near miss is shown as one.
  const agrees = (wine: CatalogSearchOutput["wines"][number]) => (details.vintage === undefined || wine.vintage === details.vintage)
    && (details.volumeMl === undefined || wine.volumeMl === details.volumeMl) && (details.packageKind === undefined || wine.packageKind === details.packageKind);
  const exact = data.wines.filter((wine) => agrees(wine) && (data.match === "all" || !details.wineQuery || fitsName(wine.wine, details.wineQuery)));
  const wines = exact.length > 0 ? exact : data.wines;
  if (exact.length === 1 && !cut) {
    const how = canReceive ? [`When it arrives, say “Receive 6 ${PLURAL_KIND[wines[0].packageKind] ?? "bottles"} of” and its name, with your own number.`] : access;
    return fitReply(`Yes. ${label(wines[0])} is on your wine list, so it can be received.`, how, MAX_LOOKUP_REPLY_CHARS);
  }
  const header = exact.length === 0 && cut ? `${partly} exactly. The closest there:`
    : exact.length === 0 ? `Nothing on your wine list matches “${asked}” exactly. The closest:`
    : !asked ? "These are on your wine list, so they can be received:" : `Yes. These on your wine list match “${asked}”:`;
  return fitEntries(header, wines.map((wine) => `- ${label(wine)}`), (left) => `${left} more ${left === 1 ? "isn’t" : "aren’t"} shown. Ask with more of the name to see ${left === 1 ? "it" : "them"}.`,
    [...(unread > 0 ? [`${unread} more on your list ${unread === 1 ? "wasn’t" : "weren’t"} read for this answer.`] : []), ...(exact.length > 0 ? access : [])], MAX_WINES, MAX_LOOKUP_REPLY_CHARS);
}

/** Says whether a wine can be received. It only looks: nothing is prepared, whatever amount was named. */
export function handleCatalogStep(input: ModelInput, request: CatalogRequest): ModelStep {
  if (request.unnamed) return say("Say the wine’s name, such as “Can we receive Nebbiolo?”.");
  const { wineQuery, oddSize, ...fields } = request.details;
  if (oddSize !== undefined) return say(`No wine comes in a size of “${oddSize}”, so it can’t be received. Ask again with the right size.`);
  return runLookup(input, {
    tool: CATALOG_TOOL_NAME, callId: "guided-list-1", data: catalogDataSchema, toolInput: { ...(wineQuery ? { query: wineQuery } : {}), ...fields }, what: "your wine list",
    answer: (data, truncated) => answer(data, truncated, request, input.context.actor.capabilities.includes("can_receive")),
  });
}
