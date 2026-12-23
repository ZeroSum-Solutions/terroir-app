import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { EXACT, NO_MATCH, WORD_START, asTyped, firmKind, matchName, nameIndex, type NameIndex } from "./name-match";
import { parseQuery, spellingHint, type NameTerm, type Term } from "./parse-query";
import { listWords, valueWord } from "./plain-words";
import { grapeKeys } from "./recorded-facts";
import { refusesName, weighWine, type CitedReason, type Disagreement, type Field, type Weighed } from "./weigh-wine";

export type WineMatch = {
  packageId: string;
  /** `suggested` rests on recorded facts. `named` was only found by words on its label. */
  kind: "suggested" | "named";
  matchedName: string[];
  reasons: CitedReason[];
  cautions: CitedReason[];
  disagreements: Disagreement[];
  unknown: Field[];
};
/**
 * A wine in stock that is not in the results, and why. A wine is only missing from both lists when
 * its records or its vintage or size are plainly not what was asked for, or are what was refused.
 */
export type LeftOutWine = {
  packageId: string;
  reason: "facts_not_recorded" | "grapes_unclear" | "sources_disagree" | "recorded_otherwise" | "does_not_suit" | "not_the_name";
  fields: Field[];
  /** The dishes it was judged for. Only with `does_not_suit`. */ dishes?: string[];
};
export type WineSearch = {
  matches: WineMatch[]; leftOut: LeftOutWine[];
  /** Set when nothing in stock has the vintage or size asked for: what was asked, and the closest wines without it. */
  nearest: { missing: string[]; matches: WineMatch[] } | null;
  /** How the request was read, in plain words. */ understood: string[];
  /** Words that match no label in stock and say nothing the recorded facts can answer. */ notUsed: string[];
  /** Words that may be wanted or refused. */ unclear: string[];
  /** A dish, grape or style that a word in `notUsed` may have been meant as. */ didYouMean: string[];
  usesGuide: boolean;
};
/** Optional closeness scores by package. They only settle ties between wines the facts rank the same. */
export type Similarity = ReadonlyMap<string, number>;

export const inStock = (wine: AdviceCandidate) => wine.sealedPackages > 0 || wine.openBottles > 0;
export const byName = (a: AdviceCandidate, b: AdviceCandidate) =>
  a.producerName.localeCompare(b.producerName) || a.wineName.localeCompare(b.wineName) || a.packageId.localeCompare(b.packageId);

/** Best first. A wine whose records contradict the request is only here because its label was typed. */
const WHOLE_LABEL = 0, PART_OF_LABEL = 1, RECORDED_FACTS = 2, FACT_WORD_ON_LABEL = 3, NAMED_BUT_CONTRADICTED = 4;
type Ranked = { wine: AdviceCandidate; match: WineMatch; tier: number; nameQuality: number; score: number };
type Indexed = { wine: AdviceCandidate; index: NameIndex };
const LEFT_OUT_ORDER: readonly LeftOutWine["reason"][] = ["facts_not_recorded", "grapes_unclear", "sources_disagree", "recorded_otherwise", "does_not_suit", "not_the_name"];

/**
 * Finds wines in stock by name, by recorded style, sweetness, body and grape, and by dish.
 * Works only on the wines it is given: it reads nothing, asks no provider and invents no fact.
 */
export function findWines(candidates: readonly AdviceCandidate[], query: string, options: { similarity?: Similarity } = {}): WineSearch {
  const stock: Indexed[] = candidates.filter(inStock).sort(byName).map(wine => ({ wine, index: nameIndex(wine) }));
  const parsed = readRequest(stock, query);
  if (!parsed.words.length) return literalSearch(stock, query);

  const wantedNames = parsed.terms.filter((t): t is NameTerm => t.kind === "name" && !t.ruledOut);
  const firm = wantedNames.filter(t => firmKind(t.target) !== null);
  const quality = new Map(wantedNames.map(t => [t, Math.max(NO_MATCH, ...stock.map(s => matchName(s.index, t.target)))] as const));
  const missing = wantedNames.filter(t => !firm.includes(t) && quality.get(t) === NO_MATCH);
  // "Without oak" is no answer when no label says oak: nothing recorded can confirm it.
  const unanswered = parsed.terms.filter((t): t is NameTerm => t.kind === "name" && t.ruledOut && !stock.some(s => refusesName(s.index, t)));
  // A request that also names a dish or a style still works without the odd word. A plain name does not:
  // "Château Margaux" must not turn into every château.
  const onlyNames = parsed.terms.every(t => t.kind === "name");
  const found = wantedNames.filter(t => !firm.includes(t) && !missing.includes(t));
  // Beside a dish or a style, only a whole label word is a name. "Fresh" must not mean Freshwater and hide every other wine.
  const required = onlyNames ? found : found.filter(t => quality.get(t) === EXACT);
  const terms = parsed.terms.filter(t => t.kind !== "name" || !missing.includes(t) && !unanswered.includes(t));
  const answerable = terms.length > 0 && !(onlyNames && missing.length);

  const ranked: Ranked[] = [], nearest: Ranked[] = [], leftOut: LeftOutWine[] = [];
  if (answerable) for (const { wine, index } of stock) {
    const isFirm = meetsFirm(index, firm);
    // A year or size nobody has leaves the rest of the request to find the closest wines.
    if (!isFirm && terms.length === firm.length) continue;
    const verdict = judge(wine, index, weighWine(wine, terms, index), {
      wholeLabel: isWholeLabel(index, parsed.words, terms), hasName: required.length > 0, onlyNames,
      // A slip only counts when nothing in stock matches the word as typed.
      hasRequired: required.every(t => matchName(index, t.target) >= Math.min(quality.get(t)!, WORD_START)),
    }, query);
    if (!verdict) continue;
    if ("tier" in verdict) (isFirm ? ranked : nearest).push(verdict); else if (isFirm) leftOut.push(verdict);
  }
  const closeness = (wine: AdviceCandidate) => { const value = options.similarity?.get(wine.packageId); return value !== undefined && Number.isFinite(value) ? value : 0; };
  const inOrder = (list: Ranked[]) => list.sort((a, b) => a.tier - b.tier || b.nameQuality - a.nameQuality || b.score - a.score || closeness(b.wine) - closeness(a.wine) || byName(a.wine, b.wine)).map(r => r.match);
  const notAnswered = missing.map(t => t.said[0]);
  return {
    matches: inOrder(ranked), leftOut: leftOut.sort((a, b) => LEFT_OUT_ORDER.indexOf(a.reason) - LEFT_OUT_ORDER.indexOf(b.reason)),
    nearest: firm.length && answerable && !ranked.length && (nearest.length || !stock.some(s => meetsFirm(s.index, firm)))
      ? { missing: firm.map(firmWords), matches: inOrder(nearest) } : null,
    understood: terms.map(describe), notUsed: [...notAnswered, ...unanswered.map(t => `not ${t.said[0]}`), ...parsed.ignored], unclear: parsed.unclear,
    didYouMean: [...new Set(notAnswered.map(spellingHint).filter(word => word !== null))], usesGuide: terms.some(t => t.kind === "dish"),
  };
}

const readRequest = (stock: readonly Indexed[], query: string) =>
  parseQuery(query, grapeKeys(stock.map(s => s.wine)), word => stock.some(s => matchName(s.index, { word }) >= WORD_START));

/** What one wine's records say about a request, for a wine that was already chosen. Says so even when they argue against it. */
export function explainWine(wine: AdviceCandidate, query: string): { match: WineMatch; usesGuide: boolean } {
  const index = nameIndex(wine);
  // A request written as a sentence shares words with labels by chance, so names are left out of it.
  const terms = readRequest([{ wine, index }], query).terms.filter(t => t.kind !== "name");
  const { match } = rank(wine, { ...weighWine(wine, terms, index), nameHits: [] }, RECORDED_FACTS);
  return { match, usesGuide: terms.some(t => t.kind === "dish") };
}

type Fit = { wholeLabel: boolean; hasName: boolean; hasRequired: boolean; onlyNames: boolean };
/** Where a wine belongs: in the results, among the ones left out with a reason, or nowhere because it was plainly not asked for. */
function judge(wine: AdviceCandidate, index: NameIndex, w: Weighed, fit: Fit, query: string): Ranked | LeftOutWine | null {
  const leave = (reason: LeftOutWine["reason"], fields: Field[] = []): LeftOutWine => ({ packageId: wine.packageId, reason, fields });
  const clashes = w.refused || w.contradicted.length > 0;
  // Every word typed is on the label, so this wine is meant. What its records hold against the request is still shown.
  if (fit.wholeLabel) return rank(wine, { ...w, nameHits: [query.trim()], firmHits: [] }, clashes ? NAMED_BUT_CONTRADICTED : WHOLE_LABEL);
  if (w.refused) return null;
  if (!fit.hasRequired) return fit.onlyNames || clashes ? null : leave("not_the_name");
  if (w.contradicted.length) return fit.hasName ? leave("recorded_otherwise", w.contradicted) : null;
  if (w.disputedRefusal) return leave("sources_disagree", w.disagreements.map(d => d.field));
  if (fit.hasName) return rank(wine, w, PART_OF_LABEL);
  const refusalsOnly = w.reasons.some(r => r.basis === "recorded") && !w.dishes.length;
  if (w.meetsRequest || refusalsOnly || w.dishes.some(d => d.suits)) return rank(wine, w, RECORDED_FACTS);
  if (w.nameHits.length || fit.onlyNames) return rank(wine, w, FACT_WORD_ON_LABEL);
  if (w.dishes.length && w.dishes.every(d => d.wrongStyle)) return { ...leave("does_not_suit"), dishes: w.dishes.map(d => d.dish) };
  if (w.disagreements.length) return leave("sources_disagree", w.disagreements.map(d => d.field));
  if (w.grapesUnclear) return leave("grapes_unclear", ["grapes"]);
  if (w.unknown.size) return leave("facts_not_recorded", [...w.unknown]);
  return w.dishes.length ? { ...leave("does_not_suit"), dishes: w.dishes.map(d => d.dish) } : null;
}

/** "2018 or 2019" is met by either. A vintage and a size must both be met. */
function meetsFirm(index: NameIndex, firm: readonly NameTerm[]): boolean {
  return (["vintage", "size"] as const).every(kind => {
    const asked = firm.filter(t => firmKind(t.target) === kind);
    return !asked.length || asked.some(t => matchName(index, t.target) === EXACT);
  });
}

function isWholeLabel(index: NameIndex, words: readonly string[], terms: readonly Term[]): boolean {
  const namesSomething = terms.some(t => t.kind === "grape" && !t.ruledOut || t.kind === "name" && firmKind(t.target) === null);
  if (!namesSomething) return false;
  if (words.every(word => index.words.has(word) || /[^a-z0-9]/.test(word) && index.label.includes(word))) return true;
  return terms.every(t => t.kind === "name" && !t.ruledOut && matchName(index, t.target) === EXACT);
}

function rank(wine: AdviceCandidate, w: Weighed, tier: number): Ranked {
  const named = tier === NAMED_BUT_CONTRADICTED || !w.reasons.length;
  return {
    wine, tier, nameQuality: w.nameQuality, score: w.score,
    match: {
      packageId: wine.packageId, kind: named ? "named" : "suggested", matchedName: [...new Set([...w.nameHits, ...w.firmHits])],
      reasons: w.reasons, cautions: w.cautions, disagreements: w.disagreements, unknown: [...w.unknown],
    },
  };
}

const firmWords = (term: NameTerm) => "nonVintage" in term.target ? "non-vintage" : "volumeMl" in term.target ? `${term.target.volumeMl} ml` : term.said[0];
function describe(term: Term): string {
  const not = term.ruledOut ? "not " : "";
  if (term.kind === "dish") return `for ${term.said[0]}`;
  if (term.kind === "name") return firmKind(term.target) === null ? `${not}“${term.said[0]}” on the label` : `${not}${firmWords(term)}`;
  if (term.kind === "grape") return `${not}${listWords(term.said, "or")} grapes`;
  return `${not}${listWords(term.values.map(valueWord), "or")}`;
}

/** Signs that hold no letter or number at all are still looked for on the label as typed. */
function literalSearch(stock: readonly Indexed[], query: string): WineSearch {
  const typed = asTyped(query);
  const matches = typed ? stock.filter(s => s.index.label.includes(typed)) : [];
  return {
    matches: matches.map(({ wine }) => ({ packageId: wine.packageId, kind: "named", matchedName: [query.trim()], reasons: [], cautions: [], disagreements: [], unknown: [] })),
    leftOut: [], nearest: null, understood: [], notUsed: typed && !matches.length ? [query.trim()] : [], unclear: [], didYouMean: [], usesGuide: false,
  };
}
