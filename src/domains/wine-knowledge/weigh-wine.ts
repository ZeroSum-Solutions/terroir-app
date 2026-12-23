import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { normalize } from "@/lib/wine-intelligence/assistant-lexicon";
import { NO_MATCH, matchName, nameIndex, type NameIndex } from "./name-match";
import { FACT_FIELDS, guidePreferences, type FactField } from "./pairing-guide";
import type { DishTerm, FactTerm, GrapeTerm, NameTerm, Term } from "./parse-query";
import { capital, listWords, valueWord } from "./plain-words";
import { recordedFact, recordedGrapes, type FactSource } from "./recorded-facts";

/** A statement about a wine and the recorded facts it rests on. `assertionIds` is never empty. */
export type CitedReason = { basis: "recorded" | "pairing_guide"; text: string; assertionIds: string[]; sources: FactSource[] };
export type Disagreement = { field: FactField | "grapes"; text: string; assertionIds: string[]; sources: FactSource[] };

export type Weighed = {
  /** A recorded fact rules this wine out. */
  contradicted: boolean;
  /** One source names something that was ruled out and another does not. It is left out, and named. */
  disputedRefusal: boolean;
  /** The guide prefers another style for a dish. Body and dryness don't make up for that. */
  wrongStyleForDish: boolean;
  reasons: CitedReason[]; cautions: CitedReason[]; disagreements: Disagreement[];
  unknown: Set<FactField | "grapes">; nameHits: string[]; nameQuality: number; score: number;
};

const ASKED = 3, GUIDE_STYLE = 2, GUIDE_OTHER = 1;
const cite = (basis: CitedReason["basis"], text: string, sources: FactSource[]): CitedReason => ({ basis, text, assertionIds: sources.map(s => s.assertionId), sources });
const saidInName = (index: NameIndex, said: readonly string[]) => said.find(phrase => phrase.split(" ").every(word => index.words.has(word)));

/** Weighs one wine against a request, using only that wine's own label and recorded facts. */
export function weighWine(wine: AdviceCandidate, terms: readonly Term[], index = nameIndex(wine)): Weighed {
  const w: Weighed = { contradicted: false, disputedRefusal: false, wrongStyleForDish: false, reasons: [], cautions: [], disagreements: [], unknown: new Set(), nameHits: [], nameQuality: 0, score: 0 };
  const asked = new Set(terms.flatMap(t => t.kind === "fact" && !t.ruledOut ? [t.field] : []));
  for (const term of terms) {
    if (term.kind === "name") weighName(w, index, term);
    else if (term.kind === "fact") weighFact(w, wine, index, term);
    else if (term.kind === "grape") weighGrape(w, wine, index, term);
    else weighDish(w, wine, index, term, asked);
  }
  return w;
}

function addNameHit(w: Weighed, said: string, quality: number) { w.nameHits.push(said); w.nameQuality += quality; }
function addReason(w: Weighed, reason: CitedReason, points: number) { w.reasons.push(reason); w.score += points; }
function disagree(w: Weighed, field: Disagreement["field"], text: string, sources: FactSource[]) {
  if (!w.disagreements.some(d => d.field === field)) w.disagreements.push({ field, text, assertionIds: sources.map(s => s.assertionId), sources });
}

function weighName(w: Weighed, index: NameIndex, term: NameTerm) {
  const quality = matchName(index, term.target);
  if (term.ruledOut) { if (quality !== NO_MATCH) w.contradicted = true; return; }
  if (quality !== NO_MATCH) addNameHit(w, term.said[0], quality);
}

/** Without a recorded fact the label may still carry the word: found by name, never a reason. */
function weighUnrecorded(w: Weighed, index: NameIndex, term: FactTerm | GrapeTerm) {
  const inName = saidInName(index, term.said);
  if (inName && term.ruledOut) w.contradicted = true;
  else if (inName) addNameHit(w, inName, 0);
}

function weighFact(w: Weighed, wine: AdviceCandidate, index: NameIndex, term: FactTerm) {
  const fact = recordedFact(wine, term.field);
  if (fact.status === "unknown") { w.unknown.add(term.field); weighUnrecorded(w, index, term); return; }
  const matching = fact.values.filter(v => term.values.includes(v.value));
  if (fact.status === "disagree") {
    disagree(w, term.field, `Sources disagree about ${term.field}: ${listWords(fact.values.map(v => valueWord(v.value)), "or")}.`, fact.sources);
    if (term.ruledOut) w.disputedRefusal ||= matching.length > 0;
    else if (!matching.length) w.contradicted = true;
    else weighUnrecorded(w, index, term);
    return;
  }
  if (matching.length > 0 === term.ruledOut) { w.contradicted = true; return; }
  const recorded = valueWord(fact.values[0].value);
  addReason(w, cite("recorded", term.ruledOut
    ? `Recorded as ${recorded}, not ${listWords(term.values.map(valueWord), "or")}.` : `Recorded as ${recorded}.`, fact.sources), ASKED);
}

function weighGrape(w: Weighed, wine: AdviceCandidate, index: NameIndex, term: GrapeTerm) {
  const lists = recordedGrapes(wine);
  if (!lists.length) { w.unknown.add("grapes"); weighUnrecorded(w, index, term); return; }
  const wanted = lists.map(list => list.grapes.filter(grape => term.grapes.includes(normalize(grape))));
  const naming = wanted.filter(found => found.length > 0).length;
  const sources = lists.map(list => list.source);
  if (naming > 0 && naming < lists.length) {
    disagree(w, "grapes", `Sources disagree about grapes: only some list ${listWords(wanted.flat(), "or")}.`, sources);
    if (term.ruledOut) w.disputedRefusal = true; else weighUnrecorded(w, index, term);
    return;
  }
  if (naming > 0 === term.ruledOut) { w.contradicted = true; return; }
  addReason(w, cite("recorded", term.ruledOut
    ? `Recorded grapes don’t include ${listWords(term.said, "or")}.` : `Recorded grapes include ${listWords(wanted.flat(), "and")}.`, sources), ASKED);
}

function weighDish(w: Weighed, wine: AdviceCandidate, index: NameIndex, term: DishTerm, asked: ReadonlySet<FactField>) {
  const dish = term.said[0];
  const inName = saidInName(index, term.said);
  if (inName) addNameHit(w, inName, 0);
  for (const field of FACT_FIELDS) {
    // The guest's own words win over the guide.
    if (asked.has(field)) continue;
    const preferred = guidePreferences(term.groups, field);
    if (!preferred.size) continue;
    const fact = recordedFact(wine, field);
    if (fact.status === "unknown") { w.unknown.add(field); continue; }
    if (fact.status === "disagree") {
      disagree(w, field, `Sources disagree about ${field}: ${listWords(fact.values.map(v => valueWord(v.value)), "or")}.`, fact.sources);
      continue;
    }
    const recorded = fact.values[0].value;
    const points = field === "style" ? GUIDE_STYLE : GUIDE_OTHER;
    if (preferred.has(recorded)) addReason(w, cite("pairing_guide", `${capital(valueWord(recorded))} suits ${dish}.`, fact.sources), points);
    else {
      w.cautions.push(cite("pairing_guide", `For ${dish} the guide prefers ${listWords([...preferred].map(valueWord), "or")}. This wine is recorded as ${valueWord(recorded)}.`, fact.sources));
      w.score -= points;
      if (field === "style") w.wrongStyleForDish = true;
    }
  }
}
