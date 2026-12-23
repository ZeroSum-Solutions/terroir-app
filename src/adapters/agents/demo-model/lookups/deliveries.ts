import { z } from "zod";

import type { ModelInput, ModelStep } from "@/domains/agents/model";
import { fitEntries, fitReply, replyLength } from "../fit-reply";
import { foldWords } from "../follow-up/options";
import { fitsName, isMisplaced } from "../receiving/same-name";
import { namedVenueTime } from "../venue-time";
import { calendarRange, holdsWholeDay, venueDate } from "./calendar";
import type { DeliveriesRequest } from "./parse-lookup";
import { MAX_LOOKUP_REPLY_CHARS, runLookup } from "./run-lookup";

const MAX_DELIVERIES = 15;
const count = z.number().int().min(0);
const receivingDataSchema = z.object({
  asOf: z.string(),
  since: z.string(),
  receipts: z.array(z.object({
    receivedAt: z.string(),
    reversed: z.boolean(),
    lines: z.array(z.object({ packageId: z.string(), wine: z.string(), packageCount: count })),
    /** Left out when some lines of this delivery are not shown. */
    packagesReceived: count.optional(),
  })),
  totals: z.object({ receipts: count, packagesReceived: count, reversedReceipts: count }).optional(),
});
type Receiving = z.infer<typeof receivingDataSchema>;

type Period = { words: string; /** Everything received in it was read. */ whole: boolean; receipts: Receiving["receipts"]; /** Read, but from before it. */ earlier: Receiving["receipts"]; /** What about the time that was asked for this can't tell. */ note?: string };

/** The part of the read the question is about. The tool gives newest first, so a read that goes back past the first day holds every day after it. */
export function periodIn(data: Receiving, truncated: boolean, { period }: DeliveriesRequest, timeZone: string): Period {
  // Costs aren't shown here, so a read cut only in its costs is still every delivery: totals come back only then.
  const whole = data.totals !== undefined || (data.receipts.length === 0 && !truncated);
  if (typeof period === "string") return { words: period, whole, receipts: data.receipts, earlier: [] };
  const { from, to, words } = calendarRange(period, data.asOf, timeZone);
  const dated = data.receipts.map((receipt) => ({ receipt, date: venueDate(receipt.receivedAt, timeZone) }));
  const receipts = dated.filter(({ date }) => date >= from && date <= to).map(({ receipt }) => receipt);
  const earlier = dated.filter(({ date }) => date < from).map(({ receipt }) => receipt);
  const reached = earlier.length > 0 && receipts.every((receipt) => receipt.packagesReceived !== undefined);
  return { words, whole: (whole || reached) && holdsWholeDay(data.since, from, timeZone), receipts, earlier };
}

type Asked = Pick<DeliveriesRequest, "wineTokens" | "sizeMl">;
const SIZE_PART = / · (\d+) ml\b/;
const CLOSE_LETTERS = 3;

/** Whole words only: "Rosé" is in "Prosecco", but no Prosecco is a rosé for that. `close` takes the start of a word too: "Cab" for Cabernet. */
function fitsAsked(wine: string, { wineTokens, sizeMl }: Asked, close = false): boolean {
  if (sizeMl !== undefined && Number(SIZE_PART.exec(wine)?.[1]) !== sizeMl) return false;
  const name = wine.replace(SIZE_PART, ""), starts = foldWords(name);
  return wineTokens.length === 0 || fitsName(name, wineTokens.join(" "))
    || (close && !isMisplaced(name, wineTokens.join(" ")) && wineTokens.every((token) => fitsName(name, token) || foldWords(token).every((word) => word.length >= CLOSE_LETTERS && starts.some((held) => held.startsWith(word)))));
}

function answer(read: Period, asked: Asked, timeZone: string, limit = MAX_LOOKUP_REPLY_CHARS): string {
  const { words: period, whole } = read;
  const said = [...asked.wineTokens, ...(asked.sizeMl === undefined ? [] : [`${asked.sizeMl} ml`])].join(" ");
  const holds = (close: boolean) => read.receipts.some((receipt) => receipt.lines.some((line) => fitsAsked(line.wine, asked, close)));
  const close = said !== "" && !holds(false) && holds(true);
  const cut = [...(close ? [`No delivery${whole ? "" : " this could read"} has “${said}” as a whole word, so this is the closest match.`] : []), ...(read.note === undefined ? [] : [read.note]), ...(whole ? [] : ["This isn’t everything: some records didn’t fit, so don’t read it as a full total."])];
  const isWanted = (line: { wine: string }) => fitsAsked(line.wine, asked, close);
  const receipts = read.receipts.flatMap((receipt) => {
    const lines = receipt.lines.filter(isWanted);
    return lines.length > 0 || (said === "" && receipt.packagesReceived === undefined) ? [{ ...receipt, lines }] : [];
  });
  if (receipts.length === 0 && said !== "" && read.receipts.length > 0) {
    // A word that names no wine must not hide what did arrive, so the rest is shown under what was not found.
    const missed = `No delivery ${whole ? "on record" : "this could read"} ${period} matches “${said}”. Here is what did arrive.`;
    return `${missed}\n\n${answer(read, { wineTokens: [] }, timeZone, limit - replyLength(missed, []) - 2)}`;
  }
  if (receipts.length === 0) {
    const none = whole ? `No deliveries were recorded ${period}.` : `No deliveries turned up ${period} in what this could read.`;
    const before = read.earlier.find((receipt) => !receipt.reversed && receipt.lines.some(isWanted));
    return fitReply(none, [...cut, ...(before ? [`The last one before that came in ${namedVenueTime(before.receivedAt, timeZone)}.`] : [])], limit);
  }
  const kept = receipts.filter((receipt) => !receipt.reversed);
  const lines = kept.flatMap((receipt) => receipt.lines);
  // One wine in one size adds up. Different ones never do.
  const total = new Set(lines.map((line) => line.packageId)).size === 1 ? lines.reduce((sum, line) => sum + line.packageCount, 0) : undefined;
  const deliveries = `${kept.length} ${kept.length === 1 ? "delivery" : "deliveries"}`;
  const wine = said === "" ? "" : ` ${close ? "close to" : "of"} “${said}”`;
  const header = !whole ? `Deliveries${wine} ${period}, newest first:`
    : kept.length === 0 ? `Every delivery${wine} ${period} was taken back:`
      : `${deliveries}${wine} ${period}${total === undefined ? "" : `, with ${total.toLocaleString("en-US")} received in all`}.`;
  const entries = receipts.map((receipt) => [
    `\n${namedVenueTime(receipt.receivedAt, timeZone)}${receipt.reversed ? " (taken back, not counted)" : ""}`,
    ...receipt.lines.map((line) => `- ${line.wine}: ${line.packageCount.toLocaleString("en-US")}`),
    ...(receipt.packagesReceived === undefined ? ["- More on this delivery that didn’t fit"] : []),
  ].join("\n"));
  return fitEntries(header, entries, (left) => `${left} older ${left === 1 ? "delivery isn’t" : "deliveries aren’t"} shown.`, cut, MAX_DELIVERIES, limit);
}

export function handleDeliveriesStep(input: ModelInput, request: DeliveriesRequest): ModelStep {
  return runLookup(input, {
    tool: "receiving_recent", callId: "guided-deliveries-1", data: receivingDataSchema, toolInput: { days: request.days }, what: "deliveries",
    answer: (data, truncated) => answer({ ...periodIn(data, truncated, request, input.context.place.timezone), note: request.note }, request, input.context.place.timezone),
  });
}
