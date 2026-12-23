import type { ModelMessage } from "@/domains/agents/model";
import { latestUserIndex } from "../current-turn";
import { normalizeText, type CountIntentDraft } from "../parse-intent";
import { parseRequest, type GuidedRequest } from "../parse-request";
import { parseUnitToken, parseWineDetails, type ReceivingIntentDraft } from "../receiving/receiving-handler";
import { questionIn, type OpenQuestion } from "./questions";
import { answerWords, bareAmount, takeAmount } from "./words";

/**
 * What the latest message asks for, read together with the conversation. A
 * short answer to one of this model's own questions is joined to the request
 * that led to it; anything else stands alone. Only words cross from one turn to
 * the next. No id is taken from history: the caller reads the records again.
 */
export type ResolvedRequest =
  | Exclude<GuidedRequest, { kind: "count" } | { kind: "receive" }>
  | { kind: "count"; intent: CountIntentDraft; answers: string[][]; lastReply?: string }
  | { kind: "receive"; intent: ReceivingIntentDraft }
  | { kind: "cancelled"; about: OpenQuestion["about"] };

type Joinable = Extract<ResolvedRequest, { kind: "count" } | { kind: "receive" }>;
type Pending = { request: Joinable; question: OpenQuestion; reply: string };

const MAX_ANSWER_WORDS = 14;
const CANCEL = /^\s*(?:(?:ok|okay|actually|no|oh)[\s,]+)*(?:never\s*mind|nvm|cancel(?:\s+(?:that|it))?|forget\s+(?:it|that|about\s+it)|stop|skip\s+it|leave\s+it|nope|no|neither|none(?:\s+of\s+(?:them|those|these))?)(?:[\s,]+(?:thanks|thank\s+you|please))?[\s.!]*$/i;
const YOU = "(?:i|we|you|they)\\b";
/** Openings and phrases that make a message its own question, even right after one of ours. */
const ASKS = new RegExp(`^\\s*(?:(?:and|so|ok|okay|but|also|hey|please|actually)[\\s,]+)*(?:what|whats|which|when|where|who|why|how|show|list|check|tell|any|is\\s+there|are\\s+(?:there|${YOU})|(?:do|did|have|can|could|should)\\s+${YOU})\\b`, "i");
const ASKS_ANYWHERE = /\b(?:in\s+stock|on\s+hand|how\s+(?:many|much)|(?:do|did|can)\s+we)\b|\bleft\s*\?/i;
/** Greetings and actions get the help text, as they do on their own. "Open bottle 1a2b3c" is one of our own option lines. */
const STANDS_ALONE = /^\s*(?:help|hi|hello|hey|thanks|thank\s+you|\?|order|transfer|delete|remove|pour|close|undo|confirm|reject|open\b(?!\s+(?:one|bottle)\b))\b/i;
const YEAR_ONLY = /^\s*(?:i\s+)?counted\s+(?:1[89]|2[01])\d{2}[\s.!]*$/i;

function isAnswer(text: string, fresh: GuidedRequest, reply: string): boolean {
  // One of the listed lines sent back whole.
  const line = text.trim().replace(/^-\s*/, "");
  if (reply.split("\n").includes(`- ${line}`)) return true;
  if (YEAR_ONLY.test(text)) return true;
  // "The latest delivery" can be an answer; "recent deliveries" is a question of its own.
  if (fresh.kind !== "stock" && fresh.kind !== "help" && !(fresh.kind === "deliveries" && !/deliveries|receipts|shipments|arrivals/i.test(text))) return false;
  return !ASKS.test(text) && !ASKS_ANYWHERE.test(text) && !STANDS_ALONE.test(text) && text.trim().split(/\s+/).length <= MAX_ANSWER_WORDS;
}

function joinCount(pending: Extract<Joinable, { kind: "count" }>, text: string, reply: string): Joinable {
  const { amount, rest } = pending.intent.unit === "sealed" ? takeAmount(text) : { rest: text };
  const words = answerWords(rest);
  return {
    kind: "count", lastReply: reply, answers: [...pending.answers, ...(words.length > 0 ? [words] : [])],
    intent: amount === undefined ? pending.intent : { ...pending.intent, rawQuantity: amount, quantity: Number(amount) },
  };
}

function joinReceive(intent: ReceivingIntentDraft, text: string, wants: OpenQuestion["wants"]): Joinable {
  const { amount, rest } = takeAmount(text);
  const container = /\b(cans?|kegs?|bag[\s-]*in[\s-]*box)\b/i.exec(rest);
  const { packageKind } = parseUnitToken(container?.[1]);
  const { wineQuery, ...fields } = parseWineDetails(container ? rest.replace(container[0], " ") : rest);
  const said = wineQuery.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word) && (answerWords(word).length > 0 || normalizeText(word) === ""));
  const before = wants === "new_words" && said.length > 0 ? [] : intent.wineQuery.split(" ");
  // A word said twice would ask the search for two of it.
  const fold = (word: string) => normalizeText(word) || word.toLowerCase();
  const words = [...new Map([...said, ...before].map((word) => [fold(word), word])).values()];
  return { kind: "receive", intent: { ...intent, ...fields, ...(packageKind ? { packageKind } : {}), wineQuery: words.join(" "), answered: true,
    ...(amount === undefined ? {} : { rawQuantity: amount, quantity: Number(amount), unit: "bottle" as const }) } };
}

/** The request with the answer joined to it, or null when the message isn't an answer. */
function join({ request, question, reply }: Pending, text: string, fresh: GuidedRequest): Joinable | null {
  if (question.wants === "amount") {
    const said = bareAmount(text);
    if (!said) return null;
    const amount = { rawQuantity: said.amount, quantity: Number(said.amount) };
    if (request.kind === "count") return said.ml && request.intent.unit !== "ml" ? null : { ...request, intent: { ...request.intent, ...amount } };
    return said.ml ? null : { kind: "receive", intent: { ...request.intent, ...amount, unit: "bottle" } };
  }
  if (!isAnswer(text, fresh, reply)) return null;
  return request.kind === "count" ? joinCount(request, text, reply) : joinReceive(request.intent, text, question.wants);
}

function resolveOne(text: string, pending: Pending | null): ResolvedRequest {
  if (pending && CANCEL.test(text)) return { kind: "cancelled", about: pending.question.about };
  const fresh = parseRequest(text);
  const joined = pending ? join(pending, text, fresh) : null;
  if (joined) return joined;
  return fresh.kind === "count" ? { kind: "count", intent: fresh, answers: [] }
    : fresh.kind === "receive" ? { kind: "receive", intent: fresh } : fresh;
}

/** What is still open after `reply`, or null when it asked nothing. */
function openAfter(request: ResolvedRequest, reply: string, before: Pending | null): Pending | null {
  const question = questionIn(reply);
  if (!question || (request.kind !== "count" && request.kind !== "receive") || request.kind !== question.about) return null;
  // The words that fitted nothing go; an amount said along with them stays.
  if (question.dropped && before?.request.kind === "count" && request.kind === "count") {
    return { request: { ...request, answers: before.request.answers }, question, reply };
  }
  if (question.dropped && before?.request.kind === "receive" && request.kind === "receive") {
    const { quantity, rawQuantity, unit } = request.intent;
    return { request: { kind: "receive", intent: { ...before.request.intent, quantity, rawQuantity, unit } }, question, reply };
  }
  return { request, question, reply };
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
    pending = openAfter(resolveOne(messages[index].text, pending), reply, pending);
  }
  return resolveOne(messages[last].text, pending);
}
