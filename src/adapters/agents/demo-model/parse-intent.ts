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
  /** Said in cases, cans or the like, or as open bottles: the number is not one of single sealed bottles. */
  notSingles: boolean;
  /** Words of the name that are also a pack or "open", as in "Case Basse". No other word finds or rules out a wine for them. */
  nameWords: string[];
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
const COUNT_PATTERN = new RegExp(`\\b${COUNT_VERB}\\s+(-?\\d+(?:\\.\\d+)?)(?:\\s*(ml|milliliters?|millilitres?)\\b|\\b)(.*)`, "i");
/** "4 bottles of this", "of that bottle": what is on the page, never a wine named before. */
const PAGE_REF = /\bof\s+(?:this|that|these|it)(?:\s+(?:bottle|wine|one)s?)?\s*$/i;
/** What a count can't be given in. A number of these is never multiplied or taken for a number of bottles. */
const NOT_SINGLE = /\b(?:cases?|box(?:es)?|crates?|cartons?|packs?|kegs?|cans?|open(?:ed)?)\b/gi;
/** "The open Nebbiolo" and "the open bottle" describe what is left in ml. "Open Road" is a name. */
const DESCRIBES_OPEN = /\b(?:the|an?|this|that|my|our)\s+open\b|\bopen\s+(?:bottle|one)s?\b/gi;
const HELP_PREFIX = /^\s*(?:help|hi|hello|hey|thanks|thank\s+you|\?)\b/i;
const UNSUPPORTED_ACTION = /^\s*(?:order|transfer|delete|remove|pour|open|close|undo|confirm|reject)\b/i;
const STOCK_SIGNAL = /\b(?:stock|inventory|on\s+hand|how\s+many|how\s+much|what(?:'s|s|\s+is)\s+here|what\s+do\s+we\s+have|do\s+we\s+have|any\b.+\bleft|in\s+bin|in\s+rack|in\s+cellar|in\s+bar|at\s+bin|at\s+rack|at\s+cellar|at\s+bar|bin|rack|cellar|bar|wine|wines|bottle|bottles|sealed|open|packages?|lots?|count)\b/i;
const OPEN_ONLY = /\bopen\b/i;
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
  return normalized.split(" ").filter((word) => word.length > 0 && !STOP_WORDS.has(word));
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

/**
 * The words before "of" say what was counted; the words after it name the wine.
 * Without an "of" they can't be told apart, so a pack word is taken for the unit.
 */
function readCounted(winePart: string, unit: CountIntentDraft["unit"]): Pick<CountIntentDraft, "wineTokens" | "notSingles" | "nameWords"> {
  const of = winePart.search(/\bof\b/i);
  const [head, name] = of < 0 ? [winePart, ""] : [winePart.slice(0, of), winePart.slice(of)];
  const counted = unit === "sealed" ? head.replace(NOT_SINGLE, " ") : head;
  const named = unit === "ml" ? name.replace(DESCRIBES_OPEN, " ") : name;
  return {
    wineTokens: PAGE_REF.test(winePart) ? [] : tokenize(`${counted} ${name}`),
    notSingles: counted !== head,
    nameWords: (named.match(NOT_SINGLE) ?? []).map((word) => word.toLowerCase()).filter((word) => STOP_WORDS.has(word)),
  };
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
      return {
        kind: "count",
        quantity: Number(rawQuantity),
        rawQuantity,
        unit,
        rawQuery: trimmed,
        ...readCounted(winePart, unit),
        placeTokens: tokenizePlace(placePart),
        isThisRef: THIS_REF.test(trimmed) || PAGE_REF.test(winePart),
      };
    }
  }

  if (HELP_PREFIX.test(trimmed) || /\bwhat\s+can\s+you\s+do\b/i.test(trimmed) || UNSUPPORTED_ACTION.test(trimmed)) {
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
      openOnly: OPEN_ONLY.test(trimmed) && !NOT_OPEN_ONLY.test(trimmed),
    };
  }

  return byKind ?? { kind: "help" };
}
