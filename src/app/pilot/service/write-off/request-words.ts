import type { PhysicalRequest } from "@/domains/custody/physical-request";
import type { SentMark } from "@/domains/custody/service-sent";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { shortRef } from "../service-words";
import { WRITE_OFF_WORD } from "../losses/reason-words";
import { markWords } from "./write-off-words";

/** Names one bottle in a sentence: "Rosé, bottle 00a1b2". A bottle that isn't loaded is still told apart. */
export function bottleNamer(bottles: StockWorkspace["bottles"], refText: (id: string) => string) {
  return (id: string) => `${bottles.find(row => row.bottle.bottleId === id)?.identity.wineName ?? "a bottle not listed right now"}, bottle ${refText(id)}`;
}
const quoted = (note: string | null | undefined) => note?.trim() ? `: ${note.trim()}` : "";

/** Exactly what one request does, for deciding whether to send it again or discard it. Read from the request, never from a form. */
export function requestWords(request: PhysicalRequest, data: StockWorkspace, refText: (id: string) => string, mark?: SentMark): string {
  const name = bottleNamer(data.bottles, refText);
  if (request.action === "materialize") {
    const { lotId } = request.command, lot = data.lots.find(row => row.lotId === lotId);
    return `Set up the bottles of ${lot ? `${lot.identity.wineName}${lot.locationLabel ? ` at ${lot.locationLabel}` : ""}` : "a wine not listed right now"}, delivery ${shortRef(lotId)}`;
  }
  if (request.action === "comp") return `Mark the ${request.command.amountMl} ml pour from ${name(request.command.bottleId)} as on the house (${markWords(request.command)}), entry ${shortRef(request.command.pourEventId)} in its history`;
  if (request.action !== "service" && request.action !== "write_off") return "";
  const { command } = request, bottle = name(command.bottleId);
  switch (command.kind) {
    case "pour": return `Pour ${command.amountMl} ml from ${bottle}${mark ? `, on the house (${markWords(mark)})` : ""}`;
    case "waste": return `Waste ${command.amountMl} ml of ${bottle}${quoted(command.reason)}`;
    case "open": return `Open ${bottle}`;
    case "close": return `Close the empty ${bottle}`;
    case "write_off": return `Take all ${command.expectedRemainingMl} ml of ${bottle} out of stock, ${WRITE_OFF_WORD[command.reason].toLowerCase()}${quoted(command.note)}`;
    case "sell_bottle": return `Whole bottle sold: ${bottle}, ${command.expectedRemainingMl} ml`;
    case "undo": return `Undo the entry sent as ${shortRef(command.reversalOfOperationKey)}: put ${command.restoreMl} ml back in ${bottle}${"restoreStatus" in command ? ` and list it as ${command.restoreStatus} again` : ""}`;
  }
}
