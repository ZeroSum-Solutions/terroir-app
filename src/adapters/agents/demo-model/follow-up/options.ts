import { HISTORY_TEXT_LIMIT } from "@/domains/agents/conversation/conversation-state";
import type { WineDetails, ReceivingPackageKind } from "../receiving/receiving-handler";

/** One wine as a reply lists it, taken apart so an answer can be held against the right part of it. */
export type Option = {
  label: string;
  name: string[];
  /** "2019" or "nv"; left out when the label gives none. */
  vintage?: string;
  vintageUnknown: boolean;
  volumeMl?: number;
  /** A package kind the catalog knows. A label names every kind but a bottle. */
  kind: ReceivingPackageKind;
  place: string[];
  /** The last six characters shown for a lot or a bottle. */
  code?: string;
};

const KIND_NAMES = { can: "can", keg: "keg", bag_in_box: "bag-in-box" } as const;
type NamedKind = keyof typeof KIND_NAMES;

/** A wine's label with its container, unless that is a bottle: a can and a bottle can share every other word. */
export function wineWithKind(wine: string, packageKind: string): string {
  return Object.hasOwn(KIND_NAMES, packageKind) ? `${wine} (${KIND_NAMES[packageKind as NamedKind]})` : wine;
}

/** Words as a person would compare them: no accents, no case, no punctuation. Other scripts stay. */
export function foldWords(text: string): string[] {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);
}

/** Whether a word is this number or has it in it: "19Crimes" has 19, and "Bin389" has 389. */
export const holdsDigits = (word: string, number: string) => word.split(/\D+/).includes(number);

/** Whether the phrase's words stand next to each other, in order. */
export function holdsPhrase(words: readonly string[], phrase: readonly string[]): boolean {
  return words.some((_, start) => phrase.every((word, offset) => words[start + offset] === word));
}

/** Whether a place holds every word that was said, with a number or a letter next to the word it was said with: "Bin 2" is not "Bin 1, Rack 2". */
export function holdsPlace(place: readonly string[], said: readonly string[]): boolean {
  return said.every((word, at) => (at > 0 && /^(?:\p{N}+|[a-z])$/u.test(word)
    ? place.some((held, index) => held === word && place[index - 1] === said[at - 1])
    : place.includes(word)));
}

/** "Magnum" said of a wine this size. A name that holds the word is held against it like any other. */
export const isMagnumSize = ({ volumeMl }: Pick<Option, "volumeMl">, word: string): boolean => volumeMl === 1500 && /^magnums?$/.test(word);

const STOCK_TAIL = / \((?:sealed, delivery|open bottle) ([0-9a-z]+)\)$/i;

function splitPlace(text: string): { wine: string; place: string } {
  // A container stands between the size and the place, and a place may hold a comma: "250 ml (can), Room A, Bin 1".
  const sized = /^(.*? \d+ ml(?: \([^)]+\))?), (.*)$/.exec(text);
  if (sized) return { wine: sized[1], place: sized[2] };
  const at = text.lastIndexOf(", ");
  return at < 0 ? { wine: text, place: "" } : { wine: text.slice(0, at), place: text.slice(at + 2) };
}

/** Reads a label this model wrote: "Producer · Wine · 2019 · 750 ml", with the place and code when it is stock. */
export function parseOption(label: string): Option {
  const tail = STOCK_TAIL.exec(label);
  const { wine: held, place } = tail ? splitPlace(label.slice(0, tail.index)) : { wine: label, place: "" };
  const kind = (Object.keys(KIND_NAMES) as NamedKind[]).find((key) => held.endsWith(` (${KIND_NAMES[key]})`));
  const parts = (kind ? held.slice(0, -KIND_NAMES[kind].length - 3) : held).split(" · ");
  const size = /^(\d+) ml$/.exec(parts.at(-1)!);
  if (size) parts.pop();
  const said = parts.length > 1 && /^(?:\d{4}|NV|vintage unknown)$/.test(parts.at(-1)!) ? parts.pop()! : undefined;
  return {
    label, name: foldWords(parts.join(" ")), vintageUnknown: said === "vintage unknown", kind: kind ?? "bottle", place: foldWords(place),
    ...(said && said !== "vintage unknown" ? { vintage: said.toLowerCase() } : {}),
    ...(size ? { volumeMl: Number(size[1]) } : {}), ...(tail ? { code: tail[1].toLowerCase() } : {}),
  };
}

/** A listed wine as search words. */
export function wordsOf({ name, vintage, volumeMl, kind }: Option): Pick<WineDetails, "wineQuery" | "vintage" | "volumeMl"> & { packageKind: ReceivingPackageKind } {
  return {
    wineQuery: name.join(" "), packageKind: kind,
    ...(vintage === undefined ? {} : { vintage: vintage === "nv" ? "NV" as const : Number(vintage) }), ...(volumeMl === undefined ? {} : { volumeMl }),
  };
}

export type Listed = {
  options: Option[];
  /** More could have matched than the reply shows. */
  cut: boolean;
  /** How many matched, when the list was too long to read whole. */
  matched?: number;
};

/** What the last reply named. It is only ever compared with this turn's read, never used in place of it. */
export function optionsIn(reply: string): Listed {
  const closest = /^The closest wine on your list is (.+?), (?:but its vintage|which only partly)/.exec(reply);
  const labels = closest ? [closest[1]] : reply.split("\n").filter((line) => line.startsWith("- ")).map((line) => line.slice(2));
  const matched = /^(\d+) wines match that\./.exec(reply)?.[1];
  const cut = matched !== undefined || /^\d+ more (?:isn|aren)’t shown\.$/m.test(reply) || Array.from(reply).length >= HISTORY_TEXT_LIMIT;
  return { options: labels.map(parseOption), cut, ...(matched === undefined ? {} : { matched: Number(matched) }) };
}
