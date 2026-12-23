import { isYear } from "../follow-up/amounts";
import { foldWords } from "../follow-up/options";
import { tokenize } from "../parse-intent";
import { sizeInWords } from "../receiving/parse-receiving";
import { withoutPlaces } from "../receiving/place";
import { fitsName } from "../receiving/same-name";
import { nameOf } from "./count-window";
import { withoutShortAmounts } from "./said-short";

/** Words a question about differences is made of. What is left may name a wine. */
const QUESTION_WORDS = new Set(("why short shortage shortages shortfall variance variances missing bottle bottles btl btls case cases package packages wine wines reconcile reconciled reconciling reconciliation "
  + "discrepancy discrepancies opening closing close closed shift shifts service unexplained explain explained explanation tell show give see check find about what whats which how much many who when "
  + "cause caused causes causing reason reasons happened happening difference differences different differ differs count counts counted counting inventory stock venue restaurant report compare compared "
  + "come coming came look looks looking seem seems off out down over under by ml pour pours poured sale sales sold pos till so still again always keep keeps get getting got going gone went run running "
  + "be being been did does do has have had was were will can could would should more less than between since for from with without not no any anything everything all some every each our my us we i am is are "
  + "tonight today yesterday morning afternoon evening night week weeks month months year day days last past this that it its now just really very bit little lot please thanks thank cheers hey ok okay and but also s "
  + "you your me they them their there here the a an of to in at on or if one ones biggest largest worst main most big large huge small total overall current latest recent net actual same whole after before during into through right wrong help understand "
  + "monday tuesday wednesday thursday friday saturday sunday").split(" "));
const SIZE = /\b(\d+) ml\b/i;
/** Whole month names only: "Margaux 2021" is no date. */
const DATED = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?\d{4}\b/gi;
/** Where a question puts the wine it is about, so words there that fit nothing are a wine that isn't there. */
const SUBJECTS = [
  /\b(?:why|how\s+come)\s+(?:(?:is|are|was|were|do|does|did)\s+)?(.+?)\s+(?:(?:so|still|always|coming|running|come|came|up)\s+)*(?:short|missing|off|over|under|down|low|different)\b/i,
  /^\s*(?:is|are|was|were)\s+(.+?)\s+(?:short|missing|off|over|under|down)\b/i,
  /\b(?:variances?|shortages?|shortfall|discrepanc(?:y|ies)|differences?|short)\s+(?:for|of|on|with)\s+(.+?)(?=\s+(?:after|before|since|during)\b|$)/i,
  /\b(?:the|our)\s+(.+?)\s+(?:variance|shortage|shortfall|discrepancy)\b/i,
];
const TIME = "(?:week|month|year|day|morning|afternoon|evening|night|shift|service|time|report|count|period|venue|restaurant|place|month['’]s|week['’]s)";
const THIS_WINE = new RegExp(`\\bthis\\b(?!\\s+${TIME}\\b)|\\bthat\\s+(?:wine|bottle|one|package)\\b`, "i");

/** "We're" and "aren't" leave nothing behind that could be a name. "L'Ancien" stays. */
const withoutContractions = (text: string) => text.replace(/n['’]t\b/gi, " ").replace(/(\p{L})['’](?:re|s|ve|ll|d|m)\b/giu, "$1");
const nameWords = (text: string) => tokenize(text).filter((word) => !QUESTION_WORDS.has(word));
const hasName = (words: readonly string[]) => words.some((word) => /\p{L}/u.test(word));

type Compared = { label: string; vintageYear: number | null; packageVolumeMl: number };
type Said = { words: string[]; years: string[]; sizeMl?: number };

function readPart(text: string): Said {
  const size = SIZE.exec(text);
  const words = nameWords(size ? text.replace(size[0], " ") : text);
  return { words: words.filter((word) => !isYear(word)), years: words.filter(isYear), ...(size ? { sizeMl: Number(size[1]) } : {}) };
}

const shown = ({ words, years, sizeMl }: Said) => [...words, ...years, ...(sizeMl === undefined ? [] : [`${sizeMl} ml`])].join(" ");

/** The vintage and the size are held to their own fields, and a year may be in the name too: "1865 Malbec". */
const fits = (pkg: Compared, { words, years, sizeMl }: Said) => {
  const name = nameOf(pkg.label);
  return (words.length === 0 || fitsName(name, words.join(" "))) && (sizeMl === undefined || pkg.packageVolumeMl === sizeMl)
    && years.every((year) => pkg.vintageYear === Number(year) || foldWords(name.replace(/ · \d{4}(?= · |$)/, "")).includes(year));
};

const clean = (text: string) => sizeInWords(withoutShortAmounts(withoutContractions(text).replace(DATED, " ")).replace(/\b(magnums?)\s+of\b/gi, "$1"));

/** The words of a question that may name wines, for a read that has to choose which to give first. */
export const wineWords = (text: string) => shown(readPart(withoutPlaces(clean(text), [])));

/** "And Rioja": nothing but a name beside another one, so it is a wine that was asked about. */
const NAME_ONLY = /^(?:the|an?|our|is|are|short|over|under|missing|off|down|too|also)$/i;
const onlyNames = (text: string) => { const words = nameWords(text); return words.length > 0 && tokenize(text).every((word) => words.includes(word) || NAME_ONLY.test(word)); };

/** Whether a question asked on a wine's page is about that wine: it says "this", or it names no other. */
export function pageWine(text: string): boolean {
  if (THIS_WINE.test(text)) return true;
  const { words, years, sizeMl } = readPart(withoutPlaces(clean(text), []));
  return words.length === 0 && years.length === 0 && sizeMl === undefined;
}

export type Named<T> = {
  found: T[];
  /** The words that found them, for the reply. */
  words: string;
  /** Words asked about as a wine that fit nothing compared. */
  missed: string;
};

/**
 * The compared wines a question names. Words are a wine's only where they fit
 * one, or where the question puts a wine: "after" in "Why are we short after
 * service?" is neither, so that asks about everything.
 */
export function winesNamed<T extends Compared>(raw: string, packages: readonly T[]): Named<T> {
  const text = withoutPlaces(clean(raw), packages.map((pkg) => foldWords(nameOf(pkg.label))));
  const subject = SUBJECTS.map((pattern) => pattern.exec(text)?.[1]).find((words) => words !== undefined && shown(readPart(words)) !== "");
  const asked = readPart(subject ?? text);
  const pick = (said: Said) => (shown(said) === "" ? [] : packages.filter((pkg) => fits(pkg, said)));
  const whole = pick(asked).length > 0;
  if (whole && subject === undefined) return { found: pick(asked), words: shown(asked), missed: "" };

  const split = (words: string) => words.split(/\s*(?:[,;&?]|\b(?:and|or)\b)\s*/i).filter((part) => hasName(nameWords(part)));
  // Outside the place a wine is asked about, only words some compared wine has can be meant as one.
  const known = (said: Said): Said => ({ ...said, words: said.words.filter((word) => packages.some((pkg) => fitsName(nameOf(pkg.label), word))) });
  const inPlace = subject === undefined ? [] : whole ? [asked] : split(subject).map(readPart);
  const around = split(subject === undefined ? text : text.replace(subject, " , ")).map((part) => ({ said: known(readPart(part)), part }));
  const anyFound = [...inPlace, ...around.map(({ said }) => said)].some((said) => hasName(said.words) && pick(said).length > 0);
  // Beside a wine that is there, a name that isn't has to be said too.
  const beside = around.map(({ said, part }) => (hasName(said.words) ? said : anyFound && onlyNames(part) ? readPart(part) : null)).filter((said) => said !== null);
  const all = [...new Map([...inPlace, ...beside].map((said) => [shown(said), said])).values()];
  const read = all.map((said) => ({ said, fitting: pick(said) }));
  const found = packages.filter((pkg) => read.some(({ fitting }) => fitting.includes(pkg)));
  const list = (some: typeof read) => some.map(({ said }) => shown(said)).join(" and ");
  const missed = read.filter(({ fitting }) => fitting.length === 0);
  return { found, words: list(read.filter(({ fitting }) => fitting.length > 0)), missed: missed.length > 0 ? list(missed) : subject !== undefined && read.length === 0 ? shown(asked) : "" };
}
