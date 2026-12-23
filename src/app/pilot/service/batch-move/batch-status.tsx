"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { BatchRequest } from "@/domains/custody/batch-move";
import { plural } from "../service-words";
import type { BatchCommand, BatchResult } from "./use-batch-command";

const setupLots = (requests: readonly BatchRequest[]) => requests.reduce((sum, request) => sum + (request.action === "setup" ? request.command.lotIds.length : 0), 0);
function done({ receipts }: BatchResult, placeName: (id: string) => string): string {
  const [first] = receipts;
  if (first?.kind === "venue_sealed_batch_move") return `${plural(first.movedCount, "bottle")} moved to ${placeName(first.command.destinationPlaceId)}.`;
  const lots = receipts.flatMap(receipt => receipt.kind === "physical_materialize_batch" ? receipt.lots : []);
  const bottles = lots.filter(lot => lot.created).reduce((sum, lot) => sum + lot.bottleCount, 0), before = lots.filter(lot => !lot.created).length;
  return `${plural(bottles, "bottle")} set up from ${plural(lots.length - before, "delivery", "deliveries")}.`
    + (before ? ` ${plural(before, "delivery was", "deliveries were")} already set up.` : "");
}
/** Deliveries go out in requests of up to 50, and each is recorded on its own: says how far it got when it stopped part way. */
function partial({ kind, requests, receipts }: BatchResult): string | null {
  const all = setupLots(requests), ready = setupLots(requests.slice(0, receipts.length));
  if (kind === "confirmed" || requests.length < 2 || ready === all) return null;
  const waiting = kind === "uncertain" ? setupLots(requests.slice(receipts.length, receipts.length + 1)) : 0, rest = all - ready - waiting;
  const left = rest ? `${rest} ${rest === 1 ? "isn’t" : "aren’t"}` : "";
  return `${ready} of ${all} deliveries are set up. ${waiting ? `${waiting} ${waiting === 1 ? "is" : "are"} waiting for confirmation${left ? ` and ${left} set up` : ""}` : left}.`;
}
type Stopped = Exclude<BatchResult["kind"], "confirmed" | "uncertain" | "other">;
const MOVE_STOPPED: Record<Stopped, string> = {
  review: "Stock here changed after this page loaded, so nothing was moved. Check the new numbers, then try again.",
  rejected: "The move wasn’t accepted, so nothing was moved. A place or a delivery may have changed. Refresh stock, then try again.",
  refused: "Nothing was moved. Your access here may have changed. Reload the page.",
  blocked: "Nothing was sent, because this device couldn’t save the move first. Reload the page, then try again.",
  paused: "Nothing was moved, because your access was being checked again. Try again.",
};
const setupStopped = (kind: Stopped, some: boolean): string => {
  const these = some ? "The rest" : "These bottles";
  return {
    review: `Stock changed after this page loaded. ${these} weren’t set up. Refresh stock, then try again.`,
    rejected: `${these} weren’t set up. A delivery may have changed. Refresh stock, then try again.`,
    refused: `${these} weren’t set up. Your access here may have changed. Reload the page.`,
    blocked: `${these} weren’t set up, because this device couldn’t save the request first. Reload the page, then try again.`,
    paused: `${these} weren’t set up, because your access was being checked again. Refresh stock, then try again.`,
  }[kind];
};
function stopped(action: BatchRequest["action"], { kind, receipts }: BatchResult, pending: BatchRequest | null): string | null {
  if (kind === "confirmed" || kind === "uncertain") return null;
  if (kind === "other") return "Nothing new was sent, because another entry on this device, maybe from another tab, still has no answer. Check it in Service first.";
  if (kind === "blocked" && pending) return "Nothing new was sent, because an earlier request, maybe from another tab, still has no answer.";
  return action === "move" ? MOVE_STOPPED[kind] : setupStopped(kind, receipts.length > 0);
}
function unanswered(request: BatchRequest): string {
  if (request.action === "move") return `We couldn’t confirm the move of ${plural(request.command.quantity, "bottle")}. It may already be recorded. Checking again never moves them twice.`;
  const one = request.command.lotIds.length === 1;
  return `We couldn’t confirm that ${plural(request.command.lotIds.length, "delivery was", "deliveries were")} set up, so ${one ? "it’s" : "they’re"} waiting for confirmation. ${one ? "It" : "They"} may already be set up. Checking again never sets ${one ? "it" : "them"} up twice.`;
}

/** What happened to the last batch, and the only way on from one whose answer never arrived. That one can be checked at any time. */
export function BatchStatus({ action, command, placeName = () => "the new place", onRetry }: {
  action: BatchRequest["action"]; command: BatchCommand; placeName?: (id: string) => string; onRetry?: () => void;
}) {
  const { pending, result, busy } = command;
  const replayed = result?.receipts.some(receipt => receipt.replayed);
  const some = result && action === "setup" ? partial(result) : null, stop = result ? stopped(action, result, pending) : null;
  return <div role="status" className="min-w-0 break-words text-control">
    {result?.receipts.length ? <p className="font-medium">{done(result, placeName)}{replayed ? " It was already recorded, so it wasn’t recorded twice." : ""}</p> : null}
    {some ? <p className="font-medium">{some}</p> : null}
    {stop ? <p className="text-risk-ink">{stop}</p> : null}
    {command.unreadable ? <p className="text-risk-ink">This device can’t read what was sent before, so nothing new can be sent. Reload the page.</p> : null}
    {pending && !busy ? <div className="rounded-card border border-rule p-sm"><p className="text-risk-ink">{unanswered(pending)}</p>
      <PressButton className="mt-sm" onClick={onRetry ?? (() => void command.retry())}>Check again</PressButton></div> : null}
  </div>;
}
