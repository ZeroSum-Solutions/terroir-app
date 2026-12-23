/**
 * Deterministic intent parser for the keyless guided demo model.
 * Classifies a user message into a wine search, a stock read, a count, or help. `count/read-count.ts` reads the counts.
 */
import { readCount, type CountIntentDraft } from "./count/read-count";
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

export type { CountIntentDraft };

export type GuidedIntent = StockIntent | FindWinesIntent | CountIntentDraft | { kind: "count_unclear" } | { kind: "help" };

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
  // "Cuvée A" is not "Cuvée": a letter straight after a name's word belongs to it.
  return normalized.split(" ").filter((word, at, all) => word.length > 0 && (!STOP_WORDS.has(word) || (word === "a" && at > 0 && !STOP_WORDS.has(all[at - 1]))));
}

export function tokenizePlace(text: string): string[] {
  const normalized = normalizeText(text);
  if (!normalized) return [];
  return normalized.split(" ").filter((word) => word.length > 0 && word !== "the" && word !== "my" && word !== "our");
}

function splitPlace(clause: string): { winePart: string; placePart: string } {
  // "In the cellar are left": the place is the cellar.
  const cleaned = clause.replace(/[?!.,;\s]+$/g, "").replace(/(\b(?:in|at)\s.*?)\s+(?:(?:are|is)\s+)?(?:left|remaining)$/i, "$1").trim();
  const match = PLACE_CLAUSE.exec(cleaned);
  if (!match) return { winePart: cleaned, placePart: "" };
  return {
    winePart: cleaned.slice(0, match.index).trim(),
    placePart: match[1].trim(),
  };
}

export function parseGuidedIntent(raw: string): GuidedIntent {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "help" };

  const count = QUESTION_PREFIX.test(trimmed) ? null : readCount(trimmed);
  if (count) return count;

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
