import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { EXACT, NO_MATCH, WORD_START, matchName, nameIndex, type NameIndex } from "./name-match";
import type { FactField } from "./pairing-guide";
import { parseQuery, type NameTerm, type Term } from "./parse-query";
import { valueWord } from "./plain-words";
import { grapeKeys } from "./recorded-facts";
import { weighWine, type CitedReason, type Disagreement, type Weighed } from "./weigh-wine";

export type WineMatch = {
  packageId: string;
  /** `suggested` rests on recorded facts. `named` was only found by words on its label. */
  kind: "suggested" | "named";
  matchedName: string[];
  reasons: CitedReason[];
  cautions: CitedReason[];
  disagreements: Disagreement[];
  unknown: Array<FactField | "grapes">;
};
/** A wine in stock that might suit the request, but whose records can't show it. */
export type LeftOutWine = { packageId: string; reason: "facts_not_recorded" | "sources_disagree"; fields: Array<FactField | "grapes"> };
export type WineSearch = {
  matches: WineMatch[]; leftOut: LeftOutWine[];
  /** How the request was read, in plain words. */ understood: string[];
  /** Words that match no label in stock and say nothing the recorded facts can answer. */ notUsed: string[];
  usesGuide: boolean;
};
/** Optional closeness scores by package. They only settle ties between wines the facts rank the same. */
export type Similarity = ReadonlyMap<string, number>;

export const inStock = (wine: AdviceCandidate) => wine.sealedPackages > 0 || wine.openBottles > 0;
export const byName = (a: AdviceCandidate, b: AdviceCandidate) =>
  a.producerName.localeCompare(b.producerName) || a.wineName.localeCompare(b.wineName) || a.packageId.localeCompare(b.packageId);

const WHOLE_LABEL = 0, PART_OF_LABEL = 1, RECORDED_FACTS = 2, FACT_WORD_ON_LABEL = 3;
type Ranked = { wine: AdviceCandidate; match: WineMatch; tier: number; nameQuality: number; score: number };
type Indexed = { wine: AdviceCandidate; index: NameIndex };

/**
 * Finds wines in stock by name, by recorded style, sweetness, body and grape, and by dish.
 * Works only on the wines it is given: it reads nothing, asks no provider and invents no fact.
 */
export function findWines(candidates: readonly AdviceCandidate[], query: string, options: { similarity?: Similarity } = {}): WineSearch {
  const stock: Indexed[] = candidates.filter(inStock).sort(byName).map(wine => ({ wine, index: nameIndex(wine) }));
  const parsed = parseQuery(query, grapeKeys(stock.map(s => s.wine)), word => stock.some(s => matchName(s.index, { word }) >= WORD_START));
  if (!parsed.words.length) return literalSearch(stock, query);

  const quality = new Map(parsed.terms.flatMap(t => t.kind === "name" && !t.ruledOut ? [[t, Math.max(0, ...stock.map(s => matchName(s.index, t.target)))] as const] : []));
  const names = [...quality.keys()];
  const found = names.filter(t => quality.get(t) !== NO_MATCH);
  const missing = names.filter(t => quality.get(t) === NO_MATCH);
  // "Without oak" is no answer when no label says oak: nothing recorded can confirm it.
  const unanswered = parsed.terms.filter((t): t is NameTerm => t.kind === "name" && t.ruledOut && stock.every(s => matchName(s.index, t.target) === NO_MATCH));
  // A request that also names a dish or a style still works without the odd word. A plain name does not:
  // "Château Margaux" must not turn into every château.
  const onlyNames = parsed.terms.every(t => t.kind === "name");
  const terms = parsed.terms.filter(t => t.kind !== "name" || !missing.includes(t) && !unanswered.includes(t));
  const answerable = terms.length > 0 && !(onlyNames && missing.length);
  const namesSomething = terms.some(t => !t.ruledOut && (t.kind === "name" || t.kind === "grape"));

  const ranked: Ranked[] = [];
  const leftOut: LeftOutWine[] = [];
  if (answerable) for (const { wine, index } of stock) {
    const weighed = weighWine(wine, terms, index);
    if (namesSomething && isWholeLabel(index, parsed.words, terms)) {
      ranked.push(rank(wine, { ...weighed, cautions: [], unknown: new Set() }, WHOLE_LABEL, [query.trim()]));
      continue;
    }
    // A slip only counts when nothing in stock matches the word as typed.
    if (weighed.contradicted || !found.every(t => meets(index, t, quality.get(t)!))) continue;
    const supported = weighed.reasons.length > weighed.cautions.length
      && (!weighed.wrongStyleForDish || weighed.reasons.some(r => r.basis === "recorded"));
    if (weighed.disputedRefusal) leftOut.push(disputed(wine, weighed));
    else if (found.length) ranked.push(rank(wine, weighed, PART_OF_LABEL));
    else if (supported) ranked.push(rank(wine, weighed, RECORDED_FACTS));
    else if (weighed.nameHits.length) ranked.push(rank(wine, weighed, FACT_WORD_ON_LABEL));
    else if (!weighed.reasons.length && !weighed.cautions.length || weighed.reasons.length === weighed.cautions.length && weighed.disagreements.length) {
      if (weighed.disagreements.length) leftOut.push(disputed(wine, weighed));
      else if (weighed.unknown.size) leftOut.push({ packageId: wine.packageId, reason: "facts_not_recorded", fields: [...weighed.unknown] });
    }
  }
  const closeness = (wine: AdviceCandidate) => { const value = options.similarity?.get(wine.packageId); return value !== undefined && Number.isFinite(value) ? value : 0; };
  ranked.sort((a, b) => a.tier - b.tier || b.nameQuality - a.nameQuality || b.score - a.score || closeness(b.wine) - closeness(a.wine) || byName(a.wine, b.wine));
  return {
    matches: ranked.map(r => r.match), leftOut, understood: terms.map(describe),
    notUsed: [...missing.map(t => t.said[0]), ...unanswered.map(t => `not ${t.said[0]}`), ...parsed.ignored], usesGuide: terms.some(t => t.kind === "dish"),
  };
}

const meets = (index: NameIndex, term: NameTerm, best: number) => matchName(index, term.target) >= Math.min(best, WORD_START);

/** Every word typed is on this label, so the person means this wine whatever its facts say. */
function isWholeLabel(index: NameIndex, words: readonly string[], terms: readonly Term[]): boolean {
  if (words.every(word => index.words.has(word))) return true;
  const names = terms.filter((t): t is NameTerm => t.kind === "name");
  return names.length > 0 && names.length === terms.length && names.every(t => !t.ruledOut && matchName(index, t.target) === EXACT);
}

function rank(wine: AdviceCandidate, w: Weighed, tier: number, matchedName = [...new Set(w.nameHits)]): Ranked {
  return {
    wine, tier, nameQuality: w.nameQuality, score: w.score,
    match: {
      packageId: wine.packageId, kind: w.reasons.length ? "suggested" : "named", matchedName,
      reasons: w.reasons, cautions: w.cautions, disagreements: w.disagreements, unknown: [...w.unknown],
    },
  };
}
const disputed = (wine: AdviceCandidate, w: Weighed): LeftOutWine => ({ packageId: wine.packageId, reason: "sources_disagree", fields: w.disagreements.map(d => d.field) });

function describe(term: Term): string {
  const not = term.ruledOut ? "not " : "";
  if (term.kind === "dish") return `for ${term.said[0]}`;
  if (term.kind === "name") return `${not}“${term.said[0]}” on the label`;
  if (term.kind === "grape") return `${not}${[...new Set(term.said)].join(" or ")} grapes`;
  return `${not}${[...new Set(term.values)].map(valueWord).join(" or ")}`;
}

/** A name in letters the word search can't read, such as Greek or Japanese, is matched as typed. */
function literalSearch(stock: readonly Indexed[], query: string): WineSearch {
  const typed = query.normalize("NFC").trim().toLowerCase();
  const matches = typed ? stock.filter(s => `${s.wine.producerName} ${s.wine.wineName}`.normalize("NFC").toLowerCase().includes(typed)) : [];
  return {
    matches: matches.map(({ wine }) => ({ packageId: wine.packageId, kind: "named", matchedName: [query.trim()], reasons: [], cautions: [], disagreements: [], unknown: [] })),
    leftOut: [], understood: [], notUsed: typed && !matches.length ? [query.trim()] : [], usesGuide: false,
  };
}
