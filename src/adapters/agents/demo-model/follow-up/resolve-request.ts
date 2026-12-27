import type { ModelMessage } from "@/domains/agents/model";
import { asksAboutHealthOrDiet } from "@/domains/agents/tools";
import { latestUserIndex } from "../current-turn";
import type { CountIntentDraft } from "../parse-intent";
import { parseRequest, type GuidedRequest } from "../parse-request";
import type { ReceivingIntentDraft } from "../receiving/receiving-handler";
import { parseWineQuestion, type FindWinesIntent } from "../wine-finder/parse-wine-question";
import { bareAmount, isYear, spellNumbers, withoutThanks, type SaidAmount } from "./amounts";
import { asksSomething, blank, identifies, namesWine, phraseWords, readAnswer, type Answer, type ReadAnswer } from "./answer";
import { listedFits, type FollowUp } from "./choose";
import { foldWords, optionsIn, parseOption, wordsOf, type Listed } from "./options";
import { questionIn, type OpenQuestion } from "./questions";

/**
 * What the latest message asks for, read together with the conversation. A
 * short answer to one of this model's own questions is joined to the request
 * that led to it; anything else stands alone. Only words cross from one turn to
 * the next. No id is taken from history: the caller reads the records again.
 */
export type ResolvedRequest =
  | StandsAlone
  | CountJoined | ReceiveJoined | SayAgain
  | { kind: "cancelled"; about: OpenQuestion["about"] };

/** A request that needs nothing said before it. */
export type StandsAlone = Exclude<GuidedRequest, { kind: "count" } | { kind: "receive" }>;
/** What was prepared can't be changed by a new amount alone. */
type SayAgain = { kind: "say_again"; about: OpenQuestion["about"] };

/** `instead`: what these words ask on their own, for when they turn out to name no wine here. `before`: the request as it was before this answer, for when the answer turns out not to fit. */
type CountJoined = { kind: "count"; intent: CountIntentDraft; followUp?: FollowUp; before?: CountIntentDraft; instead?: StandsAlone };
type ReceiveJoined = {
  kind: "receive"; intent: ReceivingIntentDraft; followUp?: FollowUp; before?: ReceivingIntentDraft; instead?: StandsAlone;
  /** Holds words only the wine list can vouch for. */
  tentative?: true;
  /** The wine was said over again. `declined`: the line shown before it, when that was said no to. */
  repeated?: { declined?: string };
};
type Joinable = CountJoined | ReceiveJoined;
type Pending = {
  request: Joinable; question: OpenQuestion; reply: string; listed: Listed; earlier: readonly Answer[]; refused: readonly string[]; accepted?: string;
};

const THING = "(?:count|delivery|request|order|one)";
const CANCEL = new RegExp("^\\s*(?:(?:ok|okay|actually|no|oh|please)[\\s,]+)*(?:never\\s*mind|nvm|"
  + `(?:cancel|forget|stop|scrap|drop)(?:\\s+(?:that|it|about\\s+it|(?:(?:the|this|that|my)\\s+)?${THING}))?|`
  + "skip\\s+it|leave\\s+it|nope|no|neither|none(?:\\s+of\\s+(?:them|those|these))?)(?:[\\s,]+(?:thanks|thank\\s+you|please))?[\\s.!]*$", "i");

const MAX_OPEN_WORDS = 8;

function withQuantity<T extends { quantity: number; rawQuantity: string }>(intent: T, amount: SaidAmount | undefined): T {
  return amount ? { ...intent, rawQuantity: amount.value, quantity: Number(amount.value) } : intent;
}

/** The container an amount was said in. A bare number or cases name none. */
const containerOf = (amount: SaidAmount | undefined) => (!amount || amount.unit === null || amount.unit === "case" || amount.unit === "ml" ? undefined : amount.unit);

function followUpTo(pending: Pending, answer: Answer | null, amount?: SaidAmount): FollowUp {
  const { listed: { options, cut, matched }, question } = pending;
  const only = options.length === 1 && !cut ? options[0] : undefined;
  const fits = only !== undefined && answer !== null && identifies(answer) && listedFits(options, answer).length > 0;
  const refuses = only !== undefined && answer !== null && (answer.rejects === true || (answer.no && identifies(answer)));
  const agrees = only !== undefined && question.wants === "confirm" && answer !== null && !answer.problem && !answer.no
    && (answer.label === only.label || (answer.yes && (fits || !identifies(answer))));
  const accepted = agrees ? only.label : pending.accepted;
  const container = containerOf(amount);
  // A yes was to the wine as it was shown: another container said since has to be shown again.
  const stands = accepted !== undefined && !refuses && (container === undefined || parseOption(accepted).kind === container);
  return {
    listed: options, cut, answer, earlier: pending.earlier, refused: refuses ? [...pending.refused, only.label] : pending.refused,
    amended: amount !== undefined, ...(matched === undefined ? {} : { matched }),
    ...(refuses && fits ? { doubted: only.label } : {}), ...(stands ? { accepted } : {}),
  };
}

const yearOf = ({ vintages }: Answer): number | "NV" | undefined => {
  const said = vintages.filter((year) => year !== "unknown").at(-1);
  return said === undefined ? undefined : said === "nv" ? "NV" : Number(said);
};

/** The amount and the reference an answer gives. A reference already set is never replaced, and ml is never an amount that arrived. */
function receiveWith(intent: ReceivingIntentDraft, answer: Answer | null, said: SaidAmount | undefined): ReceivingIntentDraft {
  const amount = said?.unit === "ml" ? undefined : said;
  const container = containerOf(amount);
  return {
    ...withQuantity(intent, amount), ...(amount ? { unit: amount.unit === "case" ? "case" as const : "bottle" as const } : {}),
    ...(container === undefined ? {} : { container }),
    ...(answer?.sourceRef !== undefined && intent.sourceRef === undefined ? { sourceRef: answer.sourceRef } : {}),
  };
}

/** The vintage, size and container an answer gives. */
function detailsOf(answer: Answer): Pick<ReceivingIntentDraft, "vintage" | "volumeMl" | "packageKind"> {
  const vintage = yearOf(answer);
  return {
    ...(vintage === undefined ? {} : { vintage }), ...(answer.volumeMl === undefined ? {} : { volumeMl: answer.volumeMl }),
    ...(answer.kind === undefined ? {} : { packageKind: answer.kind }),
  };
}

function joinAnswer(pending: Pending, { answer, amount }: ReadAnswer): Joinable {
  const { request, question, listed } = pending;
  const followUp = followUpTo(pending, answer, amount);
  const confirms = question.wants === "confirm" && !answer.problem;
  if (request.kind === "count") {
    // Another place or wine than the one shown is not held to the place said first.
    const moved = confirms && identifies(answer) && (answer.no || answer.tentative || answer.places.length > 0 || answer.spots.length > 0 || listedFits(listed.options, answer).length === 0);
    return { kind: "count", before: request.intent, followUp, intent: { ...withQuantity(request.intent, amount), ...(moved ? { placeTokens: [] } : {}) } };
  }
  if (confirms && answer.tentative && namesWine(answer)) return joinNewWords(request.intent, listed, { answer, amount });
  const intent = receiveWith(request.intent, answer, amount);
  // After a wine was shown, a new vintage or size takes the place of the one searched for, or it could never be found.
  const swapped = confirms ? Object.fromEntries(Object.entries(detailsOf(answer)).filter(([key]) => intent[key as keyof ReceivingIntentDraft] !== undefined)) : {};
  return { kind: "receive", before: request.intent, followUp, intent: { ...intent, ...swapped } };
}

/** The request without its wine. */
function bareRequest({ quantity, rawQuantity, unit, sourceRef, rawQuery, container, packageKind }: ReceivingIntentDraft): ReceivingIntentDraft {
  const said = container ?? packageKind;
  return { kind: "receive", quantity, rawQuantity, unit, rawQuery, wineQuery: "", ...(sourceRef ? { sourceRef } : {}), ...(said ? { container: said } : {}) };
}

/**
 * The wine said over again. Another name brings its own vintage and size. The
 * same name keeps what was asked for with it: leaving "2018" out the second
 * time does not take it back. The amount and the reference always stay.
 */
function joinNewWords(intent: ReceivingIntentDraft, listed: Listed, { answer, amount }: ReadAnswer): ReceiveJoined {
  const line = answer.label === undefined ? undefined : listed.options.find((option) => option.label === answer.label);
  if (line) return { kind: "receive", intent: { ...bareRequest(intent), ...wordsOf(line), container: line.kind } };
  const declined = answer.no && listed.options.length === 1 && listedFits(listed.options, answer).length > 0 ? listed.options[0].label : undefined;
  const repeated = declined === undefined ? {} : { declined };
  if (answer.problem || answer.not || answer.rejects) return { kind: "receive", intent };
  const kept = receiveWith(intent, answer, amount);
  const details = { ...detailsOf(answer), ...(answer.kind === undefined ? {} : { container: answer.kind }) };
  if (!namesWine(answer)) return { kind: "receive", repeated, intent: { ...kept, ...details } };
  const words = foldWords(phraseWords(answer));
  const before = new Set([...foldWords(intent.wineQuery), ...listed.options.flatMap((option) => option.name)]);
  const same = words.some((word) => before.has(word));
  return {
    kind: "receive", repeated, ...(answer.tentative ? { tentative: true as const } : {}),
    intent: { ...(same ? kept : bareRequest(kept)), wineQuery: words.join(" "), ...details },
  };
}

/** What the cases question asked for: "so say how many cans arrived". */
function askedKind(reply: string): SaidAmount["unit"] {
  const word = /so say how many (bottles|cans|kegs|boxes) arrived/.exec(reply)?.[1];
  return word === "cans" ? "can" : word === "kegs" ? "keg" : word === "boxes" ? "bag_in_box" : word ? "bottle" : null;
}

/** The amount question again, with nothing changed. */
const askAgain = (pending: Pending): Joinable => ({ ...pending.request, before: undefined, followUp: followUpTo(pending, null) }) as Joinable;

/** An amount given in answer to a question about the amount. One in the wrong unit is not used, so the question comes again. */
function joinAmount(pending: Pending, said: SaidAmount, answer: Answer | null = null): Joinable {
  const { request, question, reply } = pending;
  if (said.unit === null && isYear(said.value)) return askAgain(pending);
  const followUp = followUpTo(pending, answer !== null && identifies(answer) ? answer : null, said);
  if (request.kind === "count") {
    const wanted = request.intent.unit === "ml" ? "ml" : "bottle";
    return said.unit === null || said.unit === wanted ? { kind: "count", before: request.intent, intent: withQuantity(request.intent, said), followUp } : askAgain(pending);
  }
  const { intent } = request;
  const joined = (unit: ReceivingIntentDraft["unit"]): Joinable => ({ kind: "receive", before: intent, followUp, intent: { ...receiveWith(intent, answer, said), unit } });
  if (said.unit === "ml") return askAgain(pending);
  if (said.unit === "case") return joined("case");
  if (question.wants === "bottles") return said.unit === null || said.unit === askedKind(reply) || answer !== null ? joined("bottle") : askAgain(pending);
  // A bare number keeps the unit said before it: "2" after "0 cases" is 2 cases.
  if (said.unit === null) return joined(intent.unit);
  const container = intent.container ?? intent.packageKind;
  return container !== undefined && container !== said.unit ? askAgain(pending) : joined("bottle");
}

/** What came in is never an answer about a count, whatever it says after that. */
const RECEIVED = /\b(?:receiv\w*|arriv\w*|delivered|got|came\s+in)\b/i;
const COUNTED = /\bcount(?:ed|ing)?\b/i;
/** A number that is the point of the message, and not part of a question about stock. */
const HOLDS_AMOUNT = /^\s*(?:(?:about|maybe|around|roughly|it\s+was|i\s+think|there\s+were|between)\s+)*-?\d/i;

/** "No, Some Young Punks Shiraz" reads as a search until the wines here are known. What goes with a dish, or is safe for someone, is never an answer. */
const mayBeAName = (fresh: GuidedRequest): fresh is FindWinesIntent => fresh.kind === "find_wines" && !asksAboutHealthOrDiet(fresh.query) && !/\b(?:with|for)\b|\?\s*$/i.test(fresh.query);

/** Words that ask for nothing outright: "Vegan Red". On their own they are looked for as a wine or get help. */
const asksNothing = (raw: string, fresh: GuidedRequest) => fresh.kind === "help" || (fresh.kind === "find_wines" && parseWineQuestion(raw) === null);

/**
 * Whether the records decide what new words mean. A correction ("No, Open Road Syrah") may be any wine's name, whatever
 * request it would otherwise be: when no wine here goes by it, it is that request after all.
 */
const mayBeWords = (raw: string, fresh: GuidedRequest): fresh is StandsAlone =>
  asksNothing(raw, fresh) || mayBeAName(fresh) || (/^\s*(?:no|nope)\b/i.test(raw) && fresh.kind !== "count" && fresh.kind !== "receive");

/** The request with the answer joined to it, or null when the message isn't an answer. */
function join(pending: Pending, raw: string, fresh: GuidedRequest): Joinable | null {
  const { request, question, listed } = pending;
  const isLine = listed.options.some((option) => option.label === raw.trim().replace(/^-\s*/, ""));
  if (!isLine && (request.kind === "receive" ? COUNTED : RECEIVED).test(raw)) return null;
  const wantsAmount = question.wants === "amount" || question.wants === "bottles";
  const text = isLine ? raw : spellNumbers(withoutThanks(raw), wantsAmount);
  const bare = wantsAmount ? bareAmount(text) : null;
  if (bare) return joinAmount(pending, bare);

  const inMl = request.kind === "count" && request.intent.unit === "ml";
  const openWords = (listed.cut || question.wants === "new_words" || question.wants === "confirm") && mayBeWords(raw, fresh) && text.trim().split(/\s+/).length <= MAX_OPEN_WORDS;
  const read = readAnswer(text, { about: request.kind, options: listed.options, quantity: request.intent.quantity, inMl, openWords });
  if (!read) return unreadable(pending, text, fresh, wantsAmount);
  if (wantsAmount) {
    if (read.answer.problem) return askAgain(pending);
    // "12 bottles of the 2019": the amount asked for, with the wine said again.
    if (read.amount) return joinAmount(pending, read.amount, read.answer);
    return identifies(read.answer) ? joinAnswer(pending, read) : askAgain(pending);
  }
  if (question.wants === "new_words" && request.kind === "receive") return joinNewWords(request.intent, listed, read);
  return joinAnswer(pending, read);
}

/** A message with words no answer has. It still belongs to the open request when it only gives an amount, and no wine of its own. */
function unreadable(pending: Pending, text: string, fresh: GuidedRequest, wantsAmount: boolean): Joinable | null {
  const nameless = pending.request.kind === "count" && fresh.kind === "count" && !fresh.isThisRef && !fresh.wineTokens.some((word) => /\p{L}/u.test(word));
  if (wantsAmount && (nameless || ((asksNothing(text, fresh) || fresh.kind === "stock") && HOLDS_AMOUNT.test(text) && !asksSomething(text)))) return askAgain(pending);
  return nameless ? joinAnswer(pending, { answer: { ...blank(), problem: "again" } }) : null;
}

function resolveOne(text: string, pending: Pending | null): ResolvedRequest {
  if (pending && CANCEL.test(text)) return { kind: "cancelled", about: pending.question.about };
  const fresh = parseRequest(text);
  // Cases, packs and open bottles are refused whatever was asked before them.
  const joined = pending && !(fresh.kind === "count" && fresh.refuse) ? join(pending, text, fresh) : null;
  if (joined) return mayBeWords(text, fresh) && fresh.kind !== "help" ? { ...joined, instead: fresh } : joined;
  return fresh.kind === "count" ? { kind: "count", intent: fresh } : fresh.kind === "receive" ? { kind: "receive", intent: fresh } : fresh;
}

/** What is still open after `reply`, or null when it asked nothing. */
function openAfter(resolved: ResolvedRequest, reply: string): Pending | null {
  const question = questionIn(reply);
  if (!question || (resolved.kind !== "count" && resolved.kind !== "receive") || resolved.kind !== question.about) return null;
  // An answer that was not used is left out whole: its amount and unit too.
  const request = question.dropped && resolved.before ? { ...resolved, intent: resolved.before } as Joinable : resolved;
  const { answer, earlier = [], refused = [], accepted } = request.followUp ?? {};
  // After a wine is shown for a yes, new words start over.
  const kept = question.wants === "confirm" ? [] : question.dropped || !answer || !identifies(answer) ? earlier : [...earlier, answer];
  const listed = optionsIn(reply);
  const shown = new Set(listed.options.map((option) => option.label));
  // The cases question names a wine only once everything about it is settled.
  const settled = question.wants === "bottles" && listed.options.length === 1 ? listed.options[0].label : accepted;
  return { request, question, reply, listed, earlier: kept, refused: refused.filter((label) => !shown.has(label)), ...(settled === undefined ? {} : { accepted: settled }) };
}

/** What a request prepared for checking said, as the turn words it. */
const PREPARED = /^Here’s a (?:count|delivery) /;
/** "Make it 3", "actually 3": a new amount for the request that was just prepared. A bare number is not enough. */
const AMENDS = /\b(?:make|change|set|actually|should|instead|mean|meant|no)\b/i;

/**
 * A count that was just prepared, said again with a new amount. Null when the message is not that. A second count of a wine
 * takes the place of the first in stock. A second delivery is added to it, so a delivery has to be rejected and said again.
 */
function amended(done: Joinable, text: string): CountJoined | SayAgain | null {
  // Another verb is another job: "actually I received 3" after a count is a delivery.
  if ((done.kind === "count" ? RECEIVED : COUNTED).test(text)) return null;
  const said = AMENDS.test(text) ? bareAmount(spellNumbers(withoutThanks(text), true)) : null;
  // A year is no amount unless it has a unit; a lot or bottle code ("000302") never is.
  if (!said || (said.unit === null && isYear(said.value)) || /^-?0\d/.test(said.value) || !Number.isInteger(Number(said.value))) return null;
  if (done.kind === "receive") return { kind: "say_again", about: "receive" };
  const { intent } = done;
  // A bare number over 99 is a code or a size ("750") unless it was said as "make it ...".
  if (said.unit === null && intent.unit !== "ml" && Number(said.value) > 99 && !/\bit\b/i.test(text)) return null;
  const unit = intent.unit === "ml" ? "ml" : "bottle";
  if (said.unit !== null && said.unit !== unit) return null;
  // "This" was the wine on the page then, and the page may show another one now.
  if (intent.isThisRef && intent.wineTokens.length === 0) return { kind: "say_again", about: "count" };
  return { ...done, before: undefined, intent: withQuantity(intent, said) };
}

/** Replays the conversation's own words up to the latest message. Null when nobody has said anything. */
export function resolveRequest(messages: readonly ModelMessage[]): ResolvedRequest | null {
  const last = latestUserIndex(messages);
  if (last < 0) return null;
  let pending: Pending | null = null, done: Joinable | null = null;
  for (let index = 0; index < last; index += 1) {
    if (messages[index].role !== "user") continue;
    let reply = "";
    for (let after = index + 1; messages[after].role !== "user"; after += 1) {
      if (messages[after].role === "assistant" && messages[after].callId === undefined) reply = messages[after].text;
    }
    const resolved: ResolvedRequest = (!pending && done ? amended(done, messages[index].text) : null) ?? resolveOne(messages[index].text, pending);
    pending = openAfter(resolved, reply);
    done = pending === null && (resolved.kind === "count" || resolved.kind === "receive") && PREPARED.test(reply) ? resolved : null;
  }
  return (!pending && done ? amended(done, messages[last].text) : null) ?? resolveOne(messages[last].text, pending);
}
