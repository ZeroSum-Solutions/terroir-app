import type { PACKAGE_KINDS } from "@/domains/agents/tools/catalog-search";
import { foldWords } from "../follow-up/options";

export type PackageKind = (typeof PACKAGE_KINDS)[number];

/** What an amount is said in. `package`: any container. */
export type SaidUnit = PackageKind | "case" | "ml" | "package";

/**
 * One word, number or size as it was said. `odd`: anything that is none of
 * these, such as "$240", "1.000", "0389", "-4" or "?", which nothing accounts for.
 */
export type Token = {
  kind: "word" | "number" | "size" | "odd";
  /** The folded word, or the number's digits, or the ml of a size. */
  text: string;
  raw: string;
  /** `lead`: a first number with no unit. `amount`: the amount and its unit, held to nothing but the container. */
  role?: "lead" | "amount";
  /** "6 magnums of": a size and never a name. */
  isSize?: true;
};

/** "75 cl", "750ml", "1.5 L". The L of "6 L'Ancien", "6 L. Jadot" and "6 L-Shaped" is no litre. */
const SIZE = "(\\d+(?:\\.\\d+)?)\\s*(ml|millilit(?:er|re)s?|cl|centilit(?:er|re)s?|l(?![-‐]|\\.\\s*\\p{L})|lit(?:er|re)s?)\\b(?!['’])";
const PIECE = new RegExp(`(?<![^\\s(,;])(?!0\\d)${SIZE}|\\S+`, "giu");
export const millilitres = (value: string, unit: string) => Math.round(Number(value) * (/^m/i.test(unit) ? 1 : /^c/i.test(unit) ? 10 : 1000));
const WHOLE = /^(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)$/;

/** "Smith & Sons" and "Smith and Sons" are one name. */
export const nameWords = (text: string) => foldWords(text.replace(/[&+]/g, " and "));

/** Everything that was said, in order, with nothing left out. */
export function tokensIn(text: string): Token[] {
  return [...text.matchAll(PIECE)].flatMap(([piece, value, unit]): Token[] => {
    // "1.5 ml" is no size and no whole amount, so it is never rounded into one.
    if (value !== undefined && /^m/i.test(unit) && value.includes(".")) return [{ kind: "odd", text: piece, raw: piece }];
    if (value !== undefined) return [{ kind: "size", text: String(millilitres(value, unit)), raw: piece }];
    const raw = piece.replace(/^[("“‘']+|[).,;:!"”’']+$/gu, ""), asks: Token[] = /\?/.test(piece) ? [{ kind: "odd", text: "?", raw: "?" }] : [];
    const said = raw.replace(/\?+$/, "").replace(/[).,;:!"”’']+$/u, "");
    if (said === "" || said === "·") return asks;
    if (WHOLE.test(said)) return [{ kind: "number", text: said.replaceAll(",", ""), raw: said }, ...asks];
    if (!/\p{L}/u.test(said) && said !== "&" && said !== "+" || /^[-–—$€£#]/.test(said)) return [{ kind: "odd", text: said, raw: said }, ...asks];
    return [...nameWords(said.replace(/(?<=\p{L})['’]s$/iu, "")).map((word): Token => ({ kind: /^\d+$/.test(word) ? "number" : "word", text: word, raw: word === foldWords(said).join("") ? said : word })), ...asks];
  });
}

/** What a container's word stands for, or null for any other word. */
export function unitOf(word: string | undefined): SaidUnit | null {
  if (word === undefined) return null;
  if (/^(?:bottles?|btls?)$/.test(word)) return "bottle";
  if (/^cans?$/.test(word)) return "can";
  if (/^kegs?$/.test(word)) return "keg";
  if (/^(?:cases?|cs)$/.test(word)) return "case";
  if (/^(?:packages?|pkgs?)$/.test(word)) return "package";
  return /^(?:boxes|bags?in(?:box(?:es)?)?)$/.test(word) ? "bag_in_box" : null;
}

export const isYear = (text: string) => /^(?:1[89]|2[01])\d{2}$/.test(text);
