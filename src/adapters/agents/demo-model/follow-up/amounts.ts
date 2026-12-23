import type { ReceivingPackageKind } from "../receiving/receiving-handler";
import type { Option } from "./options";

/** What a person counted in: a package kind, cases, ml, or null when they said none. */
export type SaidUnit = ReceivingPackageKind | "case" | "ml" | null;
export type SaidAmount = { value: string; unit: SaidUnit };

export const isYear = (text: string) => /^(?:1[89]|2[01])\d{2}$/.test(text);

const NUMBER = "(-?\\d+(?:\\.\\d+)?)";
const UNIT = "(?:sealed\\s+)?(bottles?|btls?|cans?|kegs?|bag[\\s-]*in[\\s-]*box(?:es)?|boxes|cases?|packages?|ml|millilit(?:er|re)s?)\\b";
/** Words that open a correction: "no, it was 6 bottles". */
const LEAD = "(?:(?:yes|yeah|yep|no|ok|okay|actually|sorry|but|and|oh|only|just|i\\s+mean|i\\s+meant)\\b[\\s,]*)*";
const SAID = "(?:it\\s+was|it\\s+is|it['’]?s|that\\s+was|there\\s+(?:were|are)|make\\s+it|we\\s+got|(?:i\\s+|we\\s+)?(?:counted|received))\\s+";

const CLEAR = new RegExp(`^\\s*${LEAD}(${SAID})?${NUMBER}\\s*${UNIT}\\s*(?:(?:of\\b|,)|(?=(?:in|at|from)\\b)|(?=[\\s.!]*$))(.*)$`, "i");
const BARE = new RegExp(`^\\s*${LEAD}(?:${SAID})?${NUMBER}\\s*(?:${UNIT})?\\s*(?:in\\s+all|in\\s+total)?[\\s.!]*$`, "i");

export function unitOf(raw: string | undefined): SaidUnit {
  const unit = raw?.toLowerCase();
  if (!unit || unit.startsWith("package")) return null;
  if (unit.startsWith("bottle") || unit.startsWith("btl")) return "bottle";
  if (unit.startsWith("case")) return "case";
  if (unit.startsWith("ml") || unit.startsWith("milli")) return "ml";
  return unit.startsWith("can") ? "can" : unit.startsWith("keg") ? "keg" : "bag_in_box";
}

/** The whole message is one amount: "12", "12 bottles", "it was 12 in all". */
export function bareAmount(text: string): SaidAmount | null {
  const found = BARE.exec(text);
  return found ? { value: found[1], unit: unitOf(found[2]) } : null;
}

/**
 * An amount said again in so many words: "6 bottles of the 2019", "it was 6
 * bottles". "The Rack 2 bottles" and "the 750 bottles" say which ones, so a
 * number is an amount only where the message opens with it, and never when it
 * is a year or a listed size. `unclear`: it could be either.
 */
export function clearAmount(text: string, options: readonly Option[]): { amount?: SaidAmount; rest: string; unclear?: true } {
  const found = CLEAR.exec(text);
  if (!found) return { rest: text };
  const [, said, value, unit, rest] = found;
  if (isYear(value) || options.some((option) => option.volumeMl === Number(value))) return { rest: text };
  const named = options.some((option) => [...option.name, ...option.place, option.code].includes(value));
  if (named && !said && !/[\p{L}\p{N}]/u.test(rest)) return { rest: "", unclear: true };
  return { amount: { value, unit: unitOf(unit) }, rest };
}
