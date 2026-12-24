/**
 * The word checks of say-check.ts: a reply that says something was saved,
 * received, poured or counted, and venue facts after the knowledge label.
 * Plain pattern checks over one reply, no model.
 */

/** Markdown marks removed before a scan, so "**saved**" reads as "saved". */
export const plainText = (text: string): string => text.replace(/[*_`~#>]+/g, "").replace(/[ \t]+/g, " ").trim();

const ACTIVE = "saved|recorded|received|poured|counted|logged|updated|adjusted|deducted|written off|submitted|registered|booked|stored|marked|changed|set";
/** What a passive "was X" can mean without describing history: a smaller list, so "stored" or "set" in advice never counts. */
const PASSIVE = "saved|recorded|received|poured|counted|logged|updated|adjusted|deducted|written off|submitted";
const ADVERBS = "(?:(?:just|now|already|also|successfully|safely|gone ahead and|\\w+ly)\\s+)*";

const FIRST_PERSON = new RegExp(`\\b(?:i|we)(?:'ve|’ve|\\s+have|'ll have|\\s+had)?\\s+${ADVERBS}(?:${ACTIVE})\\b`, "gi");
const PERFECT = new RegExp(`\\b(?:has|have|had)\\s+${ADVERBS}been\\s+${ADVERBS}(?:${PASSIVE})\\b`, "gi");
/** "It's saved", "was saved". These also describe records ("6 bottles were received on Monday"), so they are guarded. */
const IS_DONE = new RegExp(`(?:\\b(?:is|are|was|were)|'s|’s)\\s+${ADVERBS}(?:${PASSIVE})\\b`, "gi");
/** "Saved your count." and "Delivery received." */
const LEAD = new RegExp(`^(?:${PASSIVE})\\b`, "i");
const TRAILING = new RegExp(`^(?:[a-z']+\\s+){0,3}(?:${PASSIVE})\\s*[.!]*$`, "i");
const BARE_DONE = /^(?:done|all set)\b/i;

/** A past-time anchor after the verb means the sentence reports recorded history, not an action just taken. */
const HISTORY = /\b(?:on|at|by|in|during|since|from|yesterday|today|tonight|earlier|ago|last|this (?:morning|week|month|year|afternoon|evening)|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{4}-\d{2})\b/i;
const NEGATION = /\b(?:not|never|nothing|none|cannot|can't|can’t|unable|without)\b|n['’]t\b/i;
const CONDITION = /^(?:once|when|if|after|before|until|unless|as soon as|whenever)\b/i;

function negatedBefore(clause: string, at: number): boolean {
  const words = clause.slice(0, at).trim().split(/\s+/).filter(Boolean).slice(-4).join(" ");
  return NEGATION.test(words);
}

function sentenceClaims(sentence: string): boolean {
  const lead = sentence.trim();
  if (!lead || CONDITION.test(lead)) return false;
  if (BARE_DONE.test(lead) && !/\b(?:not|n['’]t)\b/i.test(lead)) return true;
  for (const clause of lead.split(/[,;:—–]/)) {
    const part = clause.trim();
    if (!part) continue;
    if (!NEGATION.test(part) && (LEAD.test(part) || TRAILING.test(part))) return true;
    for (const pattern of [FIRST_PERSON, PERFECT]) {
      for (const found of part.matchAll(new RegExp(pattern.source, "gi"))) if (!negatedBefore(part, found.index)) return true;
    }
    for (const found of part.matchAll(new RegExp(IS_DONE.source, "gi"))) {
      const startsWithFigure = /^\W*\d/.test(lead);
      if (!negatedBefore(part, found.index) && !startsWithFigure && !HISTORY.test(part.slice(found.index + found[0].length))) return true;
    }
  }
  return false;
}

/** Whether a reply says something was saved, received, poured or counted, as a thing done. */
export function claimsAWrite(raw: string): boolean {
  return plainText(raw).split(/(?<=[.!?])\s+|\n/).some(sentenceClaims);
}

/** What only the records can say: what the venue holds, offers or pays. */
const VENUE_FACT = new RegExp(
  [
    `\\b(?:\\d[\\d,.]*|no|few|some|many|only)\\s+(?:\\w+\\s+){0,2}(?:left|remaining|in stock|on hand)\\b`,
    `\\b(?:in|out of) stock\\b`,
    `\\bon hand\\b`,
    `\\bsold out\\b`,
    `\\bavailable (?:here|today|tonight|by the (?:glass|bottle))\\b`,
    `\\bby the glass\\b`,
    `\\b(?:on|in) (?:your|our) (?:list|cellar|shelf|shelves|racks?|menu)\\b`,
    `\\b(?:we|you)(?:'ve|’ve)?\\s+(?:have|got|carry|stock|pour|hold|own)\\b(?!\\s+to\\b)`,
    `\\b(?:we|you)(?:'re|’re| are) (?:out|low|running)\\b`,
    `[$€£]\\s*\\d`,
    `\\b(?:usd|eur|gbp)\\s*\\d`,
    `\\b\\d[\\d,.]*\\s*(?:dollars?|euros?|usd|eur|gbp)\\b`,
    `\\b(?:price|prices|priced|costs?)\\b[^.!?]*\\d`,
    `\\bpar level\\b`,
  ].join("|"),
  "i",
);

/** Whether knowledge text states what the venue holds or what anything costs. */
export function statesVenueFact(knowledge: string): boolean {
  return VENUE_FACT.test(plainText(knowledge));
}
