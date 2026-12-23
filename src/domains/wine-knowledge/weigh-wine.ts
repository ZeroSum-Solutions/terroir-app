import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { askedGrapes, rulesOutGrapes } from "./grapes";
import { EXACT, NO_MATCH, firmKind, matchName, nameIndex, type NameIndex } from "./name-match";
import { FACT_FIELDS, guidePreferences, type FactField } from "./pairing-guide";
import type { DishTerm, FactTerm, GrapeTerm, NameTerm, Term } from "./parse-query";
import { capital, listWords, valueWord } from "./plain-words";
import { recordedFact, recordedGrapes, type FactSource } from "./recorded-facts";

/** A statement about a wine and the recorded facts it rests on. `assertionIds` is never empty. */
export type CitedReason = { basis: "recorded" | "pairing_guide"; text: string; assertionIds: string[]; sources: FactSource[] };
export type Disagreement = { field: FactField | "grapes"; text: string; assertionIds: string[]; sources: FactSource[] };

export type Field = FactField | "grapes";
/** What the guide makes of this wine for one of the dishes asked about. */
export type DishVerdict = { dish: string; suits: boolean; wrongStyle: boolean };

export type Weighed = {
  /** A recorded fact is not what was asked for. The facts are in `cautions` or `disagreements`. */
  contradicted: Field[];
  /** The wine has something the request rules out. */
  refused: boolean;
  /** One source names something that was ruled out and another does not. It is left out, and named. */
  disputedRefusal: boolean;
  /** A recorded fact is what was asked for. A guide rule can never outweigh that. */
  meetsRequest: boolean;
  dishes: DishVerdict[];
  reasons: CitedReason[]; cautions: CitedReason[]; disagreements: Disagreement[];
  unknown: Set<Field>;
  /** Grapes are recorded, but in words that can't show whether the one asked about is there. */
  grapesUnclear: boolean;
  /** The year or size asked for, when this wine has it. Never enough beside a style or a dish. */ firmHits: string[];
  nameHits: string[]; nameQuality: number; score: number;
};

/** What was asked for outweighs everything the guide can say about two dishes. */
const ASKED = 10, GUIDE_STYLE = 2, GUIDE_OTHER = 1;
const cite = (basis: CitedReason["basis"], text: string, sources: FactSource[]): CitedReason => ({ basis, text, assertionIds: sources.map(s => s.assertionId), sources });
const saidInName = (index: NameIndex, said: readonly string[]) => said.find(phrase => phrase.split(" ").every(word => index.words.has(word)));

/** Weighs one wine against a request, using only that wine's own label and recorded facts. */
export function weighWine(wine: AdviceCandidate, terms: readonly Term[], index = nameIndex(wine)): Weighed {
  const w: Weighed = {
    contradicted: [], refused: false, disputedRefusal: false, meetsRequest: false, dishes: [], reasons: [], cautions: [], disagreements: [],
    unknown: new Set(), grapesUnclear: false, firmHits: [], nameHits: [], nameQuality: 0, score: 0,
  };
  const asked = new Set(terms.flatMap(t => t.kind === "fact" && !t.ruledOut ? [t.field] : []));
  const refused = new Set(terms.flatMap(t => t.kind === "fact" && t.ruledOut ? t.values : []));
  for (const term of terms) {
    if (term.kind === "name") weighName(w, index, term);
    else if (term.kind === "fact") weighFact(w, wine, index, term);
    else if (term.kind === "grape") weighGrape(w, wine, index, term);
    else weighDish(w, wine, index, term, asked, refused);
  }
  return w;
}

function addNameHit(w: Weighed, said: string, quality: number) { w.nameHits.push(said); w.nameQuality += quality; }
function addReason(w: Weighed, reason: CitedReason, points: number) { w.reasons.push(reason); w.score += points; }
function disagree(w: Weighed, field: Disagreement["field"], text: string, sources: FactSource[]) {
  if (!w.disagreements.some(d => d.field === field)) w.disagreements.push({ field, text, assertionIds: sources.map(s => s.assertionId), sources });
}

const REFUSED_NAME_LETTERS = 5;
/** Refusing a word on the label. A short word must be there in full: "no oak" says nothing about Oakville. */
export function refusesName(index: NameIndex, term: NameTerm): boolean {
  const quality = matchName(index, term.target);
  return quality === EXACT || quality !== NO_MATCH && term.said[0].length >= REFUSED_NAME_LETTERS;
}

function weighName(w: Weighed, index: NameIndex, term: NameTerm) {
  if (term.ruledOut) { if (refusesName(index, term)) w.refused = true; return; }
  const quality = matchName(index, term.target);
  // A year or a size is a requirement. Meeting it doesn't make a wine the one that was named.
  if (quality !== NO_MATCH && firmKind(term.target) === null) addNameHit(w, term.said[0], quality);
  else if (quality !== NO_MATCH) w.firmHits.push(term.said[0]);
}

/** Without a recorded fact the label may still carry the word: found by name, never a reason. */
function weighUnrecorded(w: Weighed, index: NameIndex, term: FactTerm | GrapeTerm) {
  const inName = saidInName(index, term.said);
  if (inName && term.ruledOut) w.refused = true;
  else if (inName) addNameHit(w, inName, 0);
}

function against(w: Weighed, field: Field, term: FactTerm | GrapeTerm, asked: string, text: string, sources: FactSource[]) {
  if (term.ruledOut) w.refused = true; else w.contradicted.push(field);
  w.cautions.push(cite("recorded", `${term.ruledOut ? "Asked to avoid" : "Asked for"} ${asked}. ${text}`, sources));
}

function weighFact(w: Weighed, wine: AdviceCandidate, index: NameIndex, term: FactTerm) {
  const fact = recordedFact(wine, term.field);
  if (fact.status === "unknown") { w.unknown.add(term.field); weighUnrecorded(w, index, term); return; }
  const matching = fact.values.filter(v => term.values.includes(v.value));
  if (fact.status === "disagree") {
    disagree(w, term.field, `Sources disagree about ${term.field}: ${listWords(fact.values.map(v => valueWord(v.value)), "or")}.`, fact.sources);
    if (term.ruledOut) w.disputedRefusal ||= matching.length > 0;
    else if (!matching.length) w.contradicted.push(term.field);
    else weighUnrecorded(w, index, term);
    return;
  }
  const recorded = valueWord(fact.values[0].value);
  const asked = listWords(term.values.map(valueWord), "or");
  if (matching.length > 0 === term.ruledOut) { against(w, term.field, term, asked, `Recorded as ${recorded}.`, fact.sources); return; }
  if (!term.ruledOut) w.meetsRequest = true;
  addReason(w, cite("recorded", term.ruledOut ? `Recorded as ${recorded}, not ${asked}.` : `Recorded as ${recorded}.`, fact.sources), ASKED);
}

function weighGrape(w: Weighed, wine: AdviceCandidate, index: NameIndex, term: GrapeTerm) {
  const lists = recordedGrapes(wine);
  const onLabel = saidInName(index, term.said);
  if (!lists.length) { w.unknown.add("grapes"); weighUnrecorded(w, index, term); return; }
  const perSource = lists.map(({ grapes, source }) => {
    const naming = grapes.map(grape => ({ grape, keys: askedGrapes(grape, term.grapes) })).filter(found => found.keys.length > 0);
    return { source, texts: naming.map(n => n.grape.text), keys: new Set(naming.flatMap(n => n.keys)) };
  });
  const naming = perSource.filter(s => s.keys.size > 0);
  const sources = lists.map(list => list.source);
  const asked = listWords(term.said, "or");

  if (!naming.length) {
    // The word came from a grape name but is on this label: that is what was meant.
    if (onLabel && (term.ruledOut || term.part)) { if (term.ruledOut) w.refused = true; else addNameHit(w, onLabel, 0); return; }
    if (!lists.every(list => list.grapes.every(grape => rulesOutGrapes(grape, term.grapes)))) {
      w.unknown.add("grapes"); w.grapesUnclear = true; weighUnrecorded(w, index, term); return;
    }
    const recorded = listWords(lists.flatMap(list => list.grapes.map(grape => grape.text)), "and");
    if (term.ruledOut) addReason(w, cite("recorded", `Recorded grapes don’t include ${asked}.`, sources), ASKED);
    else against(w, "grapes", term, asked, `Recorded grapes are ${recorded}.`, sources);
    return;
  }
  const allNamed = new Set(naming.flatMap(s => [...s.keys]));
  const agreed = [...allNamed].filter(key => perSource.every(s => s.keys.has(key)));
  const texts = naming.flatMap(s => s.texts);
  if (term.ruledOut) {
    if (naming.length === lists.length) { against(w, "grapes", term, asked, `Recorded grapes include ${listWords(texts, "and")}.`, sources); return; }
    w.disputedRefusal = true;
  }
  if (agreed.length < allNamed.size) {
    disagree(w, "grapes", naming.length < lists.length
      ? `Sources disagree about grapes: only some list ${listWords(texts, "or")}.` : `Sources disagree about grapes: ${listWords(texts, "or")}.`, sources);
  }
  if (term.ruledOut) return;
  if (!agreed.length) { weighUnrecorded(w, index, term); return; }
  // Only the grapes every source names. Each source cited names every one of them.
  const agreedTexts = lists[0].grapes.filter(grape => askedGrapes(grape, term.grapes).some(key => agreed.includes(key))).map(grape => grape.text);
  w.meetsRequest = true;
  addReason(w, cite("recorded", `Recorded grapes include ${listWords(agreedTexts, "and")}.`, sources), ASKED);
}

/** Judges one dish by itself, so a wine for the steak isn't marked down for the oysters. */
function weighDish(w: Weighed, wine: AdviceCandidate, index: NameIndex, term: DishTerm, asked: ReadonlySet<FactField>, refused: ReadonlySet<string>) {
  const dish = term.said[0];
  const inName = saidInName(index, term.said);
  if (inName) addNameHit(w, inName, 0);
  const verdict: DishVerdict = { dish, suits: false, wrongStyle: false };
  const reasons: Array<[CitedReason, number]> = [], cautions: Array<[CitedReason, number]> = [];
  for (const field of FACT_FIELDS) {
    // The guest's own words win over the guide.
    if (asked.has(field)) continue;
    const preferred = new Set([...guidePreferences(term.groups, field)].filter(value => !refused.has(value)));
    if (!preferred.size) continue;
    const fact = recordedFact(wine, field);
    if (fact.status === "unknown") { w.unknown.add(field); continue; }
    if (fact.status === "disagree") {
      disagree(w, field, `Sources disagree about ${field}: ${listWords(fact.values.map(v => valueWord(v.value)), "or")}.`, fact.sources);
      continue;
    }
    const recorded = fact.values[0].value;
    const points = field === "style" ? GUIDE_STYLE : GUIDE_OTHER;
    if (preferred.has(recorded)) reasons.push([cite("pairing_guide", `${capital(valueWord(recorded))} suits ${dish}.`, fact.sources), points]);
    else {
      cautions.push([cite("pairing_guide", `For ${dish} the guide prefers ${listWords([...preferred].map(valueWord), "or")}. This wine is recorded as ${valueWord(recorded)}.`, fact.sources), points]);
      if (field === "style") verdict.wrongStyle = true;
    }
  }
  // Body and dryness don't make up for the wrong style, so they aren't offered as reasons then.
  if (!verdict.wrongStyle) for (const [reason, points] of reasons) addReason(w, reason, points);
  for (const [caution, points] of cautions) { w.cautions.push(caution); w.score -= points; }
  verdict.suits = !verdict.wrongStyle && reasons.length > cautions.length;
  w.dishes.push(verdict);
}
