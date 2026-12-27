import { z } from "zod";

import type { ModelInput, ModelStep } from "@/domains/agents/model";
import { fitEntries, fitReply, replyLength } from "../fit-reply";
import { fieldMatchesTokens } from "../stock-reader";
import { namedVenueTime } from "../venue-time";
import type { DeliveriesRequest } from "./parse-lookup";
import { MAX_LOOKUP_REPLY_CHARS, runLookup } from "./run-lookup";

const MAX_DELIVERIES = 15;
const count = z.number().int().min(0);
const receivingDataSchema = z.object({
  receipts: z.array(z.object({
    receivedAt: z.string(),
    reversed: z.boolean(),
    lines: z.array(z.object({ wine: z.string(), packageCount: count })),
    /** Left out when some lines of this delivery are not shown. */
    packagesReceived: count.optional(),
  })),
  totals: z.object({ receipts: count, packagesReceived: count, reversedReceipts: count }).optional(),
});
type Receiving = z.infer<typeof receivingDataSchema>;

function answer(data: Receiving, truncated: boolean, request: DeliveriesRequest, timeZone: string, limit = MAX_LOOKUP_REPLY_CHARS): string {
  const { period, wineTokens } = request;
  // Costs aren't shown here, so a read cut only in its costs is still every delivery: totals come back only then.
  const whole = data.totals !== undefined || (data.receipts.length === 0 && !truncated);
  const cut = whole ? [] : ["This isn’t everything: some records didn’t fit, so don’t read it as a full total."];
  const receipts = data.receipts.flatMap((receipt) => {
    const lines = receipt.lines.filter((line) => fieldMatchesTokens(line.wine, wineTokens));
    return lines.length > 0 || (wineTokens.length === 0 && receipt.packagesReceived === undefined) ? [{ ...receipt, lines }] : [];
  });
  if (receipts.length === 0 && wineTokens.length > 0 && data.receipts.length > 0) {
    // A word that names no wine must not hide what did arrive, so the rest is shown under what was not found.
    const missed = `No delivery ${whole ? "on record" : "this could read"} ${period} matches “${wineTokens.join(" ")}”. Here is what did arrive.`;
    return `${missed}\n\n${answer(data, truncated, { ...request, wineTokens: [] }, timeZone, limit - replyLength(missed, []) - 2)}`;
  }
  if (receipts.length === 0) {
    const none = whole ? `No deliveries were recorded ${period}.` : `No deliveries turned up ${period} in what this could read.`;
    return fitReply(none, cut, limit);
  }
  const kept = receipts.filter((receipt) => !receipt.reversed);
  const total = kept.flatMap((receipt) => receipt.lines).reduce((sum, line) => sum + line.packageCount, 0);
  const deliveries = `${kept.length} ${kept.length === 1 ? "delivery" : "deliveries"}`;
  const wine = wineTokens.length > 0 ? ` of “${wineTokens.join(" ")}”` : "";
  const header = !whole ? `Deliveries${wine} ${period}, newest first:`
    : kept.length === 0 ? `Every delivery${wine} ${period} was taken back:`
      : `${deliveries}${wine} ${period}, with ${total.toLocaleString("en-US")} received in all.`;
  const entries = receipts.map((receipt) => [
    `\n${namedVenueTime(receipt.receivedAt, timeZone)}${receipt.reversed ? " (taken back, not in the total)" : ""}`,
    ...receipt.lines.map((line) => `- ${line.wine}: ${line.packageCount.toLocaleString("en-US")}`),
    ...(receipt.packagesReceived === undefined ? ["- More on this delivery that didn’t fit"] : []),
  ].join("\n"));
  return fitEntries(header, entries, (left) => `${left} older ${left === 1 ? "delivery isn’t" : "deliveries aren’t"} shown.`, cut, MAX_DELIVERIES, limit);
}

export function handleDeliveriesStep(input: ModelInput, request: DeliveriesRequest): ModelStep {
  return runLookup(input, {
    tool: "receiving_recent", callId: "guided-deliveries-1", data: receivingDataSchema, toolInput: { days: request.days }, what: "deliveries",
    answer: (data, truncated) => answer(data, truncated, request, input.context.place.timezone),
  });
}
