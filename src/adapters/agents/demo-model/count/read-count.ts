import { unitOf, withoutThanks } from "../follow-up/amounts";
import { foldWords } from "../follow-up/options";
import { takeMeasured } from "../follow-up/read-words";
import type { ReceivingPackageKind } from "../receiving/receiving-handler";
import { COUNT_VERB, UNIT_WORD } from "../said-words";

/**
 * A count said as a plain statement. It is read by its whole shape: who
 * counted, the number, the container, the wine and the place, in that order.
 * `wineTokens` and `placeTokens` hold every other word, because each one has to
 * be found in stock before a count is prepared.
 */
export type CountIntentDraft = {
  kind: "count";
  quantity: number;
  rawQuantity: string;
  unit: "sealed" | "ml";
  rawQuery: string;
  wineTokens: string[];
  placeTokens: string[];
  isThisRef: boolean;
  /** The place without the "left" that ended it. It stands only when no place here is called "Bar Left". */
  placeShort?: string[];
  /** The place was only found by its short form, so it needs a yes. */
  placeLoose?: true;
  /** The container's word with the word beside it: "Can Blau" and "Tin Can" may be names. Stock decides. */
  unitPhrase?: string[];
  /** Single letters with the words around them, because "Cuvée A" is not "A Mano, Cuvée B". */
  letters?: SaidLetter[];
  /** The container that was said, when it was one. */
  container?: ReceivingPackageKind;
  /** The size that was said. */
  volumeMl?: number;
  /** Counted in cases: how many bottles that is has to be asked. */
  cases?: true;
  /** Open bottles were counted by number, and only what is left in each one can be. */
  opened?: true;
};

/** `article`: "a" before a wine that was poured from, which is a name only when the wine's name holds single letters. */
export type SaidLetter = { word: string; before?: string; after?: string; article?: true };

const NUMBER = "-?\\d+(?:\\.\\d+)?";
const TIME = "(?:today|tonight|(?:this|the)\\s+(?:morning|afternoon|evening)|(?:just|right)\\s+now|now|so\\s+far)";
const LEAD = `(?:(?:and|so|ok|okay|but|also|hey|hi|hello|well|please|actually|no(?!\\s+count\\b)|sorry|yes|yeah|yep|${TIME})[\\s,]+)*`;
/** "At the bar I counted 4": the place may come first, and it is never dropped. */
const PLACE_FIRST = `(?:(?:in|at|on)\\s+((?:(?!\\b(?:i|we)\\b)[^.;:!?])+?)(?:[\\s,]+(?=(?:i|we)\\b)|\\s*,\\s*(?=(?:(?:have|just|only|also|now)\\s+)*${COUNT_VERB}\\b)))?`;
const COUNTER = "(?:(?:i|we)(?:['’]ve)?\\s+)?(?:(?:have|just|only|also|now)\\s+)*";
const STATEMENT = new RegExp(`^\\s*${LEAD}${PLACE_FIRST}${COUNTER}${COUNT_VERB}\\s+(${NUMBER})(?![\\d.,:/–—-]*\\d)(?=ml\\b|milli|[^\\p{L}\\p{N}]|$)(.*)$`, "iu");
const HOLDS_COUNT = new RegExp(`\\b${COUNT_VERB}\\s+${NUMBER}`, "i");

const STATE = "(sealed|unopened|closed|full|open|opened)\\s+";
/** "Of" makes the word before it a container. Without it, "4 Can Blau" and "4 Open Road" start with a name. */
const CONTAINED = new RegExp(`^\\s*(?:${STATE})?(${UNIT_WORD})(?:\\s+(of)\\b)?`, "i");
const STATE_ONLY = new RegExp(`^\\s*${STATE}of\\b`, "i");
/** "300 ml left in the bottle", before the wine. */
const IN_BOTTLE = /^\s*(?:(?:left|remaining)\b\s*)?(?:(?:in|of)\s+(the|this|that|an?|my|our)\s+(?:open(?:ed)?\s+)?(?:bottle|btl|one)\b)?/i;
/** The same after the wine: "300 ml of Chablis left in the bottle". */
const IN_BOTTLE_LAST = /\s+(?:(?:left|remaining)\s+)?in\s+(?:the|this|that|an?|my|our)\s+(?:open(?:ed)?\s+)?(?:bottle|btl)\b(?=[\s.!,]*$|\s+(?:in|at|on|left|remaining)\b)/i;
const PAGE_REF = /^\s*(?:of\s+)?(?:(?:this|that|these|those|it)(?:\s+(?:bottle|btl|wine|one)s?)?|(?:the\s+)?(?:selected|current)\s+(?:bottle|btl|wine|one)s?)\s*$/i;
const ENDING = `here|there|currently|altogether|(?:in\\s+(?:stock|total|all|hand)|on\\s+hand)(?:\\s+(?:left|remaining))?|sitting|stored|${TIME}`;
/** What may follow the wine or the place without changing either. */
const TAIL = new RegExp(`(?:^|[\\s,]+)(?:${ENDING})[\\s,]*$`, "i");
/** After a wine this says nothing; after a place it may be the place's own name, "Bar Left". */
const LEFT = /(?:^|[\s,]+)(?:left|remaining)[\s,]*$/i;
/** Never ml: at the end of a count of bottles, "750 ml" is their size. */
const UNIT_LAST = new RegExp(`(?:^|\\s+)(?!ml\\b|milli)(${UNIT_WORD})[\\s,]*$`, "i");
/** A size said after everything else, the place too, is still the wine's. */
const SIZE_LAST = /^(.*?)[\s,]+(\d+(?:\.\d+)?\s*(?:ml|cl|millilit(?:er|re)s?))$/i;
/** A single container's word that no "of" follows can be part of a name. */
const MAY_BE_NAME = /^(?:can|keg|case)$/i;
const PLACE_CLAUSE = /(?:^|\s)(?:in|at|on)\s+([^?.;!]+)$/i;
/** Join the words of a name without saying which one it is. */
const JOINING = new Set(["the", "of", "from", "by", "bottle", "bottles", "btl", "btls", "wine", "wines", "package", "packages", "vintage"]);
/** Before the wine these point at it. "A" stays, because "Cuvée A" and "A Cuvée" are names. */
const LEADING = /^\s*(?:of\b\s*)?(?:(?:the|our|my|some|this|that|these|those)\b\s*)*/i;
const PLACE_JOINING = new Set(["the", "my", "our", "in", "at", "on", "of"]);

/** Takes off every ending, over and over. */
function without(text: string, ...endings: readonly RegExp[]): string {
  let rest = text.replace(/[\s.!,;]+$/, "");
  for (let ending = endings.find((each) => each.test(rest)); ending; ending = endings.find((each) => each.test(rest))) rest = rest.replace(ending, "");
  return rest;
}

const placeWords = (text: string) => foldWords(text).filter((word) => !PLACE_JOINING.has(word));

/** The container said right after the number: "2 cases of Chablis", "2 open bottles". */
function unitFirst(text: string): { said?: string; state?: string; isContainer?: boolean; rest: string } {
  const first = CONTAINED.exec(text);
  if (first) return { said: first[2], state: first[1], isContainer: first[3] !== undefined, rest: text.slice(first[0].length) };
  const state = STATE_ONLY.exec(text);
  return state ? { state: state[1], rest: text.slice(state[0].length) } : { rest: text };
}

/** Each single letter with the words said around it. */
const lettersIn = (words: readonly string[], inMl: boolean): SaidLetter[] => words.flatMap((word, at) => (/^[a-z]$/.test(word)
  ? [{ word, before: words[at - 1], after: words[at + 1], ...(inMl && at === 0 && word === "a" ? { article: true as const } : {}) }] : []));

/**
 * Reads a message as one plain count. `unclear`: it says a count and more than
 * this can follow, such as a negative or a question. Null: it holds no count.
 * What only the stock can settle, such as whether "Can Blau" is a name, is
 * passed on as it was said.
 */
export function readCount(raw: string): CountIntentDraft | { kind: "count_unclear" } | null {
  const text = withoutThanks(raw.trim());
  const found = text.includes("?") ? null : STATEMENT.exec(text);
  if (!found) return HOLDS_COUNT.test(raw) ? { kind: "count_unclear" } : null;
  const [, placeFirst = "", rawQuantity, after] = found;
  const first = unitFirst(without(after, TAIL));
  const inMl = unitOf(first.said) === "ml";
  const bottle = inMl ? IN_BOTTLE.exec(first.rest) : null;
  const said = without(first.rest.slice(bottle?.[0].length ?? 0).replace(inMl ? IN_BOTTLE_LAST : /$^/, ""), TAIL).replace(SIZE_LAST, " $2 $1");

  const placed = PLACE_CLAUSE.exec(said), place = placed?.[1] ?? "", short = without(place, LEFT, TAIL);
  const winePart = without(placed ? said.slice(0, placed.index) : said, TAIL, LEFT).replace(/\bnon[\s-]*vintage\b/gi, " NV ");
  const onPage = PAGE_REF.test(winePart) || (/^(?:this|that)$/i.test(bottle?.[1] ?? "") && winePart.trim() === "");
  const size = takeMeasured(winePart);
  const last = first.said === undefined && !onPage ? UNIT_LAST.exec(size.rest) : null;
  const unitWord = first.said ?? last?.[1], spoken = unitOf(unitWord);

  const lead = (last ? size.rest.slice(0, last.index) : size.rest).replace(LEADING, " ").replace(inMl ? /^\s*an\b/i : /$^/, " ");
  const spokenWords = onPage ? [] : foldWords(lead);
  const words = spokenWords.filter((word) => !JOINING.has(word) && !(/^(?:sealed|unopened)$/.test(word) && !inMl) && !(/^(?:open|opened)$/.test(word) && inMl));
  const letters = lettersIn(spokenWords, inMl);
  const beside = first.said !== undefined ? spokenWords[0] : spokenWords.at(-1);
  const unitPhrase = unitWord !== undefined && !first.isContainer && MAY_BE_NAME.test(unitWord) && beside !== undefined
    ? (first.said !== undefined ? [unitWord.toLowerCase(), beside] : [beside, unitWord.toLowerCase()]) : undefined;
  const container = spoken === "case" || spoken === "ml" ? null : spoken;
  const placeTokens = (words: string) => [...placeWords(placeFirst), ...placeWords(words)];
  return {
    kind: "count", quantity: Number(rawQuantity), rawQuantity, unit: inMl ? "ml" : "sealed", rawQuery: raw.trim(),
    wineTokens: words.length === 1 && letters[0]?.article ? [] : words, placeTokens: placeTokens(place), isThisRef: onPage,
    ...(short === place ? {} : { placeShort: placeTokens(short) }), ...(unitPhrase ? { unitPhrase } : {}), ...(letters.length > 0 ? { letters } : {}),
    ...(container ? { container } : {}), ...(size.volumeMl === undefined || onPage ? {} : { volumeMl: size.volumeMl }),
    ...(spoken === "case" ? { cases: true as const } : {}), ...(!inMl && /^open/i.test(first.state ?? "") ? { opened: true as const } : {}),
  };
}
