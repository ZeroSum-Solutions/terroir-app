import { z } from "zod";

import type { ModelInput, ModelStep } from "@/domains/agents/model";
import { asksAboutHealthOrDiet, asksWhatIsInAWine, CONTENTS_NOTICE, FIND_WINES_MAX_QUERY, FIND_WINES_TOOL, type FindWinesOutput } from "@/domains/agents/tools";
import { listWords } from "@/domains/wine-knowledge/plain-words";
import { fitEntries, fitReply } from "../fit-reply";
import { isOffered, MAX_LOOKUP_REPLY_CHARS, runLookup, say } from "../lookups/run-lookup";
import type { FindWinesIntent } from "./parse-wine-question";

export const FIND_WINES_CALL_ID = "guided-find-wines-1";
const MAX_WINES = 5;

const source = z.object({ assertionId: z.string(), sourceKind: z.enum(["owner_label", "owner_tasting", "producer_document"]), observedAt: z.string() });
const statement = z.object({ basis: z.enum(["recorded", "pairing_guide", "label"]), text: z.string(), sources: z.array(source) });
const field = z.enum(["style", "sweetness", "body", "grapes"]);
const dataSchema: z.ZodType<FindWinesOutput> = z.object({
  mustSay: z.literal(CONTENTS_NOTICE), asOf: z.string(), notAnswered: z.enum(["health_or_diet", "not_understood"]).nullable(), winesInStock: z.number().nullable(), winesWithFacts: z.number().nullable(),
  understood: z.array(z.string()), notUsed: z.array(z.string()), unclear: z.array(z.string()), didYouMean: z.array(z.string()),
  guide: z.object({ label: z.string(), version: z.number() }).nullable(), missing: z.array(z.string()), matched: z.number(),
  labelOnly: z.number(), notConfirmed: z.number(), againstGuide: z.number(), fullyFits: z.number(), matchedNotOpen: z.number().nullable(),
  wines: z.array(z.object({
    packageId: z.string(), wine: z.string(), sealedPackages: z.number(), openBottles: z.number(), foundBy: z.enum(["recorded_facts", "label_only"]),
    matchedOnLabel: z.array(z.string()), reasons: z.array(statement), cautions: z.array(statement),
    conflicts: z.array(z.object({ field, text: z.string(), sources: z.array(source) })), unknown: z.array(field), grapesUnclear: z.boolean(),
  })),
  leftOut: z.array(z.object({
    reason: z.enum(["facts_not_recorded", "vintage_unknown", "grapes_unclear", "refused_on_label", "sources_disagree", "recorded_otherwise", "does_not_suit", "not_the_name"]),
    count: z.number(), examples: z.array(z.string()),
  })),
});

type Wine = FindWinesOutput["wines"][number];
type Statement = { text: string; sources: Wine["reasons"][number]["sources"] };

const SOURCE_WORDS = { owner_label: "the label", owner_tasting: "a team tasting", producer_document: "a producer document" } as const;
const LEFT_OUT: Readonly<Record<FindWinesOutput["leftOut"][number]["reason"], string>> = {
  facts_not_recorded: "a fact this needs is not recorded", vintage_unknown: "the vintage is not known", grapes_unclear: "the recorded grapes don’t say clearly enough",
  refused_on_label: "the label has a word you asked to avoid", sources_disagree: "the sources disagree", recorded_otherwise: "recorded as something else",
  does_not_suit: "the pairing guide says no", not_the_name: "the label doesn’t have the name you typed",
};
const quoted = (words: readonly string[]) => listWords(words.map((word) => `“${word}”`), "and");
const wines = (n: number) => `${n} ${n === 1 ? "wine" : "wines"}`;
/** "Matches" only when every wine counted is what was asked for. */
const more = (n: number, { matched, fullyFits }: FindWinesOutput) =>
  fullyFits < matched ? `${n} more ${n === 1 ? "wine comes" : "wines come"} up.` : `${n} more ${n === 1 ? "wine matches" : "wines match"}.`;

/** "Nov 1, 2026" at the venue. */
function dateAt(iso: string, timeZone: string): string {
  const show = { month: "short", day: "numeric", year: "numeric" } as const;
  try { return new Intl.DateTimeFormat("en-US", { ...show, timeZone }).format(new Date(iso)); } catch { return iso.slice(0, 10); }
}

/** Statements that rest on the same facts are read together, so a source is named once. */
function bySource(statements: readonly Statement[], timeZone: string): string[] {
  const groups = new Map<string, Statement[]>();
  for (const said of statements) {
    const key = said.sources.map((from) => from.assertionId).join();
    groups.set(key, [...groups.get(key) ?? [], said]);
  }
  return [...groups.values()].map((group) => {
    const from = [...new Set(group[0].sources.map((entry) => `${SOURCE_WORDS[entry.sourceKind]}, ${dateAt(entry.observedAt, timeZone)}`))];
    return `${group.map((said) => said.text).join(" ")}${from.length > 0 ? ` (Source: ${from.join("; ")}.)` : ""}`;
  });
}

function wineEntry(wine: Wine, timeZone: string): string {
  const stock = [...(wine.sealedPackages > 0 ? [`${wine.sealedPackages} sealed`] : []), ...(wine.openBottles > 0 ? [`${wine.openBottles} open`] : [])].join(", ");
  const said = (label: string, statements: readonly Statement[]) => bySource(statements, timeZone).map((text) => `  ${label}: ${text}`);
  const reasons = (basis: Wine["reasons"][number]["basis"]) => wine.reasons.filter((reason) => reason.basis === basis);
  return [
    `- ${wine.wine}: ${stock}`,
    ...(wine.matchedOnLabel.length > 0 ? [`  The label says ${quoted(wine.matchedOnLabel)}.`] : []),
    ...(wine.foundBy === "label_only" ? ["  Found by its label only. No recorded fact confirms it."] : []),
    ...said("Why", reasons("recorded")), ...said("By the pairing guide", reasons("pairing_guide")), ...said("Label", reasons("label")),
    ...said("Against", wine.cautions), ...said("Not settled", wine.conflicts),
    ...(wine.unknown.length > 0 ? [`  Not recorded: ${wine.unknown.join(", ")}.`] : []),
    ...(wine.grapesUnclear ? ["  Its recorded grapes don’t say clearly enough whether it has the one you asked for."] : []),
  ].join("\n");
}

function leftOutNote({ leftOut }: FindWinesOutput): string[] {
  if (leftOut.length === 0) return [];
  const why = leftOut.map(({ reason, count, examples }) => {
    const unnamed = count - examples.length;
    const names = examples.length > 0 ? ` (${[...examples, ...(unnamed > 0 ? [`${unnamed} more`] : [])].join("; ")})` : "";
    return `- ${wines(count)}: ${LEFT_OUT[reason]}${names}.`;
  });
  return ["Not listed, and why:", ...why];
}

/** How the food is cooked. Any other word that can't be used leaves the question without a wine. */
const notUsed = (data: FindWinesOutput) => (data.notUsed.length > 0 ? `Not used: ${quoted(data.notUsed)}. No label in stock or recorded fact answers it. ` : "");

function readNotes(data: FindWinesOutput): string[] {
  return [
    ...(data.didYouMean.length > 0 ? [`Did you mean ${quoted(data.didYouMean)}? Ask it that way to look for it.`] : []),
    ...(data.unclear.length > 0 ? [`It isn’t clear whether you want ${quoted(data.unclear)} or not, so nothing was looked up. Say it another way, such as “not sweet”.`] : []),
  ];
}

const CAN_SEARCH = "I can look for a dish, a style, a color, a sweetness, a body, a grape, a vintage, a size, a name on the label or a bottle that is open.";
const NOTHING_CAN_ANSWER = "Record a wine’s grapes, style, sweetness and body in Discover, and it can be found this way.";

function noWine(data: FindWinesOutput): string {
  if (data.winesInStock === 0) return "No wine is in stock at the places covered here, so there is nothing to choose from.";
  const notes = [...readNotes(data), ...leftOutNote(data)];
  if (data.winesWithFacts === 0) {
    const all = data.winesInStock === 1 ? "the 1 wine" : `any of the ${data.winesInStock} wines`;
    return fitReply(`No grapes, style, sweetness or body are recorded for ${all} in stock here, so I can’t say which would fit.`, [...readNotes(data), NOTHING_CAN_ANSWER], MAX_LOOKUP_REPLY_CHARS);
  }
  if (data.understood.length === 0) return fitReply(`${notUsed(data)}That can’t be answered from your labels or recorded facts.`, notes, MAX_LOOKUP_REPLY_CHARS);
  if (data.matchedNotOpen) {
    const closed = data.matchedNotOpen;
    const without = data.missing.length > 0 ? `None is ${listWords(data.missing, "or")}, open or not. ` : "";
    const how = without ? `${closed === 1 ? "is" : "are"} the closest` : `${closed === 1 ? "comes" : "come"} up`;
    return fitReply(`${notUsed(data)}No bottle that is open now fits what you asked for (${data.understood.join(", ")}). ${without}${wines(closed)} with no bottle open ${how}: ask again without “open” to see ${closed === 1 ? "it" : "them"}.`, notes, MAX_LOOKUP_REPLY_CHARS);
  }
  return fitReply(`${notUsed(data)}No wine in stock is recorded as fitting: ${data.understood.join(", ")}.`, [...notes, ...(data.leftOut.some((left) => left.reason === "facts_not_recorded") ? [NOTHING_CAN_ANSWER] : [])], MAX_LOOKUP_REPLY_CHARS);
}

/** Words that ask about money, an amount or buying. Any other one could be about a person or what is in the wine. */
const TRADE = /^(?:.*\d.*|.*\b(?:bottles|cases|glasses)|where|when|lose|lost|missing|running|sell|seller|popular|expensive|cost|under|over|below|above|less|more|than|around|near|between|range|price|priced|costs?|dollars?|bucks|usd|buy|order|reorder|purchase|need|get|bring|low|many|much|left|cases?|cheap|cheaper|cheapest|budget|value|cellar|glass)$/i;

/** Names what can't be checked, and no wine: one word that was skipped may be the one that mattered. */
function notUnderstood(data: FindWinesOutput): string {
  const unread = data.notUsed.filter((said) => !data.unclear.includes(said));
  return fitReply([
    ...(unread.length > 0 ? [`I can’t check ${quoted(unread)}: no label in stock and no recorded fact answers it, so I can’t say which wine would fit.`] : ["I can’t say which wine would fit."]),
    ...(unread.some((said) => !TRADE.test(said)) ? ["Check the label or ask the producer if it is about someone’s health or diet, or what is in a wine."] : []),
  ].join(" "), [
    ...readNotes(data), ...(data.understood.length > 0 ? [`The rest I can look up: ${data.understood.join(", ")}. Ask for only that to see the wines.`] : []), CAN_SEARCH,
  ], MAX_LOOKUP_REPLY_CHARS);
}

/** The dishes asked about, and everything else that was asked for. */
const dishesOf = ({ understood }: FindWinesOutput) => understood.filter((said) => said.startsWith("for "));
const besidesDish = ({ understood }: FindWinesOutput) => understood.filter((said) => !said.startsWith("for "));

/** What the list is, in whole sentences. The last one leads into it. */
function header(data: FindWinesOutput): string {
  const { matched, againstGuide, missing } = data, one = matched === 1;
  const asked = data.understood.length > 0 ? ` (${data.understood.join(", ")})` : "";
  const open = data.matchedNotOpen === null ? "in stock" : "with a bottle open", dish = listWords(dishesOf(data), "and");
  const doubt = data.notConfirmed > 0 ? ["Not all are confirmed by a recorded fact"] : [];
  const against = againstGuide > 0 ? [`The pairing guide is against ${againstGuide < matched ? `${againstGuide} of them` : one ? "it" : "all of them"} ${dish}`] : [];
  const leadIn = (...sentences: string[]) => `${[...sentences, ...against].join(". ")}:`;
  if (missing.length > 0) return leadIn(`No wine ${open} that fits is ${listWords(missing, "or")}`, doubt.length > 0 ? "These are the closest without it" : "The closest without it", ...doubt);
  if (data.labelOnly === matched) return leadIn(`No recorded fact confirms what you asked for${asked}`, `${one ? "This one comes" : "These come"} up by the label`);
  if (one && doubt.length > 0) return leadIn(`1 wine ${open} comes up for what you asked for${asked}, but its sources disagree`);
  if (againstGuide === matched && doubt.length === 0 && besidesDish(data).length > 0) {
    return `${wines(matched)} ${open} ${one ? "has" : "have"} what you asked for (${besidesDish(data).join(", ")}), but the pairing guide is against ${one ? "it" : "them"} ${dish}:`;
  }
  const unproven = matched - data.fullyFits;
  if (doubt.length + against.length === 0 && unproven > 0) doubt.push(one ? "Its records don’t fully support it" : `The records don’t fully support ${unproven < matched ? `${unproven} of them` : "any of them"}`);
  if (doubt.length + against.length > 0) return leadIn(`${wines(matched)} ${open} ${one ? "comes" : "come"} up for what you asked for${asked}${one ? "" : ", best first"}`, ...doubt);
  return `${wines(matched)} ${open} ${dish ? one ? "fits" : "fit" : one ? "has" : "have"} what you asked for${asked}${one ? "" : ", best first"}:`;
}

export const NO_HEALTH_ANSWER = "Terroir doesn’t record allergens, ingredients or what is safe for a health condition, a pregnancy or a diet, so I can’t suggest a wine for that. "
  + "Check the label or ask the producer before you serve one.";

/** For a food that is neither plainly on the plate nor in a wine's name. Each form it teaches is one that works. */
export const NO_INGREDIENTS_ANSWER = "Terroir can’t say what is in a wine: it records no ingredients or allergens. Check the label or ask the producer before you serve one. "
  + "To find a wine with a food in its name, ask for it by name: “Show stock for Oyster Bay”. To find a wine for a dish, ask “What goes with oysters?”";

export function formatFoundWines(data: FindWinesOutput, timeZone: string): string {
  if (data.notAnswered === "health_or_diet") return NO_HEALTH_ANSWER;
  if (data.notAnswered === "not_understood" && data.winesInStock !== 0) return notUnderstood(data);
  if (data.wines.length === 0) return noWine(data);
  const unread = data.matched - data.wines.length;
  const guide = data.guide && data.wines.some((wine) => [...wine.reasons, ...wine.cautions].some((said) => said.basis === "pairing_guide"))
    ? [`The pairing guide is the ${data.guide.label}, version ${data.guide.version}: general rules from a dish to a style, body and sweetness, not a tasting of these bottles.`] : [];
  return fitEntries(`${notUsed(data)}${header(data)}`, data.wines.map((wine) => wineEntry(wine, timeZone)), (left) => `${more(left + unread, data)} Ask for a style, a grape or a body to narrow it down.`,
    [...(unread > 0 && data.wines.length <= MAX_WINES ? [more(unread, data)] : []),
      ...(data.matchedNotOpen ? [`${data.matchedNotOpen} more ${data.matchedNotOpen === 1 ? "wine comes up but has" : "wines come up but have"} no bottle open.`] : []), ...guide, ...readNotes(data), ...leftOutNote(data)], MAX_WINES, MAX_LOOKUP_REPLY_CHARS);
}

/** Finds wines for a dish, style or grape. It only reads: nothing is prepared or changed. */
export function handleFindWinesStep(input: ModelInput, { query }: FindWinesIntent): ModelStep {
  // No lookup can answer this one, so it is refused even where the tool isn't offered. The tool refuses it too.
  if (asksAboutHealthOrDiet(query)) return say(asksWhatIsInAWine(query) ? NO_INGREDIENTS_ANSWER : NO_HEALTH_ANSWER);
  if (query.length > FIND_WINES_MAX_QUERY) return say("That is too long to look up in one go. Ask with just the dish, style or grape.");
  // Stock can be read but wine facts can't: nothing is missing from this person's access.
  if (!isOffered(input, FIND_WINES_TOOL) && isOffered(input, "stock_on_hand")) return say("Finding a wine for a dish, style or grape isn’t set up here. Ask what is in stock instead.");
  return runLookup(input, {
    tool: FIND_WINES_TOOL, callId: FIND_WINES_CALL_ID, data: dataSchema, toolInput: { query, limit: 20 }, what: "wine facts",
    answer: (data) => formatFoundWines(data, input.context.place.timezone),
  });
}
