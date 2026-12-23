import { z } from "zod";

import type { ModelInput, ModelStep } from "@/domains/agents/model";
import { fitEntries, fitReply } from "../fit-reply";
import { ml } from "../format-stock";
import { namedVenueTime } from "../venue-time";
import type { HistoryRequest } from "./parse-lookup";
import { isOffered, MAX_LOOKUP_REPLY_CHARS, notAssigned, runLookup, say } from "./run-lookup";

const TOOL = "bottle_history";
const MAX_EVENTS = 20;
const amount = z.number().int().min(0);
const historyDataSchema = z.discriminatedUnion("found", [
  z.object({ found: z.literal(false) }),
  z.object({
    found: z.literal(true),
    bottle: z.object({
      wine: z.string().nullable(), status: z.enum(["sealed", "open", "closed"]), remainingMl: amount, capacityMl: amount,
      retired: z.boolean(), place: z.string().nullable(), placeUnavailable: z.literal(true).optional(),
    }),
    /** Oldest first. */
    events: z.array(z.object({
      eventId: z.string(), kind: z.enum(["open", "pour", "waste", "close", "undo", "count", "move", "write_off"]), occurredAt: z.string(),
      changeMl: z.number().int(), remainingMlAfter: amount, reversesEventId: z.string().nullable(),
    })),
    totals: z.object({ events: amount, pouredMl: amount, wastedMl: amount }).optional(),
  }),
]);
type Found = Extract<z.infer<typeof historyDataSchema>, { found: true }>;

function happened(event: Found["events"][number]): string {
  const change = ml(Math.abs(event.changeMl)), left = `${ml(event.remainingMlAfter)} left`;
  switch (event.kind) {
    case "open": return "Opened";
    case "pour": return `Poured ${change}, ${left}`;
    case "waste": return `Wasted ${change}, ${left}`;
    case "count": return `Counted, ${left}`;
    case "move": return "Moved";
    case "write_off": return `Written off, ${change} gone`;
    case "close": return "Closed";
    case "undo": return `An earlier entry was undone, ${left}`;
  }
}

function answer(data: z.infer<typeof historyDataSchema>, truncated: boolean, timeZone: string): string {
  if (!data.found) return "That bottle isn’t on record here.";
  const { bottle, events, totals } = data;
  const state = { sealed: "Sealed", open: "Open", closed: "Closed" }[bottle.status];
  const where = bottle.retired ? "no longer in stock" : bottle.place ? `at ${bottle.place}` : "its place couldn’t be read";
  const now = `${bottle.wine ?? "This bottle (its wine’s name couldn’t be read)"}\n${state}, ${ml(bottle.remainingMl)} of ${ml(bottle.capacityMl)} left, ${where}.`;
  const cut = truncated ? ["This isn’t everything: earlier entries didn’t fit."] : [];
  if (events.length === 0) return fitReply(`${now}\n${truncated ? "None of its entries could be shown." : "Nothing has been recorded for it yet."}`, cut, MAX_LOOKUP_REPLY_CHARS);
  const undone = new Set(events.flatMap((event) => (event.reversesEventId ? [event.reversesEventId] : [])));
  const sums = totals ? [...(totals.pouredMl > 0 ? [`${ml(totals.pouredMl)} poured`] : []), ...(totals.wastedMl > 0 ? [`${ml(totals.wastedMl)} ${events.some((event) => event.kind === "write_off") ? "wasted or written off" : "wasted"}`] : [])] : [];
  const header = [now, ...(sums.length > 0 ? [`${sums.join(" and ")} in all.`] : []), "", "Newest first:"].join("\n");
  const entries = [...events].reverse().map((event) =>
    `- ${namedVenueTime(event.occurredAt, timeZone)}: ${happened(event)}${undone.has(event.eventId) ? " (undone later)" : ""}`);
  return fitEntries(header, entries, (left) => `${left} earlier ${left === 1 ? "entry isn’t" : "entries aren’t"} shown.`, cut, MAX_EVENTS, MAX_LOOKUP_REPLY_CHARS);
}

export function handleHistoryStep(input: ModelInput, request: HistoryRequest): ModelStep {
  if (!isOffered(input, TOOL)) return say(notAssigned("a bottle’s history"));
  const entity = input.context.screen.entity;
  if (entity?.kind !== "bottle") return say("Open one bottle first, then ask what happened to it.");
  // The read is of the bottle on the page, so it can't answer for a wine named in words.
  if (request.named) return say("I can only look up the bottle you have open. Ask “What happened to this bottle?”, or open the other one first.");
  return runLookup(input, {
    tool: TOOL, callId: "guided-history-1", data: historyDataSchema, toolInput: { bottleId: entity.id }, what: "a bottle’s history",
    answer: (data, truncated) => answer(data, truncated, input.context.place.timezone),
  });
}
