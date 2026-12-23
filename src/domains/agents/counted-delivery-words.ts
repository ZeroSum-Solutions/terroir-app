/** What to do with bottles a count can't take. Stock may show them already, so nobody is told to receive what they "still have". */
export const RECEIVE_ONLY_MISSING = "Check what stock shows now, including a delivery that replaced this one, and receive only bottles that stock doesn’t show.";
/** What a counted delivery allows (0188). Said wherever taking back or changing a receipt is offered or refused. */
export const COUNTED_DELIVERY_WORDS = "While a confirmed count still includes a delivery, it can’t be taken back or changed, not even its reference. "
  + `If the assistant made that count and it can still be undone, undo it first. Otherwise count what is really there. ${RECEIVE_ONLY_MISSING}`;
