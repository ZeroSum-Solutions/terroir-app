import { latestUserIndex } from "../current-turn";
import { tokenize } from "../parse-intent";
import type { ModelMessage } from "@/domains/agents/model";

/** Words a question about differences is made of. What is left names a wine. */
const QUESTION_WORDS = new Set(("why short shortage shortages shortfall variance variances missing bottle bottles btl btls case cases package packages wine wines reconcile reconciled reconciling reconciliation "
  + "discrepancy discrepancies closing close closed shift shifts service unexplained explain explained explanation tell show give see check find about what whats which how much many who when "
  + "cause caused causes causing reason reasons happened happening difference differences different differ differs count counts counted counting inventory stock venue restaurant report compare compared "
  + "come coming came look looks looking seem seems off out down over under by ml pour pours poured sale sales sold pos till so still again always keep keeps get getting got going gone went run running "
  + "be being been did does do has have had was were will can could would should more less than between since for from with without not no any anything everything all some every each our my us we i am "
  + "tonight today yesterday morning afternoon evening night week weeks month months year day days last past this that it its now just really very bit little lot please hey ok okay and but also s "
  + "monday tuesday wednesday thursday friday saturday sunday").split(" "));
const SAID_AMOUNT = /\b\d+(?:\.\d+)?\s*(?:bottles?|btls?|cases?|ml|millilit(?:er|re)s?)\b/gi;

export type NamedWine = { /** The words that name it, or none. */ words: string; /** "This Chablis": the wine on the page is meant. */ onPage: boolean };

/** The wine a question about differences names: "chablis" in "Why is the Chablis short?". */
export function namedWine(messages: readonly ModelMessage[]): NamedWine {
  const text = messages[latestUserIndex(messages)]?.text ?? "";
  const words = tokenize(text.replace(SAID_AMOUNT, " ")).filter((word) => !QUESTION_WORDS.has(word));
  return { words: words.some((word) => /\p{L}/u.test(word)) ? words.join(" ") : "", onPage: /\b(?:this|that|it)\b/i.test(text) };
}
