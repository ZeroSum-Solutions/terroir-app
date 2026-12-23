import { HISTORY_TEXT_LIMIT } from "@/domains/agents/conversation/conversation-state";
import type { ModelMessage } from "@/domains/agents/model";
import { asksAboutHealthOrDiet } from "@/domains/agents/tools";
import { latestUserIndex } from "../current-turn";
import type { CountIntentDraft } from "../parse-intent";
import { parseRequest, type GuidedRequest } from "../parse-request";
import { namesMore, OTHER_WINE, screenReply } from "../receiving/read-reply";
import type { ReceivingIntentDraft } from "../receiving/receiving-handler";
import { isPartNote } from "../receiving/said-amount";
import { parseWineQuestion, type FindWinesIntent } from "../wine-finder/parse-wine-question";
import { bareAmount, isYear, spellNumbers, withoutThanks, type SaidAmount } from "./amounts";
import { asksSomething, blank, identifies, namesWine, phraseWords, readAnswer, type Answer, type ReadAnswer } from "./answer";
import { listedFits, type FollowUp } from "./choose";
import { foldWords, holdsDigits, optionsIn, parseOption, wordsOf, type Listed } from "./options";
import { questionIn, type OpenQuestion } from "./questions";

/**
 * What the latest message asks for, read together with the conversation. A
 * short answer to one of this model's own questions is joined to the request
 * that led to it; anything else stands alone. Only words cross from one turn to
 * the next. No id is taken from history: the caller reads the records again.
 */
export type ResolvedRequest =
  | StandsAlone
  | CountJoined | ReceiveJoined
  | { kind: "cancelled"; about: OpenQuestion["about"] };

/** A request that needs nothing said before it. */
export type StandsAlone = Exclude<GuidedRequest, { kind: "count" } | { kind: "receive" }>;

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

/** A new amount. It is the number of bottles, so a count is no longer in cases. */
function withQuantity<T extends { quantity: number; rawQuantity: string }>(intent: T, amount: SaidAmount | undefined): T {
  return amount ? { ...intent, rawQuantity: amount.value, quantity: Number(amount.value), ...("cases" in intent ? { cases: undefined } : {}) } : intent;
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

/** The amount an answer gives. ml is never an amount that arrived. With no unit, the number may still turn out to be part of the wine's name. */
function receiveWith(intent: ReceivingIntentDraft, said: SaidAmount | undefined): ReceivingIntentDraft {
  const amount = said?.unit === "ml" ? undefined : said;
  const container = containerOf(amount);
  return {
    ...withQuantity(intent, amount), ...(amount ? { unit: amount.unit === "case" ? "case" as const : "bottle" as const, bareNumber: amount.unit === null ? true as const : undefined } : {}),
    ...(container === undefined ? {} : { container }),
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
    return { kind: "count", before: request.intent, followUp, intent: { ...withQuantity(request.intent, amount), ...(moved ? { placeTokens: [], placeShort: undefined } : {}) } };
  }
  if (confirms && answer.tentative && namesWine(answer)) return joinNewWords(request.intent, listed, { answer, amount });
  const intent = receiveWith(request.intent, amount);
  // After a wine was shown, a new vintage or size takes the place of the one searched for, or it could never be found.
  const swapped = confirms ? Object.fromEntries(Object.entries(detailsOf(answer)).filter(([key]) => intent[key as keyof ReceivingIntentDraft] !== undefined)) : {};
  return { kind: "receive", before: request.intent, followUp, intent: { ...intent, ...swapped } };
}

/** The request without its wine. */
function bareRequest({ quantity, rawQuantity, bareNumber, unit, sourceRef, rawQuery, container, packageKind }: ReceivingIntentDraft): ReceivingIntentDraft {
  const said = container ?? packageKind;
  return { kind: "receive", quantity, rawQuantity, unit, rawQuery, wineQuery: "", ...(bareNumber ? { bareNumber } : {}), ...(sourceRef ? { sourceRef } : {}), ...(said ? { container: said } : {}) };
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
  const kept = receiveWith(intent, amount);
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

/** What a question about an amount asked for: "so say how many cans arrived", "a whole number for sealed cans". */
function askedKind(reply: string): SaidAmount["unit"] {
  const word = /(?:so say how many|Give a whole number for sealed) (bottles|cans|kegs|boxes|bags-in-box)\b/.exec(reply)?.[1];
  return word === "cans" ? "can" : word === "kegs" ? "keg" : word === "boxes" || word === "bags-in-box" ? "bag_in_box" : word ? "bottle" : null;
}

/** The amount question again, with nothing changed. */
const askAgain = (pending: Pending): Joinable => ({ ...pending.request, before: undefined, followUp: followUpTo(pending, null) }) as Joinable;

/** "750" after a 750 ml wine, "389" after Bin 389: with no unit, it may be the wine that was read out and not how many arrived. */
const partOfWine = (options: Listed["options"], value: string) => options.some((option) => option.volumeMl === Number(value) || option.name.some((word) => holdsDigits(word, value)));

/** The amount question again, saying why a number that may be the wine's own wasn't used. */
function askWhich(pending: Pending, value: string): Joinable {
  const { request, listed: { options }, reply } = pending;
  if (!partOfWine(options, value) && !options.some((option) => option.vintage === value)) return askAgain(pending);
  if (request.kind === "count" && request.intent.unit === "ml") return askAgain({ ...pending, request: { ...request, intent: { ...request.intent, note: isPartNote(value, "ml", "count") } } });
  const unit = { can: "cans", keg: "kegs", bag_in_box: "boxes" }[String(options.length === 1 ? options[0].kind : askedKind(reply))] ?? "bottles";
  const note = isPartNote(value, unit, request.kind);
  return askAgain({ ...pending, request: request.kind === "count" ? { ...request, intent: { ...request.intent, note } } : { ...request, intent: { ...request.intent, note } } });
}

/** An amount given in answer to a question about the amount. One in the wrong unit is not used, so the question comes again. */
function joinAmount(pending: Pending, said: SaidAmount, answer: Answer | null = null): Joinable {
  const { request, question, reply } = pending;
  const inMl = request.kind === "count" && request.intent.unit === "ml";
  // "750" after a list of 750 ml bottles is as likely to be their size, and "389" after Bin 389 its name.
  if (said.unit === null && (isYear(said.value) || (!inMl && partOfWine(pending.listed.options, said.value)))) return askWhich(pending, said.value);
  const followUp = followUpTo(pending, answer !== null && identifies(answer) ? answer : null, said);
  if (request.kind === "count") {
    const { options } = pending.listed, container = containerOf(said);
    const counted = { kind: "count" as const, before: request.intent, intent: withQuantity(request.intent, said) };
    // Bottles and cans were both listed: the container said now picks between them. One that wasn't listed needs a yes to the wine the answer points at.
    const picks = options.some((option) => option.kind === container) || (answer !== null && identifies({ ...answer, kind: undefined }));
    if (!inMl && container !== undefined && picks && options.some((option) => option.kind !== container)) {
      return { ...counted, followUp: followUpTo(pending, { ...(answer ?? blank()), kind: container }, said) };
    }
    return said.unit === null || said.unit === (inMl ? "ml" : askedKind(reply)) ? { ...counted, followUp } : askAgain(pending);
  }
  const { intent } = request;
  const joined = (unit: ReceivingIntentDraft["unit"]): Joinable => ({ kind: "receive", before: intent, followUp, intent: { ...receiveWith(intent, said), unit } });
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
  asksNothing(raw, fresh) || mayBeAName(fresh) || (/^\s*(?:no|nope)\b/i.test(raw) && fresh.kind !== "count" && fresh.kind !== "count_unclear" && fresh.kind !== "receive");

/** The request with the answer joined to it, or null when the message isn't an answer. */
function join(pending: Pending, raw: string, fresh: GuidedRequest): Joinable | null {
  if (pending.request.kind === "receive") return joinReceive(pending, raw, fresh);
  const { note: _, ...intent } = pending.request.intent;
  return joinText({ ...pending, request: { ...pending.request, intent } }, raw, fresh);
}

/** A reply about a delivery: what no wine can hold is read first, then the rest as an answer. */
function joinReceive(pending: Pending, raw: string, fresh: GuidedRequest): Joinable | null {
  const { request, question: { wants }, listed: { options } } = pending;
  if (request.kind !== "receive") return null;
  const isLine = options.some((option) => option.label === raw.trim().replace(/^-\s*/, ""));
  if (isLine || COUNTED.test(raw) || fresh.kind === "count" || (fresh.kind === "receive" && fresh.wineQuery !== "")) return joinText(pending, raw, fresh);
  const { text, intent, amount, unusable } = screenReply(raw, request.intent, options, wants);
  if (intent.refusal !== undefined) return { kind: "receive", intent };
  const next: Pending = { ...pending, request: { ...request, intent } };
  const wantsAmount = wants === "amount" || wants === "bottles";
  if (unusable && wantsAmount) return askAgain(next);
  if (!/[\p{L}\p{N}]/u.test(text)) {
    if (amount && wantsAmount) return joinAmount(next, amount);
    return wantsAmount ? askAgain(next) : joinAnswer(next, { answer: blank(), amount });
  }
  if (amount && !wantsAmount) {
    const read = readAnswer(text, { about: "receive", options, quantity: Number(amount.value), inMl: false, openWords: false });
    if (read && !read.amount) return joinAnswer(next, { answer: read.answer, amount });
  }
  return joinText(next, text, text === raw ? fresh : parseRequest(text));
}

function joinText(pending: Pending, raw: string, fresh: GuidedRequest): Joinable | null {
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
  // "I didn't count 4" answers nothing, and the count that is still open stays open.
  const nameless = pending.request.kind === "count" && (fresh.kind === "count_unclear" || (fresh.kind === "count" && !fresh.isThisRef && !fresh.wineTokens.some((word) => /\p{L}/u.test(word) && !/^magnums?$/.test(word))));
  if (wantsAmount && (nameless || ((asksNothing(text, fresh) || fresh.kind === "stock") && HOLDS_AMOUNT.test(text) && !asksSomething(text)))) return pending.request.kind === "receive" && namesMore(text) ? { kind: "receive", intent: { ...pending.request.intent, refusal: OTHER_WINE } } : askAgain(pending);
  return nameless ? joinAnswer(pending, { answer: { ...blank(), problem: "again" } }) : null;
}

function resolveOne(text: string, pending: Pending | null): ResolvedRequest {
  if (pending && CANCEL.test(text)) return { kind: "cancelled", about: pending.question.about };
  const fresh = parseRequest(text);
  const joined = pending ? join(pending, text, fresh) : null;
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

const sameWords = (one: string, other: string) => one.trim() !== "" && one.trim().toLowerCase() === other.trim().toLowerCase();

/** Whether the person said something else after a reply that was never answered. The same words sent again are still the answer to it. */
const movedOn = (unanswered: readonly string[] | undefined, next: string) => unanswered?.some((said) => !sameWords(said, next)) === true;

/** Replays the conversation's own words up to the latest message. Null when nobody has said anything. */
export function resolveRequest(messages: readonly ModelMessage[]): ResolvedRequest | null {
  const last = latestUserIndex(messages);
  if (last < 0) return null;
  let pending: Pending | null = null;
  for (let index = 0; index < last; index += 1) {
    if (messages[index].role !== "user") continue;
    let reply = "", unanswered: readonly string[] | undefined;
    for (let after = index + 1; messages[after].role !== "user"; after += 1) {
      if (messages[after].role === "assistant" && messages[after].callId === undefined) ({ text: reply, unanswered } = messages[after]);
    }
    const next = messages.findIndex((message, after) => after > index && message.role === "user");
    // What a clipped message went on to say is lost, such as a reference, so nothing is prepared from the rest of it.
    const clipped = Array.from(messages[index].text).length >= HISTORY_TEXT_LIMIT;
    pending = clipped || movedOn(unanswered, messages[next].text) ? null : openAfter(resolveOne(messages[index].text, pending), reply);
  }
  return resolveOne(messages[last].text, pending);
}
