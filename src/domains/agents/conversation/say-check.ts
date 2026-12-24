/**
 * Deterministic checks on the words the model says. No model reads them and no
 * retry spends the turn's fault budget: a reply either passes, or a fixed
 * sentence is shown in its place.
 *
 * - Internal tokens (`ref_N`, record ids) are stripped.
 * - A figure in the reply must appear in a tool result of this turn, or in
 *   something the person wrote. A count of rows a tool returned also counts.
 * - A claim that something was saved, received, poured or counted is refused:
 *   an answer never wrote anything (only a proposal does, and it ends the turn).
 * - Text after `KNOWLEDGE_LABEL` may hold wine facts, so figures there are not
 *   checked, but it may not state what the venue holds or what anything costs.
 */
export const KNOWLEDGE_LABEL = "General wine knowledge, not from your records:";

export const SAY_REPLACED_TEXT = "I can’t back that reply with your records, so I’m not showing it. Open the screen for the exact figures.";
export const SAY_EMPTY_TEXT = "I didn’t get an answer to that. Please ask again.";

export type SayCheckReason = "figure" | "claim" | "knowledge" | "empty";
export type SayChecked = { text: string; replaced?: SayCheckReason };

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const REF_TOKEN = /\bref_[A-Za-z0-9_-]+\b/g;
const NUMBER = /(?<![A-Za-z0-9_])\d[\d,]*(?:\.\d+)?/g;
const LIST_MARKER = /^[ \t]*\d{1,2}[.)][ \t]+/gm;

const WORDS: Readonly<Record<string, number>> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14,
  fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70,
  eighty: 80, ninety: 90, hundred: 100, dozen: 12,
};
const WORD_COUNT = new RegExp(
  `\\b(${Object.keys(WORDS).join("|")})\\b(?:\\s+(?:more|other|full|whole|sealed|open|opened))?\\s+(?:bottles?|cases?|units?|magnums?|glasses?|pours?|packages?|left|remaining|in stock|on hand)\\b`,
  "gi",
);

const normal = (figure: string): string => String(Number.parseFloat(figure.replace(/,/g, "")));

/** Strips ids and tokens, and the empty brackets they leave. */
export function stripInternalTokens(text: string): string {
  return text.replace(UUID, "").replace(REF_TOKEN, "").replace(/\(\s*\)|\[\s*\]/g, "").replace(/[ \t]{2,}/g, " ").replace(/ +([,.;:!?])/g, "$1").trim();
}

function figuresIn(text: string): string[] {
  return [...stripInternalTokens(text).replace(LIST_MARKER, "").matchAll(NUMBER)].map((found) => normal(found[0])).filter((figure) => figure !== "NaN");
}

/** What a reply may say figures from: this turn's tool results and what the person wrote. */
export type SayGrounding = {
  addTool(data: unknown, evidence: readonly { label?: string }[]): void;
  addPerson(text: string): void;
  has(figure: string): boolean;
};

export function sayGrounding(): SayGrounding {
  const known = new Set<string>();
  const addText = (text: string) => figuresIn(text).forEach((figure) => known.add(figure));
  const walk = (value: unknown, depth: number): void => {
    if (depth > 12) return;
    if (typeof value === "number") known.add(normal(String(value)));
    else if (typeof value === "string") addText(value);
    else if (Array.isArray(value)) {
      known.add(String(value.length));
      value.forEach((item) => walk(item, depth + 1));
    } else if (typeof value === "object" && value !== null) Object.values(value).forEach((item) => walk(item, depth + 1));
  };
  return {
    addTool(data, evidence) {
      walk(data, 0);
      evidence.forEach((entry) => typeof entry.label === "string" && addText(entry.label));
    },
    addPerson: addText,
    has: (figure) => known.has(figure),
  };
}

/** Something saved, received, poured, counted or changed, said as done. */
const DONE = "saved|recorded|received|poured|counted|logged|updated|adjusted|deducted|written off|written|submitted|changed|stored|registered|booked|marked|set";
const CLAIMS = [
  new RegExp(`\\b(?:i|we)(?:'ve|’ve| have|'ll have| had)?\\s+(?:just\\s+|now\\s+|already\\s+)?(?:${DONE})\\b`, "i"),
  new RegExp(`\\b(?:has|have|had|was|were|is|are|been|now)\\s+(?:been\\s+)?(?:now\\s+|already\\s+|successfully\\s+)?(?:${DONE})\\b`, "i"),
  /\b(?:done|all set)\b\s*[—–:,.-]?\s*(?:i|the|it|your|\d)/i,
];
const NEGATED = /\b(?:not|never|no|nothing|none|cannot|can’t|can't|haven’t|haven't|hasn’t|hasn't|wasn’t|wasn't|isn’t|isn't|aren’t|aren't|didn’t|didn't|won’t|won't|until|unless|before|if|once|when)\b[^.!?\n]{0,40}$/i;

function claimsAWrite(text: string): boolean {
  for (const pattern of CLAIMS) {
    const global = new RegExp(pattern.source, "gi");
    for (const found of text.matchAll(global)) {
      if (!NEGATED.test(text.slice(Math.max(0, found.index - 60), found.index))) return true;
    }
  }
  return false;
}

/** What only the records can say: how much the venue holds, or what anything costs. */
const VENUE_FACT = new RegExp(
  [
    "\\b\\d[\\d,.]*\\s*(?:bottles?|btls?|cases?|units?|magnums?)\\b",
    "\\b(?:bottles?|cases?)\\s+(?:left|remaining|in stock|on hand)\\b",
    "\\b(?:in|out of) stock\\b",
    "\\bon hand\\b",
    "\\bsold out\\b",
    "\\b(?:on|in) (?:your|our|the) (?:list|cellar|shelf|shelves|racks?|menu)\\b",
    "\\b(?:we|you)(?:'ve|’ve| have| carry| stock| pour| hold| own)\\b",
    "\\b(?:we|you)(?:'re|’re| are) (?:out|low|running)\\b",
    "[$€£]\\s*\\d",
    "\\b\\d[\\d,.]*\\s*(?:dollars?|euros?|usd|eur|gbp)\\b",
    "\\bpar level\\b",
  ].join("|"),
  "i",
);

function ungroundedFigure(text: string, grounding: SayGrounding): boolean {
  if (figuresIn(text).some((figure) => !grounding.has(figure))) return true;
  return [...text.matchAll(WORD_COUNT)].some((found) => !grounding.has(String(WORDS[found[1].toLowerCase()])));
}

/** Runs every check on one reply. A reply that fails any is replaced whole. */
export function checkSay(raw: string, grounding: SayGrounding): SayChecked {
  const text = stripInternalTokens(raw);
  if (!text) return { text: SAY_EMPTY_TEXT, replaced: "empty" };
  const at = text.indexOf(KNOWLEDGE_LABEL);
  const records = at < 0 ? text : text.slice(0, at);
  const knowledge = at < 0 ? "" : text.slice(at + KNOWLEDGE_LABEL.length);
  if (claimsAWrite(text)) return { text: SAY_REPLACED_TEXT, replaced: "claim" };
  if (ungroundedFigure(records, grounding)) return { text: SAY_REPLACED_TEXT, replaced: "figure" };
  if (at >= 0 && VENUE_FACT.test(knowledge)) return { text: SAY_REPLACED_TEXT, replaced: "knowledge" };
  return { text };
}
