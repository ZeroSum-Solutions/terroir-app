/**
 * Deterministic intent parser for the keyless guided demo model.
 * Classifies a user message into a wine search, a stock read, a count proposal, or help.
 */
import { alsoAWineQuestion, parseWineQuestion, type FindWinesIntent } from "./wine-finder/parse-wine-question";

export type StockIntent = {
  kind: "stock";
  rawQuery: string;
  wineTokens: string[];
  placeTokens: string[];
  isThisRef: boolean;
  /** "Which bottles are open?": only open bottles are wanted. */
  openOnly: boolean;
};

export type CountIntentDraft = {
  kind: "count";
  quantity: number;
  rawQuantity: string;
  unit: "sealed" | "ml";
  rawQuery: string;
  wineTokens: string[];
  placeTokens: string[];
  isThisRef: boolean;
  /**
   * Something else than single sealed bottles was counted: "packed" is a case, a pack or a size
   * ("2 cases", "6-pack", "2 magnums"), "open" is bottles that are counted by the ml left. Neither is a bottle count.
   */
  refuse?: "packed" | "open";
};

export type GuidedIntent = StockIntent | FindWinesIntent | CountIntentDraft | { kind: "help" };

const STOP_WORDS = new Set([
  "a", "an", "any", "are", "as", "at", "bottle", "bottles", "can", "case", "cases",
  "check", "count", "counted", "current", "currently", "do", "does", "exact", "for",
  "from", "got", "hand", "have", "here", "how", "i", "in", "inventory", "is", "it",
  "left", "list", "lot", "lots", "many", "me", "milliliter", "milliliters", "millilitre",
  "millilitres", "ml", "much", "now", "of", "on", "open", "package", "packages", "please",
  "remaining", "right", "sealed", "selected", "show", "sitting", "some", "stock", "stored", "tell", "the",
  "there", "this", "to", "us", "we", "what", "whats", "which", "wine", "wines",
]);

const QUESTION_PREFIX = /^\s*(?:what(?:'s|s|\s+is)?|how|is|are|do|does|show|list|check|tell)\b/i;
/** Every way a count is said. One pattern for all: a form known in one place only would be read as something else in another. */
export const COUNT_VERB = "(?:exact\\s+count|counted|count(?:\\s+as)?)(?:\\s+(?:just|only|exactly))*";
const COUNT_PATTERN = new RegExp(`\\b${COUNT_VERB}\\s+(-?\\d+(?:\\.\\d+)?)(?:[\\s-]*(ml|milliliters?|millilitres?)\\b|\\b)([\\s\\S]*)`, "i");
/** "of this", "of that bottle", "of it left": what is on the page, never a wine named before. What stands next to it (a vintage) is still a name. */
const PAGE_WORD = /\b(?:this|that|these|it)\b/i;
const PAGE_STRIP = /\b(?:of\s+)?(?:this|that|these|it)(?:\s+(?:bottle|wine|one)s?)?\b/gi;
/** What is not a bottle: a size or a pack count, wherever it is said, or a case or box word anywhere but at the start of a wine's name after "bottles of". */
const PACK_SIZE = /\b(?:\d+\s*[x\u00d7]\s*\d+|x\s*\d+|\d+[\s-]*packs?|(?:one|two|three|four|five|six|eight|ten|twelve)[\s-]*packs?|dozens?|magnums?|jeroboams?|half[\s-]*(?:bottles?|litres?|liters?)|halves|splits?)\b/i;
const PACK_WORD = /\b(?:cases?|packs?|packages?|packed|boxe?s?|crates?|cartons?)\b/i;
const BOTTLES_OF = /^\s*(?:(?:sealed|full|unopened|closed)\s+)?(?:bottles?|btls?)\s+of\b(?:\s+the)?/i;
const OPEN_BOTTLES = /\b(?:open|opened|half[\s-]full|partial)\b/i;
/** The number goes on: "2,5", "1,000", "2 × 12". Only its first part was read. */
const MORE_NUMBER = /^\s*[,.x×*\/]\s*\d/i;
/** "750 ml bottles", "375 ml sealed bottles": the size of bottles, not what is left in one. */
const ML_SIZE = /^\s*(?:bottles?|btls?)\b|\b(?:bottles|btls|sealed|unopened|closed|full)\b/i;
/** "The 2020 release of this wine", "this 2020 vintage": right after a year, with nothing but "of this" behind it, these say which year. In any other place they can be part of a name, as in "this Vintage Port". */
const YEAR_WORD = /(\b(?:19|20)\d{2}\s+)(?:vintage|release)\b(?=\s*(?:of\s+(?:this|that|these|it)\b|[.,;!?]|$))/gi;
const HELP_PREFIX = /^\s*(?:help|hi|hello|hey|thanks|thank\s+you|\?)\b/i;
const UNSUPPORTED_ACTION = /^\s*(?:order|transfer|delete|remove|pour|open|close|undo|confirm|reject)\b/i;
const STOCK_SIGNAL = /\b(?:what(?:['’]?s|\s+is)\s+in\s+(?!stock\b|here\b)|stock|inventory|on\s+hand|how\s+many|how\s+much|what(?:'s|s|\s+is)\s+here|what\s+do\s+we\s+have|do\s+we\s+have|any\b.+\bleft|in\s+bin|in\s+rack|in\s+cellar|in\s+bar|at\s+bin|at\s+rack|at\s+cellar|at\s+bar|bin|rack|cellar|bar|wine|wines|bottle|bottles|sealed|open|packages?|lots?|count)\b/i;
const OPEN_ONLY = /\bopen\b/i;
/** "Open Road Syrah": a capitalised word after "Open" is a name, and "open" is a word in it. "Open bottles" and "open wines" are the state. */
const OPEN_WORD = /\bOpen\s+([A-Z]\w*)/g;
export const OPEN_STATE_WORDS: ReadonlySet<string> = new Set(["bottle", "bottles", "wine", "wines", "one", "ones", "stock", "package", "packages", "lot", "lots"]);
/** A question about stock, where "Open Road" can only be a wine. Said as an order, "Open Nebbiolo" is a job. */
const NAME_FRAME = /\?\s*$|\b(?:do\s+we\s+have|have\s+we|how\s+(?:many|much)|in\s+stock|on\s+hand|is\s+there|are\s+there|any|what|which|show|find|stock\s+of|left)\b/i;
/** "Open" followed by a capitalised word that is not a state word, in any case ("Open Bottles" is the state). */
export function openNamed(text: string): boolean {
  return [...text.matchAll(OPEN_WORD)].some((found) => !OPEN_STATE_WORDS.has(found[1].toLowerCase()));
}
/** "Which bottles of Open Road are open?" asks for the state too, next to the name. */
const withoutOpenNames = (text: string) => text.replace(OPEN_WORD, (whole, next: string) => (OPEN_STATE_WORDS.has(next.toLowerCase()) ? whole : " "));
export const openNamedInQuestion = (text: string) => openNamed(text) && NAME_FRAME.test(text);
/** Whether "Open <Word>" at the start of a message is an order and not a name. Used by the redirect. */
export const isOpenOrder = (text: string) => !NAME_FRAME.test(text);
const NOT_OPEN_ONLY = /\b(?:sealed|unopened|closed)\b/i;
const THIS_REF = /\b(?:this|selected|current)\b/i;
const PLACE_CLAUSE = /\b(?:in|at)\s+(?!the\s+bottle\b|this\s+bottle\b|bottle\b|stock\b|hand\b|total\b)([^?,.;!]+)$/i;

export function normalizeText(text: string): string {
  return text
    .replace(/\b(what|where|there|here|that|it)['’]s\b/gi, "$1")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .normalize("NFC")
    .trim();
}

export function tokenize(text: string): string[] {
  const normalized = normalizeText(text);
  if (!normalized) return [];
  const keep = openNamed(text) ? "open" : undefined;
  return normalized.split(" ").filter((word) => word.length > 0 && (word === keep || !STOP_WORDS.has(word)));
}

export function tokenizePlace(text: string): string[] {
  const normalized = normalizeText(text);
  if (!normalized) return [];
  return normalized.split(" ").filter((word) => word.length > 0 && word !== "the" && word !== "my" && word !== "our");
}

function splitPlace(clause: string): { winePart: string; placePart: string } {
  const cleaned = clause.replace(/[?!.,;]+$/g, "").trim();
  const match = PLACE_CLAUSE.exec(cleaned);
  if (!match) return { winePart: cleaned, placePart: "" };
  return {
    winePart: cleaned.slice(0, match.index).trim(),
    placePart: match[1].trim(),
  };
}

/** Whether the number was said in anything but single bottles. Reads the whole message: a form known only after a number would be read as bottles elsewhere. */
function refusal(before: string, rest: string, unit: "sealed" | "ml", hyphen: boolean): CountIntentDraft["refuse"] {
  if (MORE_NUMBER.test(rest)) return "packed";
  if (unit === "ml") return hyphen || ML_SIZE.test(`${before} ${rest}`) || ML_SIZE.test(rest) ? "packed" : undefined;
  if (OPEN_BOTTLES.test(`${before} ${rest}`)) return "open";
  const name = BOTTLES_OF.test(rest) ? rest.replace(BOTTLES_OF, " ").replace(new RegExp(`^\\s*${PACK_WORD.source}`, "i"), " ") : rest;
  const said = `${before} ${name}`;
  return PACK_SIZE.test(said) || PACK_WORD.test(said) ? "packed" : undefined;
}

export function parseGuidedIntent(raw: string): GuidedIntent {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "help" };

  if (!QUESTION_PREFIX.test(trimmed)) {
    const countMatch = COUNT_PATTERN.exec(trimmed);
    if (countMatch) {
      const rawQuantity = countMatch[1];
      const unit: "sealed" | "ml" = countMatch[2] ? "ml" : "sealed";
      const rest = countMatch[3] ?? "";
      const { winePart, placePart } = splitPlace(rest);
      const named = PAGE_WORD.test(winePart) ? winePart.replace(YEAR_WORD, "$1") : winePart;
      // "375-ml" describes a bottle. An amount left in one is said "375 ml".
      const hyphen = /\d\s*-[\s-]*m/i.test(countMatch[0].slice(0, countMatch[0].length - rest.length));
      const refuse = refusal(trimmed.slice(0, countMatch.index), rest, unit, hyphen);
      return {
        kind: "count",
        quantity: Number(rawQuantity),
        rawQuantity,
        unit,
        rawQuery: trimmed,
        wineTokens: tokenize(named.replace(PAGE_STRIP, " ")),
        placeTokens: tokenizePlace(placePart),
        isThisRef: THIS_REF.test(trimmed) || PAGE_WORD.test(winePart),
        ...(refuse ? { refuse } : {}),
      };
    }
  }

  if (HELP_PREFIX.test(trimmed) || /\bwhat\s+can\s+you\s+do\b/i.test(trimmed) || (UNSUPPORTED_ACTION.test(trimmed) && !openNamedInQuestion(trimmed))) {
    return { kind: "help" };
  }

  // Before stock: "wine" alone is a stock word, and "which wine goes with lamb" is not about stock.
  const wineQuestion = parseWineQuestion(trimmed);
  if (wineQuestion) return wineQuestion;

  const { winePart, placePart } = splitPlace(trimmed.replace(/^no\s*,\s*/i, "")), byKind = alsoAWineQuestion(trimmed);
  // "Which Syrah is in the garage": a place makes it about stock.
  if (STOCK_SIGNAL.test(trimmed) || (byKind && placePart)) {
    return {
      kind: "stock",
      rawQuery: trimmed,
      wineTokens: tokenize(winePart),
      placeTokens: tokenizePlace(placePart),
      isThisRef: THIS_REF.test(trimmed),
      openOnly: OPEN_ONLY.test(withoutOpenNames(trimmed)) && !NOT_OPEN_ONLY.test(trimmed),
    };
  }

  return byKind ?? { kind: "help" };
}
