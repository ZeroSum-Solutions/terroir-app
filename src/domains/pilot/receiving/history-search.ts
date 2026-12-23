/**
 * Turns what a person types into patterns the database can match.
 *
 * The database keeps names as they are on the label and has no accent-free copy,
 * so each letter is widened to its accented forms. A letter typed with an accent
 * is always part of its own pattern: a name typed exactly is always found.
 */
export type SearchWord = {
  word: string;
  /** What the database is asked for. */
  pattern: string;
  /** Null when `pattern` says exactly what was typed. Otherwise it also finds other names, and each row must match this too. */
  exact: string | null;
};

/**
 * The longest search filter, counted as it travels in the address. Gateways
 * commonly refuse an address near 8,000 characters; this leaves room for the rest.
 */
export const HISTORY_FILTER_MAX = 5_000;
/** The three column names, operators and quotes around the pattern of one word. */
const WORD_FRAME = 160;

/** Both cases of the common accented forms and of letters no accent can be taken off, such as ø, so a match never depends on how the database folds case outside plain letters. */
const FORMS: Record<string, string> = {
  a: "à-åÀ-ÅĀ-ą", c: "çÇĆ-č", d: "Ď-đ", e: "è-ëÈ-ËĒ-ě", g: "Ĝ-ģ", h: "Ĥ-ħ", i: "ì-ïÌ-ÏĨ-ı", j: "Ĵĵ", k: "Ķ-ĸ", l: "Ĺ-ł", n: "ñÑŃ-ŋ",
  o: "ò-öÒ-ÖøØŌ-ő", r: "Ŕ-ř", s: "Ś-šȘș", t: "Ţ-ŧȚț", u: "ù-üÙ-ÜŨ-ų", w: "ŴŵẀ-ẅ", y: "ýÿÝŶ-ŸỲỳ", z: "Ź-ž",
  α: "άΆ", ε: "έΈ", η: "ήΉ", ι: "ίϊΐΊΪ", ο: "όΌ", σ: "ςΣ", υ: "ύϋΰΎΫ", ω: "ώΏ",
  г: "ґҐ", е: "ёЁ", и: "йЙ", і: "їЇ", у: "ўЎ", "'": "’",
};
/** Every letter in a list such as "ñÑŃ-ŋ". Typed text is only ever looked up in these sets, never run as a pattern here. */
function lettersIn(list: string): ReadonlySet<string> {
  const letters = new Set<string>(), points = [...list];
  for (let at = 0; at < points.length; at += 1) {
    const last = points[at + 1] === "-" && at + 2 < points.length ? points[at + 2] : points[at];
    for (let code = points[at].codePointAt(0)!; code <= last.codePointAt(0)!; code += 1) letters.add(String.fromCodePoint(code));
    if (last !== points[at]) at += 2;
  }
  return letters;
}
const FORM_LETTERS = new Map(Object.entries(FORMS).map(([plain, forms]) => [plain, lettersIn(forms)]));
const plainKey = (bare: string) => FORMS[bare] ? bare : [...FORM_LETTERS].find(([, forms]) => forms.has(bare))?.[0] ?? bare;

/** Latin, Greek and Cyrillic, up to the letters with two accents that Vietnamese and older Greek use. */
const ACCENTED_BLOCKS = [[0xc0, 0x24f], [0x370, 0x52f], [0x1e00, 0x1fff]] as const;
/** Sorted letters as the inside of a pattern set: "ạảấ" becomes "ạ-ấ" only where every letter between belongs. */
function asRanges(letters: Iterable<string>): string {
  const codes = [...letters].map((letter) => letter.codePointAt(0)!).sort((a, b) => a - b);
  let text = "";
  for (let at = 0; at < codes.length;) {
    let end = at;
    while (codes[end + 1] === codes[end] + 1) end += 1;
    text += String.fromCodePoint(codes[at]) + (end - at > 1 ? "-" : "") + (end > at ? String.fromCodePoint(codes[end]) : "");
    at = end + 1;
  }
  return text;
}
/** FORMS and every other letter that Unicode builds from the same plain one. */
const ALL_LETTERS = new Map([...FORM_LETTERS].map(([plain, letters]) => [plain, new Set(letters)]));
for (const [from, to] of ACCENTED_BLOCKS) for (let code = from; code <= to; code += 1) {
  const letter = String.fromCodePoint(code), [bare, mark] = [...letter.normalize("NFD")];
  if (!mark || !/\p{L}/u.test(letter)) continue;
  const plain = plainKey(bare.toLowerCase());
  ALL_LETTERS.set(plain, (ALL_LETTERS.get(plain) ?? new Set()).add(letter));
}
const ALL_FORMS = new Map([...ALL_LETTERS].map(([plain, letters]) => [plain, asRanges(letters)]));

/** Accent marks stored apart from their letter, as some imported names have them. */
const LOOSE_MARKS = "[\u0300-\u036f]*";
/** Every accented letter and accent mark of the Latin, Greek and Cyrillic blocks, and so all of ALL_FORMS that is a letter. */
const ANY_ACCENTED = "\u00c0-\u1fff";
const isAnyAccented = (letter: string) => letter >= "\u00c0" && letter <= "\u1fff";
/** Two plain letters that a label may print as one. */
const JOINED: Record<string, [string, string]> = { oe: ["o", "e"], œ: ["o", "e"], ae: ["a", "e"], æ: ["a", "e"], ss: ["s", "s"], ß: ["s", "s"], ẞ: ["s", "s"] };
const JOINED_FORMS: Record<string, string> = { oe: "œŒ", ae: "æÆǢǣǼǽ", ss: "ßẞ" };
const ACCENTED_AE = "ǢǣǼǽ";

const upper = (letter: string) => { const large = letter.toUpperCase(); return [...large].length === 1 ? large : letter; };

/** The letter without its accent, in lower case. */
function plainOf(letter: string): string {
  return plainKey([...letter.normalize("NFD")][0].toLowerCase());
}

/** Typed text as itself in a pattern. Every typed character goes through here, letters too, so none can be read as an instruction. */
const literally = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/** Everything one typed letter may be on a label, as the inside of a set, or null for a character that is only itself. */
function lettersFor(letter: string): string | null {
  const plain = plainOf(letter), forms = ALL_FORMS.get(plain);
  if (!forms && !/\p{L}/u.test(letter)) return null;
  // Plain ASCII needs no second case: the match is case-blind for it everywhere.
  const base = /[a-z']/.test(plain) ? [plain] : [plain, upper(plain)], known = new Set([...base, ...(ALL_LETTERS.get(plain) ?? [])]);
  let letters = [...new Set(base)].map(literally).join("") + (forms ?? "");
  for (const own of [letter, [...letter.toLowerCase()][0], upper(letter)]) {
    if (!/[a-z]/i.test(own) && !known.has(own)) { known.add(own); letters += literally(own); }
  }
  return letters;
}

function exactLetter(letter: string): string {
  const letters = lettersFor(letter);
  return letters === null ? literally(letter) : `${letters.length === 1 ? letters : `[${letters}]`}${LOOSE_MARKS}`;
}

/** A third of the length: the plain letters, or any accented one. It finds all that `exactLetter` finds, and more. */
function roughLetters(typed: string[]): string {
  if (!typed.every((letter) => /\p{L}/u.test(letter))) return typed.map(exactLetter).join("");
  const others = [...new Set(typed.flatMap((letter) => [plainOf(letter), upper(plainOf(letter)), letter, upper(letter)])
    .map((letter) => /[A-Z]/.test(letter) ? letter.toLowerCase() : letter))].filter((letter) => !isAnyAccented(letter));
  return `[${others.map(literally).join("")}${ANY_ACCENTED}]+`;
}

function wordPattern(word: string, rough: boolean): string {
  // Marks belong to the letter before them. A word of nothing but marks is looked for as typed: an empty pattern would match every receipt.
  const typed = word.normalize("NFC"), parts = (typed.replace(/[\u0300-\u036f]/g, "") || typed).match(/[oO][eE]|[aA][eE]|[sS][sS]|[\s\S]/gu) ?? [];
  return parts.map((part) => {
    // "ǽ" is read as "æ", and keeps its own place in the set.
    const pair = JOINED[ACCENTED_AE.includes(part) ? "æ" : part.toLowerCase()];
    if (rough) return roughLetters(pair ?? [part]);
    return pair ? `(?:${pair.map(exactLetter).join("")}|[${JOINED_FORMS[pair.join("")]}]${LOOSE_MARKS})` : exactLetter(part);
  }).join("");
}

/** The search as separate words. Control characters separate words, as spaces do. */
export function historySearchWords(search: string): string[] {
  return search.split(/[\s\p{Cc}]+/u).filter(Boolean);
}

const encodedLength = (text: string) => new URLSearchParams([["", text]]).toString().length;

/** Whether the patterns fit the address. Each is sent for three columns, inside quotes that double its backslashes. */
function fits(words: SearchWord[]): boolean {
  return words.reduce((sum, { pattern }) => sum + WORD_FRAME + 3 * encodedLength(pattern.replace(/["\\]/g, "\\$&")), 0) <= HISTORY_FILTER_MAX;
}

/**
 * One pattern for each typed word, or null when the search is too long to send.
 *
 * The same words find the same receipts at any length. Two or three ordinary
 * words, spelled out in full for three columns, are already too long for an
 * address, so those are sent in a short form that finds too much, never too
 * little, and the reader checks every row against `exact`.
 */
export function historySearchPatterns(search: string): SearchWord[] | null {
  const typed = historySearchWords(search), exact = typed.map((word) => ({ word, pattern: wordPattern(word, false), exact: null }));
  if (fits(exact)) return exact;
  const rough = exact.map(({ word, pattern }) => ({ word, pattern: wordPattern(word, true), exact: pattern }));
  return fits(rough) ? rough : null;
}
