import { z } from "zod";

import { RESERVED_HANDLES } from "@/domains/pilot/people/port";

/** What a producer's name can be, and when two of them are the same. The database applies the same rules. */

/** As long as a wine page may write its producer's name. */
export const PRODUCER_NAME_MAX = 200;

/** Letters that people also write in another way, and that no normal form takes apart. */
const ALSO_WRITTEN: Record<string, string> = { œ: "oe", æ: "ae", ß: "ss", ø: "o", ł: "l", đ: "d", ı: "i", ς: "σ" };
/** The straight one, the two curly ones, and the letters U+02B9 to U+02BF that look like one. */
const APOSTROPHES = /['\u2018\u2019\u02b9-\u02bf]/gu;
/**
 * What two names are compared by. Capitals, accents, apostrophes, punctuation and invisible characters never count. It keeps
 * the letters of every alphabet, which `identity_normalize_text` (0097) drops. In the database letters and digits are
 * `[[:alpha:]]` and `[[:digit:]]` with the collation `und-x-icu`. It has no class for `\p{M}`, so the migration lists those code
 * points, as `ignorable` in 0199 lists its own: without them two Japanese or Hindi names become one. U+1CCD6 to U+1CCF9 are
 * folded by hand to A to Z and 0 to 9. A test compares the two over the names in `port.test.ts`.
 */
export function producerNameKey(name: string): string {
  return name.normalize("NFKD").replace(APOSTROPHES, "").replace(/[\p{Default_Ignorable_Code_Point}\u0300-\u036f]/gu, "").toLowerCase()
    .replace(/[œæßøłđıς]/g, (letter) => ALSO_WRITTEN[letter]).replace(/[^\p{L}\p{M}\p{Nd}]+/gu, " ").trim();
}
/** What a search looks through: the words of the key, and those behind an apostrophe, so that "yquem" finds "Château d’Yquem". */
export function producerSearchWords(name: string): string[] {
  return [...new Set([name, name.replace(APOSTROPHES, " ")].flatMap((one) => producerNameKey(one).split(" ")))];
}
/** "Terroir al Límit" is a producer. "Terroir" alone and "Terroir Support" would pass for us. */
function readsAsOurs(name: string): boolean {
  const [first, second] = producerNameKey(name).split(" ");
  return first === "terroir" && (second === undefined || (RESERVED_HANDLES as readonly string[]).includes(second));
}
/**
 * Letters of any alphabet, digits, spaces and the signs that producers' names use. No pictures, and no pile of accents. The
 * database refuses it untrimmed, and needs the list of `\p{M}` here too.
 */
export const producerNameSchema = z.string().trim().min(1).max(PRODUCER_NAME_MAX).refine((name) =>
  /^[\p{L}\p{M}\p{Nd} \u200c\u200d'‘’.,&()[\]/+:·・°–-]+$/u.test(name) && !/\p{M}{4}/u.test(name.normalize("NFC")) && producerNameKey(name) !== "" && !readsAsOurs(name));
