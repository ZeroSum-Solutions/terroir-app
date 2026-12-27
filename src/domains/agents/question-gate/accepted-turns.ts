import { readQuestion, type Reading } from "./read-question";
import type { NameBook } from "./recorded-names";

/** An earlier turn, oldest first. Without `accepted` it counts as refused, whatever it says: older turns have no mark. */
type EarlierTurn = Readonly<{ personText: string; accepted?: true }>;

/**
 * The earlier turns a live model may be shown with this question, or null when
 * the question is refused. A mark only lets a turn be read: every accepted
 * question is read again here, whole, against the accepted one before it. One
 * that doesn't pass now is left out, and ends what a follow-up could go on with.
 */
export function acceptedTurns<Turn extends EarlierTurn>(turns: readonly Turn[], message: string, book: NameBook): Turn[] | null {
  let last: Reading | null = null;
  const kept = turns.filter((turn) => {
    if (turn.accepted !== true) return false;
    last = readQuestion(turn.personText, book, last);
    return last !== null;
  });
  return readQuestion(message, book, last) ? kept : null;
}
