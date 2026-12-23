import { asTyped, plainText } from "./name-match";
import type { ParsedQuery } from "./parse-query";

/**
 * A question someone typed, with every word accounted for. A search box can
 * skip a word it doesn't know. An answer to a person can't: the word it skipped
 * may be the one that mattered. So this holds the words that only ask, and every
 * word that is not one of them and that the search didn't use is `unchecked`.
 * A word missing here costs an answer. It never makes a wrong one.
 */
const words = (list: string) => list.split(" ");
const PLAIN: ReadonlySet<string> = new Set(words(
  "a an the of for to in on at by with and or from as but also so then too any some all this these that one ones another other either both "
  + "i im id ill ive we were weve wed you your my me us our it its he hes she shes they theyre them her him his their who whos that thats there theres here heres lets let "
  + "is are was be am do does did has have had having got can could would will might may should shall what whats which how "
  + "please thanks thank hey hi hello maybe perhaps actually about tell show find give suggest suggestion recommend recommendation looking look pull choose pick offer try think know "
  + "go goes going pair pairs pairing paired match matches matching work works suit suits suited suitable fit fits complement complements compliment compliments accompany accompanies along alongside together "
  + "serve serving pour pouring drink drinking drinks eat eating cooking wine wines bottle bottles style type kind sort grape grapes variety body bodied made contain contains containing "
  + "dinner lunch supper tonight today evening night good great nice nicely best better well ideal perfect very quite really bit little fairly rather slightly "
  + "something anything option options choice choices available carry guest guests customer customers diner diners table person people someone somebody anyone friend friends",
));
const PEOPLE = "(?:table(?:\\s+\\d+)?|guests?|customers?|diners?|people|someone|somebody|they|he|she|who)";
const WISHES = "(?:wants?|likes?|loves?|prefers?|enjoys?)";
/** Words that only ask in one place of a sentence. "Who likes reds" asks for reds. "Which reds do guests like" asks what sells. */
const PLAIN_WHERE: readonly { words: ReadonlySet<string>; where: RegExp }[] = [
  { words: new Set(words("want wants like likes love loves prefer prefers enjoy enjoys")), where: new RegExp(`^(?![^]*\\b(?:do|does|did|would|will|might)\\s+(?:[\\w’']+\\s+){0,2}${PEOPLE}\\s+(?:\\w+\\s+)?${WISHES}\\b)`, "i") },
  { words: new Set(words("need get bring")), where: /^(?![^]*\b(?:should|do|must|could|can)\s+we\s+(?:\w+\s+)?(?:need|get|bring)\b)/i },
  { words: new Set(words("order ordered orders ordering just")), where: new RegExp(`\\b${PEOPLE}\\s+(?:(?:has|have|is|are|just)\\s+)*order(?:s|ed|ing)?\\b`, "i") },
  // "What food goes with Syrah" asks for the food, and nothing here can name one.
  { words: new Set(words("food foods dish dishes meal meals")), where: /^(?![^]*\b(?:what|which)\s+(?:(?:kind|type|sort)s?\s+of\s+)?(?:foods?|dish(?:es)?|meals?)\b)/i },
  { words: new Set(["glass"]), where: /\ba\s+glass\s+of\b/i },
  { words: new Set(["after"]), where: /\b(?:i['’]?m|we['’]?re|is|are|am)\s+after\b/i },
  { words: new Set(["stock"]), where: /\bin\s+stock\b/i },
  { words: new Set(["hand"]), where: /\bon\s+hand\b/i },
  { words: new Set(words("right now moment minute currently")), where: /\bright\s+now\b|\bat\s+the\s+(?:moment|minute)\b|\bcurrently\b|\bhave\s+now\b/i },
  { words: new Set(["still"]), where: /\b(?:we|you)\s+still\s+have\b/i },
  { words: new Set(["list"]), where: /^\W*(?:please\s+|can\s+you\s+)?list\b/i },
  { words: new Set(["up"]), where: /\b(?:pull|bring|come|comes)\s+up\b/i },
  { words: new Set(words("ok okay")), where: /^\W*(?:ok|okay)\b/i },
];
/** How food is cut and cooked. Beside a dish it is about the plate, and the pairing guide says nothing about it. */
const ON_THE_PLATE = words("roast roasted grilled braised fried baked seared smoked stew stewed casserole poached steamed cooked slow pan charred rare medium rack leg shank shanks shoulder loin chop chops cutlet cutlets fillet fillets breast thigh thighs tartare");
/** Pictures and money signs. Reading the words alone would drop them. */
const SIGNS = /(?![©®™])[\p{Extended_Pictographic}\p{Sc}]/gu;

/** The words of this question that only ask. */
export function plainWords(query: string, besideADish: boolean): ReadonlySet<string> {
  const tables = [...query.matchAll(/\btable\s+(\d+)\b/gi)].map(([, number]) => number);
  return new Set([...PLAIN, ...PLAIN_WHERE.flatMap(({ words: some, where }) => (where.test(query) ? [...some] : [])), ...tables, ...(besideADish ? ON_THE_PLATE : [])]);
}

/** "6" says little on its own. "6 bottles" and "twelve bottles" say what was left out. */
function withWhatItCounts(word: string, query: string): string {
  if (!/^[\p{L}\p{N}]+$/u.test(word)) return word;
  const counted = new RegExp(`(?<![\\p{L}\\p{N}])${word}\\s+(${/^\d+$/.test(word) ? "\\p{L}+" : "bottles|cases|glasses"})`, "u").exec(asTyped(query));
  return counted ? `${word} ${counted[1]}` : word;
}

/** Every word of a question that neither asks nor was answered, in the words it was said in. `unused` are the names no label settled. */
export function uncheckedWords(query: string, { skipped, ignored, unclear }: ParsedQuery, unused: readonly string[], plain: ReadonlySet<string>): string[] {
  const left = [
    ...unused.filter((said) => !plain.has(said)), ...skipped.filter((word) => !plain.has(word)),
    // What is left of `ignored` is how the food is cooked.
    ...ignored.filter((said) => said.startsWith("not ")), ...unclear, ...(query.match(SIGNS) ?? []),
  ];
  const order = ` ${plainText(query)} `, place = (said: string) => { const at = order.indexOf(` ${said.replace(/^not /, "")} `); return at < 0 ? order.length : at; };
  return [...new Set(left)].sort((a, b) => place(a) - place(b)).map((said) => withWhatItCounts(said, query));
}
