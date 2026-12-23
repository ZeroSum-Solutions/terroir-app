import { HISTORY_TEXT_LIMIT } from "@/domains/agents/conversation/conversation-state";
import type { ModelMessage } from "@/domains/agents/model";
import { latestUserIndex } from "../current-turn";
import { parseRequest, type GuidedRequest } from "../parse-request";
import type { Asked } from "../said/settle";
import { readAmount } from "../said/statement";
import { questionIn, type OpenQuestion } from "./questions";

/** A request that needs nothing said before it. */
export type StandsAlone = Exclude<GuidedRequest, { kind: "asked" }>;

/**
 * What the latest message asks for. It is an answer only when it is one of the
 * listed choices, or the amount that was asked for; anything else stands
 * alone. Only words cross from one turn to the next. No id is taken from
 * history: the caller reads the records again.
 */
export type ResolvedRequest = GuidedRequest | { kind: "cancelled"; about: OpenQuestion["about"] };

type Pending = OpenQuestion & { asked: Asked; /** The lines of the reply, as they were listed. */ lines: string[] };

const CANCEL = /^\s*(?:(?:ok|okay|actually|no|oh|please)[\s,]+)*(?:never\s*mind|nvm|(?:cancel|forget|stop|scrap|drop)(?:\s+(?:that|it|about\s+it|(?:(?:the|this|that|my)\s+)?(?:count|delivery|request|order|one)))?|skip\s+it|leave\s+it|nope|no|neither|none(?:\s+of\s+(?:them|those|these))?)(?:[\s,]+(?:thanks|thank\s+you|please))?[\s.!]*$/i;

const linesIn = (reply: string) => reply.split("\n").flatMap((line) => /^(?:-|\d+\.) (.+)$/.exec(line)?.[1] ?? []);

/** The request with the answer in it, or null when the message isn't one of the answers. */
function answer({ asked, wants, lines }: Pending, text: string): Asked | null {
  if (wants === "amount") {
    const answered = readAmount(text);
    return answered && { ...asked, answered };
  }
  const said = text.trim(), at = /^(\d{1,2})\.?$/.exec(said)?.[1];
  // A number that isn't on the list picks nothing, so the same question comes again.
  if (at !== undefined) return lines[Number(at) - 1] === undefined ? asked : { ...asked, picked: lines[Number(at) - 1] };
  const line = said.replace(/^(?:-|\d+\.)\s+/, "");
  return lines.includes(line) ? { ...asked, picked: line } : null;
}

function resolveOne(text: string, pending: Pending | null): ResolvedRequest {
  if (pending && CANCEL.test(text)) return { kind: "cancelled", about: pending.about };
  const answered = pending && answer(pending, text);
  return answered ? { kind: "asked", asked: answered } : parseRequest(text);
}

/** What is still open after `reply`, or null when it asked nothing. */
function openAfter(resolved: ResolvedRequest, reply: string): Pending | null {
  const question = questionIn(reply);
  if (!question || resolved.kind !== "asked" || resolved.asked.statement.kind !== question.about) return null;
  const { statement, picked } = resolved.asked, lines = linesIn(reply);
  // The amount is asked of one wine, and that wine is shown with the question.
  const settled = question.wants === "amount" && lines.length === 1 ? lines[0] : picked;
  return { ...question, lines, asked: { statement, ...(settled === undefined ? {} : { picked: settled }) } };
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
