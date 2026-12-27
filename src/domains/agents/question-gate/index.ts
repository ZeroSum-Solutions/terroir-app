import type { ModelMessage } from "../model/port";
import { nameSets, readQuestion, type Reading, type VenueNames } from "./read-question";

export type { VenueNames } from "./read-question";
export { QUESTION_REFUSED_TEXT } from "./refusal";

export type GateInput = Readonly<{
  /** The conversation so far, the question being answered now included. An earlier question the assistant took carries `accepted`. */
  messages: readonly ModelMessage[];
  /** Whether a question between the last of the history and this one never got an answer. */
  unansweredBefore?: boolean;
  /** Reads the venue's names, at least every one that shares a word with `said`. Null when this person may not see them; a throw ends the turn. */
  readNames(said: string): Promise<VenueNames | null>;
}>;

/** `shown` holds the indexes of the messages a provider may see: accepted questions, their answers and this question. */
export type GateVerdict = Readonly<{ allowed: boolean; shown: ReadonlySet<number> }>;

/**
 * Whether the live model may be asked the last question. Every earlier question
 * is refused unless it is marked accepted and still reads as one now. A
 * follow-up needs the question right before it to be such a one.
 */
export async function gateQuestion({ messages, unansweredBefore = false, readNames }: GateInput): Promise<GateVerdict> {
  const questions = messages.flatMap((message, index) => (message.role === "user" ? [index] : []));
  const looked = questions.filter((index) => index === questions.at(-1) || messages[index].accepted).map((index) => messages[index].text);
  let names: ReturnType<typeof nameSets> | null | undefined;
  const read = async (text: string, mayFollow: boolean) => {
    const reading = readQuestion(text, null, mayFollow);
    if (reading !== "unnamed") return reading;
    if (names === undefined) {
      const found = await readNames(looked.join("\n"));
      names = found && nameSets(found);
    }
    return names === null ? "other" : readQuestion(text, names, mayFollow);
  };
  const shown = new Set<number>();
  // The first question in view may itself go on from an accepted one that is too old to be here.
  let before = questions.length > 1;
  for (const index of questions) {
    const now = index === questions.at(-1), { text, accepted } = messages[index];
    if (now && unansweredBefore) before = false;
    const reading: Reading = now || accepted ? await read(text, before) : "other";
    before = reading === "whole" || reading === "follow_up";
    if (!before) continue;
    shown.add(index);
    if (!now && messages[index + 1]?.role === "assistant") shown.add(index + 1);
  }
  return { allowed: before, shown };
}
