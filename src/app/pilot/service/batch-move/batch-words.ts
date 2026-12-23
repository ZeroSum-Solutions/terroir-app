import type { BatchRequest } from "@/domains/custody/batch-move";
import { plural } from "../service-words";
import type { BatchResult } from "./use-batch-command";
import type { OtherWork } from "./other-work";

const setupLots = (requests: readonly BatchRequest[]) => requests.reduce((sum, request) => sum + (request.action === "setup" ? request.command.lotIds.length : 0), 0);
/** What the server confirmed. */
export function doneWords({ receipts }: BatchResult, placeName: (id: string) => string): string {
  const [first] = receipts;
  if (first?.kind === "venue_sealed_batch_move") return `${plural(first.movedCount, "bottle")} moved to ${placeName(first.command.destinationPlaceId)}.`;
  const lots = receipts.flatMap(receipt => receipt.kind === "physical_materialize_batch" ? receipt.lots : []);
  const bottles = lots.filter(lot => lot.created).reduce((sum, lot) => sum + lot.bottleCount, 0), before = lots.filter(lot => !lot.created).length;
  return `${plural(bottles, "bottle")} set up from ${plural(lots.length - before, "delivery", "deliveries")}.`
    + (before ? ` ${plural(before, "delivery was", "deliveries were")} already set up.` : "");
}
/** Deliveries go out in requests of up to 50, each recorded on its own. Says only what is known about each when it stopped part way. */
export function partialWords({ kind, requests, receipts }: BatchResult): string | null {
  const all = setupLots(requests), ready = setupLots(requests.slice(0, receipts.length));
  if (kind === "confirmed" || requests.length < 2 || ready === all) return null;
  const stopped = setupLots(requests.slice(receipts.length, receipts.length + 1)), left = all - ready - stopped;
  const were = (count: number) => count === 1 ? "wasn’t" : "weren’t";
  const parts = kind === "overtaken" ? [`${stopped} ${stopped === 1 ? "was" : "were"} dealt with in another tab`, left ? `${left} ${were(left)} sent` : ""]
    : kind === "uncertain" || kind === "waiting" ? [`${stopped} ${stopped === 1 ? "is" : "are"} waiting for an answer`, left ? `${left} ${were(left)} sent` : ""]
    : ["review", "rejected", "refused"].includes(kind) ? [`${stopped} ${were(stopped)} accepted`, left ? `${left} ${were(left)} sent` : ""] : [`${stopped + left} ${were(stopped + left)} sent`];
  return `${ready} of ${all} deliveries are confirmed as set up. ${parts.filter(Boolean).join(" and ")}.`;
}
/** Shown before the press: each step is recorded on its own, so a person knows it can stop part way. */
export const stepsWords = (steps: number): string | null => steps > 1 ? `This takes ${steps} separate steps, one after the other. If one stops, the steps before it stay recorded.` : null;

const OTHER: Record<OtherWork, string> = {
  batch: "another set-up or move of several bottles of this wine still has no answer. Check that one first",
  service: "a bottle entry on this device still has no answer. Check it at the top of Service first",
  count: "a count on this device is still waiting for an answer. Check it in Count first",
  places: "a place change on this device still has no answer. Check it under “Places” in Service first",
};
/** Why nothing went out. The same for both kinds. */
function unsent({ kind, other, receipts }: BatchResult): string | null {
  const fresh = receipts.length ? "Nothing more was sent" : "Nothing new was sent", nothing = receipts.length ? "Nothing more was sent" : "Nothing was sent";
  switch (kind) {
    case "other": return `${fresh}, because ${OTHER[other ?? "batch"]}.`;
    case "earlier": return `${fresh}, because an earlier request, maybe from another tab, still has no answer.`;
    case "busy": return `${nothing}, because another tab is sending something. Try again in a moment.`;
    case "sending": return "This request is being sent right now, maybe from another tab, so it wasn’t sent again. Check again in a moment.";
    case "unsupported": return `${nothing}. This browser can’t stop two tabs from sending at once, so several bottles can’t be changed together here. Update the browser or use another one.`;
    case "blocked": return `${nothing}, because this device couldn’t save the request first. Reload the page, then try again.`;
    case "paused": return `${nothing}, because your access was being checked again. Refresh stock, then try again.`;
    default: return null;
  }
}
export function stoppedWords(action: BatchRequest["action"], result: BatchResult): string | null {
  const { kind, receipts, repeat, why } = result, move = action === "move";
  if (kind === "confirmed" || kind === "uncertain") return null;
  if (kind === "cleared") return "Cleared from this device. That changed nothing in stock.";
  if (kind === "not-cleared") return "This device couldn’t clear it. Reload the page, then try again.";
  if (kind === "changed") return "What this device keeps changed after you looked, so nothing was cleared. Look again first.";
  if (kind === "clear-busy") return "Another tab is sending something, so nothing was cleared. Try again in a moment.";
  if (kind === "waiting") return "An answer came, but another tab is sending something, so it couldn’t be saved here. Check again in a moment.";
  if (kind === "overtaken") return `Another tab got the answer for this request, or cleared it, while this one was waiting. Look at the stock${move ? " at both places before moving bottles again" : " before setting up more"}.`;
  if (kind === "elsewhere") return `The request that was waiting here is no longer on this device: another tab got its answer or cleared it. Nothing was sent from here. Look at the stock${move ? " at both places before moving bottles again" : " before setting up more"}.`;
  const none = unsent(result);
  if (none) return none;
  if (kind === "refused" && repeat) return why === "signed-out" ? "You’re signed out, so we couldn’t check it. Sign in, then check again."
    : why === "denied" ? `We couldn’t check it: the server says your access to ${move ? "move bottles" : "set up bottles"} here was removed.` : "We couldn’t check it: the server didn’t accept the request.";
  if (repeat) return move ? "This check moved nothing. The first try could still arrive, so look at the stock at both places before you move bottles again."
    : "This check set nothing up. The first try could still arrive, so refresh stock and look at these deliveries before you set them up again.";
  if (move) return kind === "review" ? "Stock here changed after this page loaded, so nothing was moved. Check the new numbers, then try again."
    : kind === "rejected" ? "The move wasn’t accepted, so nothing was moved. A place or a delivery may have changed. Refresh stock, then try again."
      : `Nothing was moved: ${why === "signed-out" ? "you’re signed out. Sign in, then try again." : why === "denied" ? "the server says you don’t have access to move bottles here any more." : "the server didn’t accept the request. Reload the page, then try again."}`;
  // Only about this request: someone else may have set these deliveries up.
  const it = receipts.length ? "the last request" : "this request", cap = `T${it.slice(1)}`;
  return kind === "review" ? `Stock changed after this page loaded, so ${it} set nothing up. Refresh stock, then try again.`
    : kind === "rejected" ? `${cap} set nothing up. A delivery may have changed. Refresh stock, then try again.`
      : `${cap} set nothing up: ${why === "signed-out" ? "you’re signed out. Sign in, then try again." : why === "denied" ? "the server says you don’t have access to set up bottles here any more." : "the server didn’t accept the request. Reload the page, then try again."}`;
}
export function unansweredWords(request: BatchRequest): string {
  if (request.action === "move") return `We couldn’t confirm the move of ${plural(request.command.quantity, "bottle")}. It may already be recorded. Checking again never moves them twice.`;
  const one = request.command.lotIds.length === 1;
  return `We couldn’t confirm that ${plural(request.command.lotIds.length, "delivery was", "deliveries were")} set up, so ${one ? "it’s" : "they’re"} waiting for an answer. ${one ? "It" : "They"} may already be set up. Checking again never sets ${one ? "it" : "them"} up twice.`;
}
