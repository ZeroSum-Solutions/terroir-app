/**
 * Turns what a person types into patterns the database can match.
 *
 * The database keeps names as they are on the label and has no accent-free copy,
 * so each letter is widened to its accented forms. A letter typed with an accent
 * is always part of its own pattern: a name typed exactly is always found.
 */
export type SearchWord = { word: string; pattern: string };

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

/** Any accented Latin letter: looser than FORMS and a third of the length, for a search too long to spell each one out. */
const ANY_LATIN = "À-ɏ";
const ANY_LATIN_LETTERS = lettersIn(ANY_LATIN);
/** Accent marks stored apart from their letter, as some imported names have them. */
const LOOSE_MARKS = "[\u0300-\u036f]*";
/** How a search is spelled out, from the most thorough to the shortest. The first that fits the address is sent. */
const SPELLINGS = [
  { every: true, marks: true, compact: false }, { every: false, marks: true, compact: false },
  { every: true, marks: false, compact: false }, { every: false, marks: false, compact: false },
  { every: false, marks: false, compact: true },
] as const;
type Spelling = (typeof SPELLINGS)[number];
/** Two plain letters that a label may print as one. */
const JOINED: Record<string, [string, string]> = { oe: ["o", "e"], œ: ["o", "e"], ae: ["a", "e"], æ: ["a", "e"], ss: ["s", "s"], ß: ["s", "s"], ẞ: ["s", "s"] };
const JOINED_FORMS: Record<string, string> = { oe: "œŒ", ae: "æÆ", ss: "ßẞ" };
const ACCENTED_AE = "ǢǣǼǽ";

const upper = (letter: string) => { const large = letter.toUpperCase(); return [...large].length === 1 ? large : letter; };

/** The letter without its accent, in lower case. */
function plainOf(letter: string): string {
  return plainKey([...letter.normalize("NFD")][0].toLowerCase());
}

function letterPattern(letter: string, { every, marks, compact }: Spelling): string {
  const plain = plainOf(letter), forms = every ? ALL_FORMS.get(plain) : FORMS[plain];
  if (!forms && !/\p{L}/u.test(letter)) return letter.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  const loose = Boolean(compact && forms && /[a-z]/.test(plain));
  // Plain ASCII needs no second case: the match is case-blind for it everywhere.
  const base = /[a-z']/.test(plain) ? [plain] : [plain, upper(plain)];
  const known = new Set([...base, ...(loose ? ANY_LATIN_LETTERS : (every ? ALL_LETTERS : FORM_LETTERS).get(plain) ?? [])]);
  let letters = [...new Set(base)].join("") + (loose ? ANY_LATIN : forms ?? "");
  for (const own of [letter, [...letter.toLowerCase()][0], upper(letter)]) {
    if (!/[a-z]/i.test(own) && !known.has(own)) { known.add(own); letters += own; }
  }
  return (letters.length === 1 ? letters : `[${letters}]`) + (marks ? LOOSE_MARKS : "");
}

function wordPattern(word: string, spelling: Spelling): string {
  // Marks belong to the letter before them. A word of nothing but marks is looked for as typed: an empty pattern would match every receipt.
  const typed = word.normalize("NFC"), parts = (typed.replace(/[\u0300-\u036f]/g, "") || typed).match(/[oO][eE]|[aA][eE]|[sS][sS]|[\s\S]/gu) ?? [];
  return parts.map((part) => {
    // "ǽ" is read as "æ", and keeps its own place in the set.
    const accented = ACCENTED_AE.includes(part), pair = JOINED[accented ? "æ" : part.toLowerCase()];
    if (!pair) return letterPattern(part, spelling);
    const key = pair.join(""), one = JOINED_FORMS[key] + (key === "ae" && (spelling.every || accented) ? ACCENTED_AE : "");
    return `(?:${pair.map((letter) => letterPattern(letter, spelling)).join("")}|[${one}]${spelling.every && spelling.marks ? LOOSE_MARKS : ""})`;
  }).join("");
}

/** The search as separate words. Control characters separate words, as spaces do. */
export function historySearchWords(search: string): string[] {
  return search.split(/[\s\p{Cc}]+/u).filter(Boolean);
}

const encodedLength = (text: string) => new URLSearchParams([["", text]]).toString().length;

/** One pattern for each typed word, or null when even the short form would make the address too long. */
export function historySearchPatterns(search: string): SearchWord[] | null {
  for (const spelling of SPELLINGS) {
    const words = historySearchWords(search).map((word) => ({ word, pattern: wordPattern(word, spelling) }));
    // Each pattern is sent for three columns, inside quotes that double its backslashes.
    if (words.reduce((sum, { pattern }) => sum + WORD_FRAME + 3 * encodedLength(pattern.replace(/["\\]/g, "\\$&")), 0) <= HISTORY_FILTER_MAX) return words;
  }
  return null;
}
