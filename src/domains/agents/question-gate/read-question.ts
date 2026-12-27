import { plain } from "../tools/health-question";
import { FOLLOW_UPS, WHOLE } from "./shapes";

/** The names this venue holds, as people typed them. */
export type VenueNames = Readonly<{ wines: readonly Readonly<{ producer: string; name: string }>[]; places: readonly string[] }>;
type Slot = "wine" | "place" | "stocked" | "producer";
type NameSets = Readonly<Record<Slot, ReadonlySet<string>>>;

/** One spelling for what is said and what is recorded: small plain letters, single spaces, and no marks. */
const fold = (text: string) => plain(text).toLowerCase().replace(/['’‘`]/g, "").replace(/&/g, " and ").replace(/[.,:;!?#%()+*/"“”·°-]/g, " ").replace(/\s+/g, " ").trim();

/** A label that ends in a word for a place, with its number or letter: "Box Room", "Rack 1", "Bin 2b". */
const SAYS_PLACE = /\b(?:cellar|bar|fridge|cooler|freezer|rack|bin|shelf|room|store|storage|stockroom|kitchen|floor|cabinet|cupboard|warehouse|basement|station|table|counter|walk in|pantry|vault|closet|locker|drawer|garage|patio|hall|corner|office)(?: (?:\d{1,4}[a-z]?|[a-z]\d{0,3})){0,2}$/;

/** The names as sets, so a question is looked up and never compared with each one. */
export function nameSets({ wines, places }: VenueNames): NameSets {
  const wine = new Set<string>(), producer = new Set<string>();
  for (const { producer: by, name } of wines) {
    const maker = fold(by), called = fold(name);
    producer.add(maker);
    for (const said of [maker, called, `${maker} ${called}`]) for (const form of [said, said.replace(/^the /, "")]) wine.add(form);
  }
  const place = new Set(places.map((label) => fold(label).replace(/^(?:the|our) /, "")));
  for (const set of [wine, producer, place]) set.delete("");
  const holding = new Map<string, Set<number>>();
  wines.forEach(({ producer: by, name }, n) => { for (const word of fold(`${by} ${name}`).split(" ")) holding.set(word, (holding.get(word) ?? new Set()).add(n)); });
  /** Whether one wine's label has every word of it: a bin called "Bin 28" beside a Bin 28 Shiraz. "Cellar" alone is always a place. */
  const inAWine = (label: string) => { const [first, ...rest] = label.split(" ").map((word) => holding.get(word)); return [...first ?? []].some((n) => rest.every((found) => found?.has(n))); };
  // "What is in the House Red?" asks about the wine, even where a bin is called that.
  const stocked = new Set([...place].filter((label) => SAYS_PLACE.test(label) && !wine.has(label) && !(label.includes(" ") && inAWine(label))));
  return { wine, producer, place, stocked };
}

type Part = { fixed: RegExp } | { slot: Slot };
/** A shape with and without each part in square brackets. */
const variants = (shape: string): string[] => {
  const found = /\[([^\]]*)\]/.exec(shape);
  return found ? ["", found[1]].flatMap((part) => variants(shape.slice(0, found.index) + part + shape.slice(found.index + found[0].length))) : [shape];
};
const compile = (shapes: readonly string[]) => shapes.flatMap(variants).map((shape): Part[] => shape.split(/(\{\w+\})/).filter(Boolean)
  .map((part) => (/^\{\w+\}$/.test(part) ? { slot: part.slice(1, -1) as Slot } : { fixed: new RegExp(`(?:${part})(?:(?![a-z0-9])|(?<=^| ))`, "y") })));
const SHAPES = { whole: compile(WHOLE), follow_up: compile(FOLLOW_UPS) };

/** Whether the text from `at` on is exactly these parts. Null when it would be, were the words in a slot a name. */
function fits(text: string, at: number, parts: readonly Part[], names: NameSets | null): boolean | null {
  const [part, ...rest] = parts;
  if (part === undefined) return at === text.length;
  if ("fixed" in part) {
    part.fixed.lastIndex = at;
    const found = part.fixed.exec(text);
    return found !== null && fits(text, at + found[0].length, rest, names);
  }
  let unnamed = false;
  for (let end = text.indexOf(" ", at + 1); ; end = text.indexOf(" ", end + 1)) {
    const stop = end < 0 ? text.length : end;
    if (stop > at && (names === null || names[part.slot].has(text.slice(at, stop)))) {
      const found = fits(text, stop, rest, names);
      if (found === true && names !== null) return true;
      unnamed ||= found !== false;
    }
    if (end < 0) return unnamed ? null : false;
  }
}

const LEAD = /^(?:(?:hi|hello|hey|please|ok|okay|and|so) )*(?:(?:can|could) you (?:please )?(?:(?:tell|show) me|check) |tell me )?/;
const SHORT_FOR: readonly (readonly [RegExp, string])[] = [[/\b(what|where|when)[’']?s\b/gi, "$1 is"], [/\bwe[’']ve got\b/gi, "we have"], [/\bwe[’']re\b/gi, "we are"]];
/** Only letters, digits, plain spaces and everyday marks. A line break, a hidden character, a strength or an amount below nothing is refused. */
const READABLE = /^(?!.*(?:(?:^|[^\p{L}\p{Nd}])- ?\d|\d ?\+))[\p{L}\p{Nd} \u00A0.,:;!?#()+*'’‘`"“”&·°/-]+$/u;
const MAX_LENGTH = 200;

/**
 * - `whole`: asks its own question. `follow_up`: means something only after one, so it is looked for only when it `mayFollow`.
 * - `unnamed`: would be one of them if a name were on record. Read it again with the names.
 * - `other`: not this work.
 */
export type Reading = "whole" | "follow_up" | "unnamed" | "other";

export function readQuestion(message: string, names: NameSets | null, mayFollow: boolean): Reading {
  const said = message.normalize("NFC").trim().replace(/[?.!]+$/, "");
  if (said.length > MAX_LENGTH || !READABLE.test(said)) return "other";
  const text = fold(SHORT_FOR.reduce((words, [short, long]) => words.replace(short, long), said)).replace(/ (?:please|thanks|thank you)$/, "");
  let unnamed = false;
  for (const kind of mayFollow ? ["whole", "follow_up"] as const : ["whole"] as const) {
    // The lead is tried both ways, since "and" also begins a follow-up.
    for (const words of new Set([text, text.replace(LEAD, "")])) {
      for (const shape of SHAPES[kind]) {
        const found = words !== "" && fits(words, 0, shape, names);
        if (found === true) return kind;
        unnamed ||= found === null;
      }
    }
  }
  return unnamed ? "unnamed" : "other";
}
