import { afterThe, fold, type NameBook } from "./recorded-names";
import { BARE, FOLLOW_UPS, LEAD, TAIL, WHOLE } from "./shapes";

/** What an accepted question spoke of, which a follow-up may go on with. Null anywhere here means refused. */
export type Reading = Readonly<{ about: ReadonlySet<"wine" | "place" | "when"> }>;

/** Anything else, an emoji, a hidden character or a mark on a letter, would reach a provider without having been read here. */
const READABLE = /^[\p{L}\p{N} \t\r\n\u00A0.,?!'’‘"“”()&/#:;°+–—-]*$/u;
const MAX_WORDS = 40, MAX_LENGTH = 400;

const DAY = "(?:mon|tues|wednes|thurs|fri|satur|sun)day";
const MONTH = "(?:january|february|march|april|may|june|july|august|september|october|november|december)";
const DATE = `(?:20\\d\\d \\d\\d? \\d\\d?|\\d\\d? ${MONTH}(?: 20\\d\\d)?|${MONTH} \\d\\d?(?: 20\\d\\d)?)`;
const WHEN = new RegExp(`^(?:today|yesterday|tonight|this (?:morning|afternoon|evening|week|month)|last (?:night|week|month|${DAY})|(?:on |since )?(?:${DAY}|${DATE})|since (?:yesterday|last (?:week|month)))$`);
const NUMBER = /^(?:\d{1,4}x?|a|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a dozen)$/;
/** Always with "of": "bottles for my mother" is no amount of For My Mother. */
const QTY = /^(?:bottles?|btls?|cases?) of$/;
const YEAR = "(?:19|20)\\d\\d";
const SIZE = "(?:(?:187|375|500|750|1500|3000) ?ml|(?:75|150) ?cl|1 5 ?l|magnums?)";
const SIZE_LAST = new RegExp(` ${SIZE}$`), YEAR_LAST = new RegExp(` ${YEAR}$`), YEAR_FIRST = new RegExp(`^${YEAR} `), YEAR_ALONE = new RegExp(`^${YEAR}$`);
const REF = /^(?:with )?(?:invoice|reference|ref|docket|po)(?: number)? \d{1,12}$/;

/** The recorded name alone, or with its vintage and size: "2019 Hill Red", "the Hill Red 2019 750 ml". */
function named(said: string, isName: (name: string) => boolean): boolean {
  const without = afterThe(said).replace(SIZE_LAST, "");
  return [said, afterThe(said), without, without.replace(YEAR_LAST, ""), without.replace(YEAR_FIRST, "")].some(isName);
}
/** One name, or up to four joined by "and" or "or". A name that holds an "and" itself is tried whole first. */
function allNamed(said: string, isName: (name: string) => boolean, more = 3): boolean {
  return named(said, isName) || more > 0 && [...said.matchAll(/ (?:and|or) /g)].some((at) => named(said.slice(0, at.index), isName) && allNamed(said.slice(at.index + at[0].length), isName, more - 1));
}
const after = (words: string, said: string, takes: (rest: string) => boolean) => {
  const word = words.split("|").find((one) => said.startsWith(`${one} `));
  return word !== undefined && takes(said.slice(word.length + 1));
};

type Slot = Readonly<{ about?: "wine" | "place" | "when"; takes(said: string, book: NameBook): boolean }>;
const room = (said: string, book: NameBook) => book.isRoom(said) || book.isRoom(afterThe(said));
/** What each slot may hold. There is no slot for just any word. `qty` may also be empty. */
const SLOTS: Readonly<Record<string, Slot>> = {
  wine: { about: "wine", takes: (said, book) => allNamed(said, book.isWine) },
  plain: { about: "wine", takes: (said, book) => allNamed(said, book.isPlainWine) },
  room: { about: "place", takes: room },
  in: { about: "place", takes: (said, book) => after("in|on|at|behind", said, (rest) => room(rest, book)) },
  to: { about: "place", takes: (said, book) => after("to|into", said, (rest) => room(rest, book)) },
  shelf: { about: "place", takes: (said, book) => after("in|on|at", said, (rest) => book.isShelf(rest) || book.isShelf(afterThe(rest))) },
  from: { takes: (said, book) => after("from", said, (rest) => room(rest, book) || book.isMaker(rest)) },
  when: { about: "when", takes: (said) => WHEN.test(said) },
  year: { about: "wine", takes: (said) => YEAR_ALONE.test(said) },
  n: { takes: (said) => NUMBER.test(said) }, qty: { takes: (said) => said === "" || QTY.test(said) }, ref: { takes: (said) => REF.test(said) },
};

type Item = Readonly<{ optional: boolean; either: readonly (Slot | readonly string[])[] }>;
const itemsOf = (shape: string): Item[] => shape.split(" ").map((part) => ({
  optional: part.endsWith("?"),
  either: part.replace(/\?$/, "").split("|").map((one) => (one.startsWith("{") ? SLOTS[one.slice(1, -1)] : one.split("_"))),
}));
const framed = (shape: string) => itemsOf(`${LEAD} ${shape} ${TAIL}`);
const WHOLE_ITEMS = [...WHOLE.map(framed), ...BARE.map(itemsOf)];
const FOLLOW_UP_ITEMS = FOLLOW_UPS.map(({ after: needs, shapes }) => ({ needs, shapes: shapes.map(itemsOf) }));

type About = NonNullable<Slot["about"]>;
/** What the words speak of when they are the shape from first to last, or null. Every way to divide them is tried. */
function fits(words: readonly string[], items: readonly Item[], book: NameBook, at = 0, next = 0): About[] | null {
  if (next === items.length) return at === words.length ? [] : null;
  const { optional, either } = items[next];
  for (const one of either) {
    if ("takes" in one) {
      for (let end = at; end <= words.length; end += 1) {
        if (!one.takes(words.slice(at, end).join(" "), book)) continue;
        const rest = fits(words, items, book, end, next + 1);
        if (rest) return one.about ? [one.about, ...rest] : rest;
      }
    } else if (one.every((word, index) => words[at + index] === word)) {
      const rest = fits(words, items, book, at + one.length, next + 1);
      if (rest) return rest;
    }
  }
  return optional ? fits(words, items, book, at, next + 1) : null;
}

/**
 * Reads a whole message as stock, place, delivery or count work, or refuses it
 * (null). It passes only when every word of it is in one of the shapes in
 * shapes.ts or in the recorded name that fills a slot. `last` is the reading of
 * the last accepted question: a follow-up is read against that one and no other.
 */
export function readQuestion(message: string, book: NameBook, last: Reading | null = null): Reading | null {
  if (message.length > MAX_LENGTH || !READABLE.test(message.normalize("NFC"))) return null;
  const words = fold(message).split(" ");
  if (words.length > MAX_WORDS) return null;
  for (const items of WHOLE_ITEMS) {
    const about = fits(words, items, book);
    if (about) return { about: new Set(about) };
  }
  if (last === null) return null;
  for (const { needs, shapes } of FOLLOW_UP_ITEMS) {
    if (!last.about.has(needs)) continue;
    for (const items of shapes) {
      const about = fits(words, items, book);
      if (about) return { about: new Set([...last.about, ...about]) };
    }
  }
  return null;
}
