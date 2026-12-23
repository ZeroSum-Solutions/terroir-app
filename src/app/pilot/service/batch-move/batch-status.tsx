"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { BatchReceipt, BatchRequest } from "@/domains/custody/batch-move";
import { plural } from "../service-words";
import type { BatchCommand, BatchResult } from "./use-batch-command";

function done(receipts: readonly BatchReceipt[], placeName: (id: string) => string): string {
  const [first] = receipts;
  if (first?.kind === "venue_sealed_batch_move") return `${plural(first.movedCount, "bottle")} moved to ${placeName(first.command.destinationPlaceId)}.`;
  const lots = receipts.flatMap(receipt => receipt.kind === "physical_materialize_batch" ? receipt.lots : []);
  const bottles = lots.filter(lot => lot.created).reduce((sum, lot) => sum + lot.bottleCount, 0), before = lots.filter(lot => !lot.created).length;
  return `${plural(bottles, "bottle")} set up from ${plural(lots.length - before, "delivery", "deliveries")}.`
    + (before ? ` ${plural(before, "delivery was", "deliveries were")} already set up.` : "");
}
const STOPPED: Record<BatchRequest["action"], Record<Exclude<BatchResult["kind"], "confirmed" | "uncertain">, string>> = {
  move: {
    review: "Stock here changed after this page loaded, so nothing was moved. Check the new numbers, then try again.",
    rejected: "The move wasn’t accepted, so nothing was moved. A place or a delivery may have changed. Refresh stock, then try again.",
    refused: "Nothing was moved. Your access here may have changed. Reload the page.",
    blocked: "Nothing was sent, because this device couldn’t save the move first. Reload the page, then try again.",
  },
  setup: {
    review: "Stock changed after this page loaded, so these bottles weren’t set up. Refresh stock, then try again.",
    rejected: "These bottles weren’t set up. A delivery may have changed. Refresh stock, then try again.",
    refused: "These bottles weren’t set up. Your access here may have changed. Reload the page.",
    blocked: "These bottles weren’t set up, because this device couldn’t save the request first. Reload the page, then try again.",
  },
};
function unanswered(request: BatchRequest): string {
  return request.action === "move" ? `We couldn’t confirm the move of ${plural(request.command.quantity, "bottle")}. It may already be recorded. Checking again never moves them twice.`
    : `We couldn’t confirm that ${plural(request.command.lotIds.length, "delivery was", "deliveries were")} set up. It may already be recorded. Checking again never sets them up twice.`;
}

/** What happened to the last batch, and the only way on from one whose answer never arrived. */
export function BatchStatus({ action, command, placeName = () => "the new place", onRetry, disabled = false }: {
  action: BatchRequest["action"]; command: BatchCommand; placeName?: (id: string) => string; onRetry?: () => void; disabled?: boolean;
}) {
  const { pending, result, busy } = command;
  const replayed = result?.receipts.some(receipt => receipt.replayed);
  const stopped = result && result.kind !== "confirmed" && result.kind !== "uncertain" ? STOPPED[action][result.kind] : null;
  return <div role="status" className="min-w-0 break-words text-control">
    {result?.receipts.length ? <p className="font-medium">{done(result.receipts, placeName)}{replayed ? " It was already recorded, so it wasn’t recorded twice." : ""}</p> : null}
    {stopped ? <p className="text-risk-ink">{stopped}</p> : null}
    {command.unreadable ? <p className="text-risk-ink">This device can’t read what was sent before, so nothing new can be sent. Reload the page.</p> : null}
    {pending && !busy ? <div className="rounded-card border border-rule p-sm"><p className="text-risk-ink">{unanswered(pending)}</p>
      <PressButton className="mt-sm" disabled={disabled} onClick={onRetry ?? (() => void command.retry())}>Check again</PressButton></div> : null}
  </div>;
}
