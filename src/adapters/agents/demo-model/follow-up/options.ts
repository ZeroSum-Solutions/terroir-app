import type { PackageKind } from "../said/tokens";

/** One wine as a reply lists it, taken apart so what was said can be held against the right part of it. */
export type Option = {
  label: string;
  name: string[];
  /** "2019" or "nv"; left out when the label gives none. */
  vintage?: string;
  vintageUnknown: boolean;
  volumeMl?: number;
  /** A package kind the catalog knows. A label names every kind but a bottle. */
  kind: PackageKind;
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
    label, name: foldWords(parts.join(" ").replace(/[&+]/g, " and ")), vintageUnknown: said === "vintage unknown", kind: kind ?? "bottle", place: foldWords(place),
    ...(said && said !== "vintage unknown" ? { vintage: said.toLowerCase() } : {}),
    ...(size ? { volumeMl: Number(size[1]) } : {}), ...(tail ? { code: tail[1].toLowerCase() } : {}),
  };
}
