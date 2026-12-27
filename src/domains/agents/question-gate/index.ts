import type { ModelMessage } from "../model/port";
import { readQuestion } from "./read-question";
import { NameBook, type VenueNames } from "./recorded-names";
import { QUESTION_REFUSED_TEXT } from "./refusal";

export { readQuestion, type Reading } from "./read-question";
export { NameBook, type VenueNames } from "./recorded-names";
export { QUESTION_REFUSED_TEXT } from "./refusal";

export type GateInput = Readonly<{
  /** The conversation so far, the question being answered now included. */
  messages: readonly ModelMessage[];
  /** Whether this conversation holds a refused question older than `messages` goes back. */
  refusedEarlier?: boolean;
  /** Questions in this conversation that never got an answer, so `messages` leaves them out. */
  unanswered?: readonly string[];
  /** Reads the venue's names. Asked only when a word is not a plain word of the trade; null when this person may not see them. */
  readNames(): Promise<VenueNames | null>;
}>;

/** `held` names the messages, by index, that no provider may be shown: a refused question and its reply. */
export type GateVerdict = Readonly<{ allowed: boolean; held: ReadonlySet<number> }>;

/**
 * Whether the live model may be asked the last question. Once a question was
 * refused, a follow-up is refused for the rest of the conversation, because
 * "And the Merlot?" goes on with it and says nothing of what it was. A question
 * that is whole on its own is still taken.
 */
export async function gateQuestion({ messages, refusedEarlier = false, unanswered = [], readNames }: GateInput): Promise<GateVerdict> {
  let names: NameBook | null | undefined;
  const read = async (text: string) => {
    const reading = readQuestion(text, null);
    if (reading !== "unnamed") return reading;
    if (names === undefined) {
      const found = await readNames();
      names = found && new NameBook(found);
    }
    return names ? readQuestion(text, names) : "other";
  };
  const asked = messages.flatMap((message, index) => (message.role === "user" ? [index] : []));
  const current = asked.at(-1);
  if (current === undefined) return { allowed: false, held: new Set() };
  const held = new Set<number>();
  let refused = refusedEarlier;
  // One that failed may still have been a question to refuse, and a follow-up can't skip over it.
  for (const text of unanswered) refused = refused || await read(text) === "other";
  for (const index of asked.slice(0, -1)) {
    const reply = messages[index + 1]?.role === "assistant" ? messages[index + 1].text : null;
    const reading = reply === QUESTION_REFUSED_TEXT ? "other" : await read(messages[index].text);
    // The question an old follow-up went on with may be older than the history that is kept.
    if (reading === "whole" || reading === "follow_up" && !refused) continue;
    refused = true;
    held.add(index);
    if (reply !== null) held.add(index + 1);
  }
  const reading = await read(messages[current].text);
  return { allowed: reading === "whole" || reading === "follow_up" && !refused && asked.length > 1, held };
}
