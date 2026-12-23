import { parseOption } from "../follow-up/options";
import { findSaid } from "../said/ask";
import { tokensIn, type Token } from "../said/tokens";
import { nameOf } from "./count-window";
import { withoutShortAmounts } from "./said-short";

/** Words a question about differences is made of. What is left may name a wine. */
const QUESTION_WORDS: ReadonlySet<string> = new Set(("why short shortage shortages shortfall variance variances missing bottle bottles btl btls case cases package packages wine wines reconcile reconciled reconciling reconciliation "
  + "discrepancy discrepancies opening closing close closed shift shifts service unexplained explain explained explanation tell show give see check find about what whats which how much many who when "
  + "cause caused causes causing reason reasons happened happening difference differences different differ differs count counts counted counting inventory stock venue restaurant report compare compared "
  + "come coming came look looks looking seem seems off out down over under by ml pour pours poured sale sales sold pos till so still again always keep keeps get getting got going gone went run running "
  + "be being been did does do has have had was were will can could would should more less than between since for from with without any anything everything all some every each our my us we i am is are "
  + "tonight today yesterday morning afternoon evening night week weeks month months year day days last past this that it its now just really very bit little lot please thanks thank cheers hey ok okay and but also s "
  + "you your me they them their there here the a an of to in at on or if one ones biggest largest worst main most big large huge small total overall current latest recent net actual same such whole after before during into through wrong help understand "
  + "monday tuesday wednesday thursday friday saturday sunday").split(" "));
/** Whole month names only: "Margaux 2021" is no date. */
const DATED = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?\d{4}\b/gi;
const TIME = "(?:week|month|year|day|morning|afternoon|evening|night|shift|service|time|report|count|period|venue|restaurant|place|month['’]s|week['’]s)";
const THIS_WINE = new RegExp(`\\bthis\\b(?!\\s+${TIME}\\b)|\\bthat\\s+(?:wine|bottle|one|package)\\b`, "i");

/** "We're" and "aren't" leave nothing behind that could be a name. "L'Ancien" stays. */
const withoutContractions = (text: string) => text.replace(/n['’]t\b/gi, " ").replace(/(\p{L})['’](?:re|s|ve|ll|d|m)\b/giu, "$1");

type Compared = { label: string };
const read = (text: string) => tokensIn(withoutShortAmounts(withoutContractions(text).replace(DATED, " ")));
const find = <T extends Compared>(said: readonly Token[], packages: readonly T[]) => findSaid(said, packages, ({ label }) => parseOption(nameOf(label)), QUESTION_WORDS);

/** The words of a question that may name wines, for a read that has to choose which to give first. */
export const wineWords = (text: string) => find(read(text), []).phrase.toLowerCase().split(" ").filter((word) => !QUESTION_WORDS.has(word)).join(" ").replace(/\bmagnums?\b/, "$& 1500 ml");

/** Whether a question asked on a wine's page is about that wine: it says "this", or it names no other. */
export const pageWine = (text: string) => THIS_WINE.test(text) || wineWords(text) === "";

export type Named<T> = {
  found: T[];
  /** The words that found them, for the reply. */
  words: string;
  /** Words that fit nothing compared. They are always told. */
  missed: string;
};

/** The compared wines a question names: one, or several with "and" or a comma between. */
export function winesNamed<T extends Compared>(raw: string, packages: readonly T[]): Named<T> {
  const named = (text: string) => { const { rows, phrase, isClose } = find(read(text), packages); return { rows: isClose || phrase === "" ? [] : rows, phrase }; };
  const whole = named(raw);
  const parts = whole.rows.length > 0 || whole.phrase === "" ? [whole] : raw.split(/\s*(?:[,;&?]|\b(?:and|or)\b)\s*/i).map(named).filter(({ phrase }) => phrase !== "");
  const found = new Set(parts.flatMap(({ rows }) => rows)), list = (some: typeof parts) => some.map(({ phrase }) => phrase).join(" and ");
  return { found: packages.filter((pkg) => found.has(pkg)), words: list(parts.filter(({ rows }) => rows.length > 0)), missed: list(parts.filter(({ rows }) => rows.length === 0)) };
}
