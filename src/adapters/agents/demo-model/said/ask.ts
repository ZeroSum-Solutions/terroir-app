import type { Option } from "../follow-up/options";
import { unitOf, type Token } from "./tokens";
import { readAgainst, type Amount } from "./unused";

export type Found<R> = {
  /** The records everything that was said fits. All of them when nothing was said of a wine or a place. */
  rows: R[];
  /** What was said of a wine or a place, as it was said. Empty: nothing was. */
  phrase: string;
  /** The names only start with what was said, so they are shown as that and never added up. */
  isClose?: true;
  /** Only a place goes by what was said, so the amounts are the place's. */
  isPlaceOnly?: true;
  /** When nothing fits: which words were in the way of the one that comes closest, and that one. */
  misfit: string;
  closest: string;
};

const NOTHING: Option = { label: "", name: [], place: [], kind: "bottle", vintageUnknown: false };

/** What was said, without the question around it: from the first word that has to be a name's or a place's to the last. */
function phraseOf(said: readonly Token[], asks: ReadonlySet<string>, amount?: Amount, withUnit = false): Token[] {
  const { used } = readAgainst(said, NOTHING, { asks, amount, isPointed: true });
  const isPlain = (at: number) => said[at].role === "amount" || (!withUnit && unitOf(said[at].text) !== null) || (said[at].raw !== "A" && (used[at] || said[at].text === "a" || said[at].text === "an"));
  const says = said.flatMap((_, at) => (isPlain(at) ? [] : [at]));
  return says.length === 0 ? [] : said.slice(says[0], says.at(-1)! + 1);
}

const LETTERS = /^\p{L}{3,}$/u;
/** "Cab" for Cabernet. A letter or a number is never close to another. */
const startsLike = ({ name, place }: Option, phrase: readonly Token[]) => phrase.every(({ text, kind }) => kind === "word" && LETTERS.test(text) && [...name, ...place].some((word) => word.startsWith(text)));

/** The records a question is about. The same check as a card's: a word that fits nothing is told, and never left out. */
export function findSaid<R>(words: readonly Token[], rows: readonly R[], optionOf: (row: R) => Option, asks: ReadonlySet<string>, amount?: Amount): Found<R> {
  const said = words.filter(({ text }) => text !== "?"), part = phraseOf(said, asks, amount), phrase = part.map(({ raw }) => raw).join(" ");
  const read = (isPlaceLoose: boolean) => rows.map((row) => ({ row, ...readAgainst(said, optionOf(row), { asks, amount, isPlaceLoose }) }));
  const strict = read(false), whole = strict.filter(({ left }) => left.length === 0);
  // With no "in" said, a place's name can stand beside the wine's: "Nebbiolo cellar".
  const fitting = whole.length > 0 ? whole : read(true).filter(({ left }) => left.length === 0);
  if (fitting.length > 0) {
    const exact = fitting.some(({ isPlace }) => isPlace) ? fitting.filter(({ isPlace }) => isPlace) : fitting;
    return { rows: exact.map(({ row }) => row), phrase, misfit: "", closest: "", ...(whole.length === 0 && !exact.some(({ isNamed }) => isNamed) ? { isPlaceOnly: true } : {}) };
  }
  // With its whole name said, it is the container that is wrong, and the name isn't "close".
  const close = part.length > 0 ? strict.filter(({ row, left }) => left.some((run) => unitOf(run) === null) && startsLike(optionOf(row), part)).map(({ row }) => row) : [];
  if (close.length > 0) return { rows: close, phrase, isClose: true, misfit: "", closest: "" };
  const [closest] = strict.filter(({ isNamed }) => isNamed).sort((one, other) => one.left.join(" ").length - other.left.join(" ").length);
  // "Nothing matches Chablis" would be untrue where only "cases" was in the way.
  const wide = closest ? phraseOf(said, asks, amount, true).map(({ raw }) => raw).join(" ") : phrase;
  return { rows: [], phrase: wide, misfit: closest ? ` ${closest.left.map((run) => `“${run}”`).join(" and ")} couldn’t be used.` : "", closest: closest ? ` The closest is ${optionOf(closest.row).label}.` : "" };
}
