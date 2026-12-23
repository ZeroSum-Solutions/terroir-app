import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { askedGrapes, rulesOutGrapes } from "./grapes";
import { EXACT, NO_MATCH, firmKind, matchName, nameIndex, type NameIndex } from "./name-match";
import { FACT_FIELDS, dishKind, guidePreferences, type FactField } from "./pairing-guide";
import type { DishTerm, FactTerm, GrapeTerm, NameTerm, Term } from "./parse-query";
import { capital, listWords, valueWord } from "./plain-words";
import { recordedFact, recordedGrapes, sameGrapes, type FactSource } from "./recorded-facts";

/** A statement about a wine and the recorded facts it rests on. Only one that rests on the label itself has no `assertionIds`. */
export type CitedReason = { basis: "recorded" | "pairing_guide" | "label"; text: string; assertionIds: string[]; sources: FactSource[] };
export type Disagreement = { field: FactField | "grapes"; text: string; assertionIds: string[]; sources: FactSource[] };

export type Field = FactField | "grapes";
/** What the guide makes of this wine for one of the dishes asked about. */
export type DishVerdict = { dish: string; suits: boolean; wrongStyle: boolean };

export type Weighed = {
  /** A recorded fact is not what was asked for. The facts are in `cautions` or `disagreements`. */
  contradicted: Field[];
  /** The wine is recorded as something the request rules out, or is the vintage or size it rules out. */
  refused: boolean;
  /** Words ruled out that are on its label. Nothing recorded settles whether the wine is that. */
  refusedOnLabel: string[];
  /** A record is not what was asked for, but the label has the very word that was typed. */
  contradictedOnLabel: boolean;
  /** What was asked for or ruled out by name and can't be checked against a record. */
  unconfirmed: Set<Field>;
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

/**
 * Weighs one wine against a request, using only that wine's own label and recorded facts. `guideOnAsked` also says what
 * the guide makes of a style or body that was asked for. It changes no order: "a white for lamb" still finds whites.
 */
export function weighWine(wine: AdviceCandidate, terms: readonly Term[], index = nameIndex(wine), guideOnAsked = false): Weighed {
  const w: Weighed = {
    contradicted: [], refused: false, refusedOnLabel: [], contradictedOnLabel: false, unconfirmed: new Set(), disputedRefusal: false, meetsRequest: false, dishes: [], reasons: [], cautions: [], disagreements: [],
    unknown: new Set(), grapesUnclear: false, firmHits: [], nameHits: [], nameQuality: 0, score: 0,
  };
  const asked = new Set(terms.flatMap(t => t.kind === "fact" && !t.ruledOut ? [t.field] : []));
  const refused = new Set(terms.flatMap(t => t.kind === "fact" && t.ruledOut ? t.values : []));
  for (const term of terms) {
    if (term.kind === "name") weighName(w, index, term);
    else if (term.kind === "fact") weighFact(w, wine, index, term);
    else if (term.kind === "grape") weighGrape(w, wine, index, term);
    else weighDish(w, wine, index, term, asked, refused, guideOnAsked);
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
  if (term.ruledOut) {
    if (!refusesName(index, term)) return;
    if (firmKind(term.target) === null) w.refusedOnLabel.push(term.said[0]); else w.refused = true;
    return;
  }
  const quality = matchName(index, term.target);
  // A year or a size is a requirement. Meeting it doesn't make a wine the one that was named.
  if (quality !== NO_MATCH && firmKind(term.target) === null) addNameHit(w, term.said[0], quality);
  else if (quality !== NO_MATCH) w.firmHits.push(term.said[0]);
}

/** Without a recorded fact the label may still carry the word: found by name, never a reason. */
function weighUnrecorded(w: Weighed, index: NameIndex, term: FactTerm | GrapeTerm) {
  const inName = saidInName(index, term.said);
  if (inName && term.ruledOut) w.refusedOnLabel.push(inName);
  else if (inName) addNameHit(w, inName, 0);
}

function contradict(w: Weighed, index: NameIndex, field: Field, term: FactTerm | GrapeTerm) {
  w.contradicted.push(field);
  w.contradictedOnLabel ||= saidInName(index, term.said) !== undefined;
}

function against(w: Weighed, index: NameIndex, field: Field, term: FactTerm | GrapeTerm, asked: string, text: string, sources: FactSource[]) {
  if (term.ruledOut) w.refused = true; else contradict(w, index, field, term);
  w.cautions.push(cite("recorded", `${term.ruledOut ? "Asked to avoid" : "Asked for"} ${asked}. ${text}`, sources));
}

function weighFact(w: Weighed, wine: AdviceCandidate, index: NameIndex, term: FactTerm) {
  const fact = recordedFact(wine, term.field);
  if (fact.status === "unknown") { w.unknown.add(term.field); w.unconfirmed.add(term.field); weighUnrecorded(w, index, term); return; }
  const matching = fact.values.filter(v => term.values.includes(v.value));
  if (fact.status === "disagree") {
    disagree(w, term.field, `Sources disagree about ${term.field}: ${listWords(fact.values.map(v => valueWord(v.value)), "or")}.`, fact.sources);
    if (term.ruledOut) w.disputedRefusal ||= matching.length > 0;
    else if (!matching.length) contradict(w, index, term.field, term);
    else weighUnrecorded(w, index, term);
    return;
  }
  const recorded = valueWord(fact.values[0].value);
  const asked = listWords(term.values.map(valueWord), "or");
  if (matching.length > 0 === term.ruledOut) { against(w, index, term.field, term, asked, `Recorded as ${recorded}.`, fact.sources); return; }
  if (!term.ruledOut) w.meetsRequest = true;
  addReason(w, cite("recorded", term.ruledOut ? `Recorded as ${recorded}, not ${asked}.` : `Recorded as ${recorded}.`, fact.sources), ASKED);
}

function weighGrape(w: Weighed, wine: AdviceCandidate, index: NameIndex, term: GrapeTerm) {
  const lists = recordedGrapes(wine);
  const onLabel = saidInName(index, term.said);
  if (!lists.length) { w.unknown.add("grapes"); w.unconfirmed.add("grapes"); weighUnrecorded(w, index, term); return; }
  const perSource = lists.map(({ grapes }) => grapes.flatMap(grape => askedGrapes(grape, term.grapes)));
  const sources = lists.map(list => list.source);
  const asked = listWords(term.said, "or");

  if (!perSource.some(named => named.length)) {
    // The word came from a grape name but is on this label: that is what was meant.
    if (onLabel && (term.ruledOut || term.part)) { if (term.ruledOut) w.refusedOnLabel.push(onLabel); else addNameHit(w, onLabel, 0); return; }
    if (!lists.every(list => list.grapes.every(grape => rulesOutGrapes(grape, term.grapes)))) {
      w.grapesUnclear = true; w.unconfirmed.add("grapes"); weighUnrecorded(w, index, term); return;
    }
    if (term.ruledOut) { addReason(w, cite("recorded", `Recorded grapes don’t include ${asked}.`, sources), ASKED); return; }
    const each = lists.map(list => listWords(list.grapes.flatMap(grape => grape.named.map(n => n.shown)), "and"));
    // Two sources that differ are never joined into a blend that neither records.
    against(w, index, "grapes", term, asked, sameGrapes(lists) ? `Recorded grapes are ${each[0]}.` : `Sources disagree about grapes: ${listWords(each, "or")}.`, sources);
    return;
  }
  // One name for each grape, as the newest source that has it writes it.
  const shown = new Map<string, string>();
  for (const { key, shown: name } of perSource.flat()) if (!shown.has(key)) shown.set(key, name);
  const agreed = [...shown].filter(([key]) => perSource.every(named => named.some(n => n.key === key))).map(([, name]) => name);
  const everySourceNamesOne = perSource.every(named => named.length > 0);
  const names = listWords([...shown.values()], "or");
  const dispute = everySourceNamesOne ? `Sources disagree about grapes: ${names}.` : `Sources disagree about grapes: only some list ${names}.`;
  if (term.ruledOut) {
    if (everySourceNamesOne) { against(w, index, "grapes", term, asked, agreed.length === shown.size ? `Recorded grapes include ${listWords(agreed, "and")}.` : dispute, sources); return; }
    w.disputedRefusal = true;
  }
  if (agreed.length < shown.size) disagree(w, "grapes", dispute, sources);
  if (term.ruledOut) return;
  if (!agreed.length) { weighUnrecorded(w, index, term); return; }
  // Only the grapes every source names. Each source cited names every one of them.
  w.meetsRequest = true;
  addReason(w, cite("recorded", `Recorded grapes include ${listWords(agreed, "and")}.`, sources), ASKED);
}

/** What one guide rule makes of a wine. */
type RuleVerdict = {
  group: string; wrongStyle: boolean; /** The rule takes this wine's style, whether or not the guest asked for one. */ styleFits: boolean; score: number;
  fits: FactField[]; clashes: Array<{ field: FactField; preferred: string[] }>; unknown: FactField[]; disputed: FactField[];
};

function weighRule(wine: AdviceCandidate, group: string, asked: ReadonlySet<FactField>, refused: ReadonlySet<string>): RuleVerdict {
  const style = recordedFact(wine, "style"), styles = guidePreferences(group, "style");
  const rule: RuleVerdict = { group, wrongStyle: false, styleFits: style.status !== "known" || styles.includes(style.values[0].value), score: 0, fits: [], clashes: [], unknown: [], disputed: [] };
  for (const field of FACT_FIELDS) {
    // The guest's own words win over the guide.
    if (asked.has(field)) continue;
    const preferred = guidePreferences(group, field).filter(value => !refused.has(value));
    if (!preferred.length) continue;
    const fact = recordedFact(wine, field), points = field === "style" ? GUIDE_STYLE : GUIDE_OTHER;
    if (fact.status === "unknown") rule.unknown.push(field);
    else if (fact.status === "disagree") rule.disputed.push(field);
    else if (preferred.includes(fact.values[0].value)) { rule.fits.push(field); rule.score += points; }
    else { rule.clashes.push({ field, preferred }); rule.score -= points; rule.wrongStyle ||= field === "style"; }
  }
  return rule;
}
const ruleSuits = (rule: RuleVerdict) => !rule.wrongStyle && rule.fits.length > rule.clashes.length;
const byFit = (a: RuleVerdict, b: RuleVerdict) =>
  Number(b.styleFits) - Number(a.styleFits) || Number(ruleSuits(b)) - Number(ruleSuits(a)) || b.score - a.score;

/** Judges one dish by itself, so a wine for the steak isn't marked down for the oysters. */
function weighDish(w: Weighed, wine: AdviceCandidate, index: NameIndex, term: DishTerm, asked: ReadonlySet<FactField>, refused: ReadonlySet<string>, guideOnAsked: boolean) {
  const inName = saidInName(index, term.said);
  if (inName) addNameHit(w, inName, 0);
  // "Cheese" covers several rules. Half of one and half of another suit nothing, so each is weighed whole and the best one counts.
  const rules = term.groups.map(group => weighRule(wine, group, asked, refused)).sort(byFit);
  const best = rules[0];
  const outcome = (rule: RuleVerdict) => JSON.stringify([rule.fits, rule.clashes, rule.unknown, rule.disputed, rule.styleFits]);
  const alike = rules.filter(rule => outcome(rule) === outcome(best));
  const noStyleFits = rules.every(rule => rule.wrongStyle);
  const dish = term.groups.length === 1 || noStyleFits ? term.said[0] : listWords(alike.map(rule => dishKind(rule.group)), "and");
  const clashes = noStyleFits && rules.length > 1
    ? [{ field: "style" as const, preferred: [...new Set(rules.flatMap(rule => rule.clashes.find(c => c.field === "style")?.preferred ?? []))] }] : best.clashes;

  for (const field of best.unknown) w.unknown.add(field);
  for (const field of best.disputed) {
    const fact = recordedFact(wine, field);
    disagree(w, field, `Sources disagree about ${field}: ${listWords(fact.values.map(v => valueWord(v.value)), "or")}.`, fact.sources);
  }
  // Body and dryness don't make up for the wrong style, so they aren't offered as reasons then.
  if (!best.wrongStyle) for (const field of best.fits) {
    const fact = recordedFact(wine, field);
    addReason(w, cite("pairing_guide", `${capital(valueWord(fact.values[0].value))} suits ${dish}.`, fact.sources), field === "style" ? GUIDE_STYLE : GUIDE_OTHER);
  }
  for (const { field, preferred } of clashes) {
    const fact = recordedFact(wine, field);
    w.cautions.push(cite("pairing_guide", `For ${dish} the guide prefers ${listWords(preferred.map(valueWord), "or")}. This wine is recorded as ${valueWord(fact.values[0].value)}.`, fact.sources));
    w.score -= field === "style" ? GUIDE_STYLE : GUIDE_OTHER;
  }
  if (guideOnAsked) for (const field of asked) {
    const fact = recordedFact(wine, field), preferred = [...new Set(alike.flatMap(rule => guidePreferences(rule.group, field)))];
    if (fact.status !== "known" || !preferred.length) continue;
    const value = fact.values[0].value, backing = alike.filter(rule => guidePreferences(rule.group, field).includes(value));
    if (!backing.length) w.cautions.push(cite("pairing_guide", `For ${dish} the guide prefers ${listWords(preferred.map(valueWord), "or")}. This wine is recorded as ${valueWord(value)}.`, fact.sources));
    else if (!best.wrongStyle) addReason(w, cite("pairing_guide", `${capital(valueWord(value))} suits ${backing.length === alike.length ? dish : listWords(backing.map(rule => dishKind(rule.group)), "and")}.`, fact.sources), 0);
  }
  w.dishes.push({ dish: term.said[0], suits: ruleSuits(best), wrongStyle: best.wrongStyle });
}
