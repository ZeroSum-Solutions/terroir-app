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

/** Both cases of every accented form, so a match never depends on how the database folds case outside plain letters. */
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
/** Any accented Latin letter: looser than FORMS and a third of the length, for a search too long to spell each one out. */
const ANY_LATIN = "À-ɏ";
const ANY_LATIN_LETTERS = lettersIn(ANY_LATIN);
/** Accent marks stored apart from their letter, as some imported names have them. */
const LOOSE_MARKS = "[\u0300-\u036f]*";
/** How a search is spelled out, from the most thorough to the shortest. The first that fits the address is sent. */
const SPELLINGS = [{ marks: true, compact: false }, { marks: false, compact: false }, { marks: false, compact: true }] as const;
type Spelling = (typeof SPELLINGS)[number];
/** Two plain letters that a label may print as one. */
const JOINED: Record<string, [string, string]> = { oe: ["o", "e"], œ: ["o", "e"], ae: ["a", "e"], æ: ["a", "e"], ss: ["s", "s"], ß: ["s", "s"], ẞ: ["s", "s"] };
const JOINED_FORMS: Record<string, string> = { oe: "œŒ", ae: "æÆ", ss: "ßẞ" };

const upper = (letter: string) => { const large = letter.toUpperCase(); return [...large].length === 1 ? large : letter; };

/** The letter without its accent, in lower case. */
function plainOf(letter: string): string {
  const bare = [...letter.normalize("NFD")][0].toLowerCase();
  return FORMS[bare] ? bare : [...FORM_LETTERS].find(([, forms]) => forms.has(bare))?.[0] ?? bare;
}

function letterPattern(letter: string, { marks, compact }: Spelling): string {
  const plain = plainOf(letter), forms = FORMS[plain];
  if (!forms && !/\p{L}/u.test(letter)) return letter.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  const loose = Boolean(compact && forms && /[a-z]/.test(plain));
  // Plain ASCII needs no second case: the match is case-blind for it everywhere.
  const base = /[a-z']/.test(plain) ? [plain] : [plain, upper(plain)];
  const known = new Set([...base, ...(loose ? ANY_LATIN_LETTERS : FORM_LETTERS.get(plain) ?? [])]);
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
    const pair = JOINED[part.toLowerCase()];
    return pair ? `(?:${pair.map((letter) => letterPattern(letter, spelling)).join("")}|[${JOINED_FORMS[pair.join("")]}])` : letterPattern(part, spelling);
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
