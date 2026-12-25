import { z } from "zod";

import type { ModelInput, ModelStep } from "@/domains/agents/model";
import { fitReply } from "../fit-reply";
import { ml } from "../format-stock";
import { namedVenueTime } from "../venue-time";
import { isOffered, MAX_LOOKUP_REPLY_CHARS, notAssigned, runLookup, say } from "./run-lookup";

const TOOL = "screen_describe_entity";
const OPEN_FIRST = "Open a bottle, wine or delivery first, then ask what it is.";
const describeDataSchema = z.discriminatedUnion("described", [
  z.object({ described: z.literal(false), reason: z.enum(["no_entity", "not_found", "unsupported_kind"]) }),
  z.object({
    described: z.literal(true),
    kind: z.enum(["bottle", "wine", "package", "delivery"]),
    title: z.string(),
    facts: z.array(z.object({ label: z.string(), value: z.union([z.string(), z.number()]) })),
    uncountedBottles: z.object({ count: z.number().int().nullable() }).optional(),
  }),
]);

const PACKAGE_KIND: Readonly<Record<string, string>> = { bottle: "Bottle", can: "Can", keg: "Keg", bag_in_box: "Bag in box" };
const plural = (value: string | number, one: string, many: string) => `${typeof value === "number" ? value.toLocaleString("en-US") : value} ${value === 1 ? one : many}`;
const sentence = (value: string | number) => { const text = String(value); return `${text.charAt(0).toUpperCase()}${text.slice(1)}`; };

const CORRECTED_BY: Readonly<Record<string, string>> = { you: "you", owner: "an owner", manager: "a manager", receiver: "a receiver", server: "a server" };

/** The tool labels its facts for a model. Each is said in a person's words; null leaves one out that says nothing to a person. */
const FACTS: Readonly<Record<string, (value: string | number, timeZone: string) => string | null>> = {
  "wine id": () => null,
  status: (value) => (value === "closed, retired" || value === "open, retired" || value === "sealed, retired" ? `${sentence(String(value).split(",")[0])}, no longer in stock` : sentence(value)),
  "remaining ml": (value) => `${typeof value === "number" ? ml(value) : value} left`,
  "capacity ml": (value) => `Holds ${typeof value === "number" ? ml(value) : value}`,
  place: (value) => (value === "none, retired" ? null : value === "unavailable" ? "Its place couldn’t be read" : `At ${value}`),
  "package kind": (value) => PACKAGE_KIND[value] ?? sentence(value),
  "volume ml": (value) => (typeof value === "number" ? ml(value) : String(value)),
  country: (value) => (value === "unknown" ? "Country not recorded" : `Country: ${value}`),
  "approved at this venue": (value) => (value === "yes" ? "On your wine list" : "Not on your wine list"),
  "approved packages": (value) => plural(value, "size or vintage on your list", "sizes or vintages on your list"),
  "on hand at active places": (value) => (value === "none" ? "None in stock at the places this covers" : "Too many records to add up here. Ask how many are left"),
  "sealed packages at active places": (value) => `${value} sealed`,
  "open bottles at active places": (value) => `${value} open`,
  "active places": (value) => `In ${plural(value, "place", "places")}`,
  // Said once, as a closing note.
  "tracked bottles at places this read cannot see": () => null,
  "received at": (value, timeZone) => `Received ${namedVenueTime(String(value), timeZone)}`,
  reversed: (value) => (value === "yes" ? "Taken back, so it isn’t in stock" : null),
  "reversed at": (value, timeZone) => `Taken back ${namedVenueTime(String(value), timeZone)}`,
  "corrected by": (value) => `Corrected by ${CORRECTED_BY[value] ?? "a team member"}`,
  "correction note": (value) => `Note: ${value}`,
  "packages counted before the correction": (value) => `${value} counted before the correction`,
  "that count": (value) => (value === "set aside" ? "That count was set aside" : "That count was carried over to the replacement"),
  "count carried over from the replaced receipt": (value) => (typeof value === "number" ? `${value} counted, carried over from the receipt it replaced` : "Whether a count was carried over couldn’t be read"),
  "who corrected it and why": () => "Who corrected it and why couldn’t be read",
  wines: (value) => plural(value, "wine", "wines"),
  "packages received": (value) => `${value} received in all`,
};

function answer(data: z.infer<typeof describeDataSchema>, truncated: boolean, timeZone: string): string {
  if (!data.described) {
    return data.reason === "no_entity" ? OPEN_FIRST
      : data.reason === "not_found" ? "What you have open isn’t on record here." : "A count can’t be described here. Open a bottle, wine or delivery instead.";
  }
  const facts = data.facts.flatMap(({ label, value }) => {
    const said = Object.hasOwn(FACTS, label) ? FACTS[label](value, timeZone) : `${sentence(label)}: ${value}`;
    return said === null ? [] : [`- ${said}`];
  });
  const unseen = data.uncountedBottles;
  // Bottles at places this can't see always mark a read as cut, so with them a cut in the records shows only in what is missing.
  const fact = (label: string) => data.facts.find((said) => said.label === label)?.value;
  // An unread correction also marks a delivery as cut, and is said on its own line. Its total is there only when every line fit.
  const partly = truncated && !(data.kind === "delivery" && fact("packages received") !== undefined) && (unseen === undefined || String(fact("on hand at active places")).startsWith("too many")
    || (fact("approved at this venue") !== undefined && fact("approved packages") === undefined));
  const notes = [
    ...(partly ? ["This isn’t everything: some records didn’t fit."] : []),
    ...(unseen === undefined ? [] : [unseen.count === null ? "There may be bottles at places that aren’t covered here."
      : `${plural(unseen.count, "more bottle is at a place that isn’t", "more bottles are at places that aren’t")} covered here.`]),
  ];
  // A delivery has no name of its own, and its title is a record code.
  return fitReply([data.kind === "delivery" ? "A recorded delivery" : data.title, ...facts].join("\n"), notes, MAX_LOOKUP_REPLY_CHARS);
}

export function handleDescribeStep(input: ModelInput): ModelStep {
  if (!isOffered(input, TOOL)) return say(notAssigned("this"));
  if (!input.context.screen.entity) return say(OPEN_FIRST);
  return runLookup(input, {
    tool: TOOL, callId: "guided-describe-1", data: describeDataSchema, toolInput: {}, what: "what you have open",
    answer: (data, truncated) => answer(data, truncated, input.context.place.timezone),
  });
}
