import type { ModelMessage } from "@/domains/agents/model";
import { latestUserIndex } from "../current-turn";
import type { CountIntentDraft } from "../parse-intent";
import { parseRequest, type GuidedRequest } from "../parse-request";
import type { ReceivingIntentDraft } from "../receiving/receiving-handler";
import { bareAmount, isYear, type SaidAmount } from "./amounts";
import { identifies, namesWine, phraseWords, readAnswer, type Answer, type ReadAnswer } from "./answer";
import { listedFits, type FollowUp } from "./choose";
import { optionsIn, wordsOf, type Listed } from "./options";
import { questionIn, type OpenQuestion } from "./questions";

/**
 * What the latest message asks for, read together with the conversation. A
 * short answer to one of this model's own questions is joined to the request
 * that led to it; anything else stands alone. Only words cross from one turn to
 * the next. No id is taken from history: the caller reads the records again.
 */
export type ResolvedRequest =
  | Exclude<GuidedRequest, { kind: "count" } | { kind: "receive" }>
  | { kind: "count"; intent: CountIntentDraft; followUp?: FollowUp }
  | { kind: "receive"; intent: ReceivingIntentDraft; followUp?: FollowUp; /** Holds words only the wine list can vouch for. */ tentative?: true }
  | { kind: "cancelled"; about: OpenQuestion["about"] };

type Joinable = Extract<ResolvedRequest, { kind: "count" } | { kind: "receive" }>;
type Pending = { request: Joinable; question: OpenQuestion; reply: string; listed: Listed; earlier: readonly Answer[]; refused: readonly string[] };

const THING = "(?:count|delivery|request|order|one)";
const CANCEL = new RegExp("^\\s*(?:(?:ok|okay|actually|no|oh|please)[\\s,]+)*(?:never\\s*mind|nvm|"
  + `(?:cancel|forget|stop|scrap|drop)(?:\\s+(?:that|it|about\\s+it|(?:(?:the|this|that|my)\\s+)?${THING}))?|`
  + "skip\\s+it|leave\\s+it|nope|no|neither|none(?:\\s+of\\s+(?:them|those|these))?)(?:[\\s,]+(?:thanks|thank\\s+you|please))?[\\s.!]*$", "i");

const MAX_OPEN_WORDS = 8;

function withQuantity<T extends { quantity: number; rawQuantity: string }>(intent: T, amount: SaidAmount | undefined): T {
  return amount ? { ...intent, rawQuantity: amount.value, quantity: Number(amount.value) } : intent;
}

function followUpTo(pending: Pending, answer: Answer | null): FollowUp {
  const { options, cut } = pending.listed;
  const only = options.length === 1 && !cut ? options[0] : undefined;
  const refuses = only !== undefined && answer !== null && answer.no && identifies(answer) && listedFits({ listed: options }, answer).length === 0;
  return { listed: options, cut, answer, earlier: pending.earlier, refused: refuses ? [...pending.refused, only.label] : pending.refused };
}

function joinAnswer(pending: Pending, { answer, amount }: ReadAnswer): Joinable {
  const { request } = pending;
  const followUp = followUpTo(pending, answer);
  if (request.kind === "count") return { kind: "count", intent: withQuantity(request.intent, amount), followUp };
  return { kind: "receive", followUp, intent: receiveWith(request.intent, answer, amount) };
}

/** The amount and the reference an answer gives. A reference already set is never replaced. */
function receiveWith(intent: ReceivingIntentDraft, answer: Answer, amount: SaidAmount | undefined): ReceivingIntentDraft {
  return {
    ...withQuantity(intent, amount), ...(amount ? { unit: amount.unit === "case" ? "case" as const : "bottle" as const } : {}),
    ...(answer.sourceRef !== undefined && intent.sourceRef === undefined ? { sourceRef: answer.sourceRef } : {}),
  };
}

const yearOf = ({ vintages }: Answer): number | "NV" | undefined => {
  const said = vintages.filter((year) => year !== "unknown").at(-1);
  return said === undefined ? undefined : said === "nv" ? "NV" : Number(said);
};

/** The request without its wine. */
function bareRequest({ quantity, rawQuantity, unit, sourceRef, rawQuery }: ReceivingIntentDraft): ReceivingIntentDraft {
  return { kind: "receive", quantity, rawQuantity, unit, rawQuery, wineQuery: "", ...(sourceRef ? { sourceRef } : {}) };
}

/** The wine said over again. A new name brings its own vintage, size and container; the amount and the reference stay. */
function joinNewWords(intent: ReceivingIntentDraft, listed: Listed, { answer, amount }: ReadAnswer): Joinable {
  const kept = receiveWith(intent, answer, amount);
  const line = answer.label === undefined ? undefined : listed.options.find((option) => option.label === answer.label);
  if (line) return { kind: "receive", intent: { ...bareRequest(kept), ...wordsOf(line) } };
  if (answer.unclear) return { kind: "receive", intent };
  const vintage = yearOf(answer);
  const fields = {
    ...(vintage === undefined ? {} : { vintage }), ...(answer.volumeMl === undefined ? {} : { volumeMl: answer.volumeMl }),
    ...(answer.kind === undefined ? {} : { packageKind: answer.kind }),
  };
  if (!namesWine(answer)) return { kind: "receive", intent: { ...kept, ...fields } };
  return {
    kind: "receive", ...(answer.tentative ? { tentative: true as const } : {}),
    intent: { ...bareRequest(kept), wineQuery: phraseWords(answer), ...fields },
  };
}

/** What the cases question asked for: "so say how many cans arrived". */
function askedKind(reply: string): SaidAmount["unit"] {
  const word = /so say how many (bottles|cans|kegs|boxes) arrived/.exec(reply)?.[1];
  return word === "cans" ? "can" : word === "kegs" ? "keg" : word === "boxes" ? "bag_in_box" : word ? "bottle" : null;
}

/** An amount given in answer to a question about the amount. One in the wrong unit is not used, so the question comes again. */
function joinAmount(pending: Pending, said: SaidAmount): Joinable {
  const { request, question, reply } = pending;
  const followUp = followUpTo(pending, null);
  const askAgain: Joinable = { ...request, followUp };
  if (said.unit === null && isYear(said.value)) return askAgain;
  if (request.kind === "count") {
    const wanted = request.intent.unit === "ml" ? "ml" : "bottle";
    return said.unit === null || said.unit === wanted ? { kind: "count", intent: withQuantity(request.intent, said), followUp } : askAgain;
  }
  if (said.unit === "ml") return askAgain;
  const { intent } = request;
  if (said.unit === "case") return { kind: "receive", intent: { ...withQuantity(intent, said), unit: "case" }, followUp };
  if (question.wants === "bottles") {
    return said.unit === null || said.unit === askedKind(reply) ? { kind: "receive", intent: { ...withQuantity(intent, said), unit: "bottle" }, followUp } : askAgain;
  }
  // A bare number keeps the unit said before it: "2" after "0 cases" is 2 cases.
  if (said.unit === null) return { kind: "receive", intent: withQuantity(intent, said), followUp };
  if (intent.packageKind !== undefined && intent.packageKind !== said.unit) return askAgain;
  return { kind: "receive", intent: { ...withQuantity(intent, said), unit: "bottle", packageKind: said.unit }, followUp };
}

/** The request with the answer joined to it, or null when the message isn't an answer. */
function join(pending: Pending, text: string, fresh: GuidedRequest): Joinable | null {
  const { request, question, listed } = pending;
  // A count said while a delivery is open is a count of its own.
  if (request.kind === "receive" && /\bcount(?:ed|ing)?\b/i.test(text)) return null;
  const wantsAmount = question.wants === "amount" || question.wants === "bottles";
  const bare = wantsAmount ? bareAmount(text) : null;
  if (bare) return joinAmount(pending, bare);

  const inMl = request.kind === "count" && request.intent.unit === "ml";
  const openWords = (listed.cut || question.wants === "new_words") && fresh.kind === "help" && text.trim().split(/\s+/).length <= MAX_OPEN_WORDS;
  const read = readAnswer(text, { about: request.kind, options: listed.options, quantity: request.intent.quantity, inMl, openWords });
  if (!read) return null;
  if (wantsAmount) {
    // "12 bottles of the 2019": the amount asked for, with the wine said again.
    if (!read.amount) return null;
    const joined = joinAmount(pending, read.amount);
    return { ...joined, followUp: followUpTo(pending, identifies(read.answer) ? read.answer : null) };
  }
  if (question.wants === "new_words" && request.kind === "receive") return joinNewWords(request.intent, listed, read);
  return joinAnswer(pending, read);
}

function resolveOne(text: string, pending: Pending | null): ResolvedRequest {
  if (pending && CANCEL.test(text)) return { kind: "cancelled", about: pending.question.about };
  const fresh = parseRequest(text);
  const joined = pending ? join(pending, text, fresh) : null;
  if (joined) return joined;
  return fresh.kind === "count" ? { kind: "count", intent: fresh } : fresh.kind === "receive" ? { kind: "receive", intent: fresh } : fresh;
}

/** What is still open after `reply`, or null when it asked nothing. */
function openAfter(request: ResolvedRequest, reply: string): Pending | null {
  const question = questionIn(reply);
  if (!question || (request.kind !== "count" && request.kind !== "receive") || request.kind !== question.about) return null;
  const { answer, earlier = [], refused = [] } = request.followUp ?? {};
  // An answer that was not used is left out. After a wine is shown for a yes, new words start over.
  const kept = question.wants === "confirm" ? [] : question.dropped || !answer || !identifies(answer) ? earlier : [...earlier, answer];
  return { request, question, reply, listed: optionsIn(reply), earlier: kept, refused };
}

/** Replays the conversation's own words up to the latest message. Null when nobody has said anything. */
export function resolveRequest(messages: readonly ModelMessage[]): ResolvedRequest | null {
  const last = latestUserIndex(messages);
  if (last < 0) return null;
  let pending: Pending | null = null;
  for (let index = 0; index < last; index += 1) {
    if (messages[index].role !== "user") continue;
    let reply = "";
    for (let after = index + 1; messages[after].role !== "user"; after += 1) {
      if (messages[after].role === "assistant" && messages[after].callId === undefined) reply = messages[after].text;
    }
    pending = openAfter(resolveOne(messages[index].text, pending), reply);
  }
  return resolveOne(messages[last].text, pending);
}
