import { NEGATION_PHRASES } from "@/lib/wine-intelligence/assistant-lexicon";

/** Whether a word in the request is asked for, refused, or can't be told apart. */
export type Verdict = "wanted" | "refused" | "unclear";

/** More ways a table says no, beside the shared lexicon's. */
const MORE_REFUSALS = [
  "less", "non", "never", "nor", "neither", "cannot", "couldnt", "wouldnt", "shouldnt", "aint",
  "hates", "hated", "hating", "dislikes", "disliked", "disliking", "loathes", "detests", "avoids", "refuses", "allergic to",
  "anything except", "everything but", "everything except", "all but", "instead of", "stay away from", "hold the", "skip the", "no longer", "steer clear of", "sick of", "tired of",
  "hardly", "barely", "scarcely", "far from", "anti", "forget", "ditch", "fed up with", "zero", "out of", "im over", "enough of", "bored of", "bored with",
];
const REFUSALS = [...NEGATION_PHRASES, ...MORE_REFUSALS].map(p => p.split(" "));
/** These hold a refusal word but refuse nothing. */
const NOT_A_REFUSAL = [
  "nothing but", "not only", "not just", "dont mind", "doesnt mind", "wouldnt mind", "not sure", "less than", "nothing wrong with", "no problem with",
  "no preference", "dont know", "more or less", "cant go wrong with", "why not",
].map(p => p.split(" "));
/** "No reds and whites" refuses both. "Not sweet and full" does not. */
const REFUSES_LISTS = new Set([
  "no", "without", "hate", "hates", "hated", "dislike", "dislikes", "avoid", "avoids", "except", "excluding", "other than", "apart from", "anything but", "rather than",
  "dont", "doesnt", "never", "allergic to",
]);
/** "Hates red and likes white": the second half is a wish. */
const TURNS_TO_A_WISH = new Set(["wants", "want", "likes", "like", "prefers", "prefer", "enjoys", "enjoy"]);
/** Words between a refusal and what it refuses: "not a big fan of", "not overly". They count only there. */
const BETWEEN = [
  ["big", "fan"], ["huge", "fan"], ["big", "on"], ["great", "fan"], ...[
    "fan", "fans", "keen", "fond", "into", "crazy", "mad", "stand", "interested", "care", "cares", "want", "wanted", "touch", "touches", "suitable",
    "overly", "particularly", "especially", "super", "extremely", "terribly", "remotely", "so", "as", "much", "be", "being", "ever", "other", "else",
  ].map(word => [word]),
];

/**
 * Things a wine can have that no record holds. "No oak for fish" refuses the oak and then names the dish, while
 * in "no room for sweet" the sweet is what is refused. Only these, and a plain "without", end at "for" or "with".
 */
const WINE_TRAITS = new Set([
  "oak", "oaky", "oaked", "tannin", "tannins", "tannic", "acid", "acids", "acidity", "acidic", "sulfites", "sulphites", "sulfur", "sulphur", "additives",
  "sugar", "alcohol", "fruit", "fruity", "butter", "buttery", "smoke", "smoky", "spice", "minerality", "yeast", "funk", "funky", "cork", "sediment", "chill",
]);

const EVERY = new Set(["any", "anything", "all", "every", "everything"]);

const startsAt = (words: readonly string[], at: number, phrase: readonly string[]) => phrase.every((part, i) => words[at + i] === part);
const longest = (words: readonly string[], at: number, list: readonly (readonly string[])[]) =>
  Math.max(0, ...list.filter(p => startsAt(words, at, p)).map(p => p.length));

/**
 * Follows a refusal through a request, from the word that says no to everything it reaches.
 * It holds across small words, joins what "or" and "nor" add, and ends at "but". When a word it
 * can't place comes in between, the next thing named is `unclear`: neither asked for nor refused.
 */
export class RefusalReader {
  private state: null | {
    word: string; lists: boolean; /** What the last thing named was. Null while nothing has been named yet. */ verdict: Verdict | null;
    /** An unknown word stands between the refusal and what comes next. */ blocked: boolean; /** That word was itself what was refused, so "for" starts something new. */ settled: boolean; /** A small word came after the last thing named. */ gap: boolean; joined: "or" | "and" | null; group: string;
  } = null;

  constructor(private readonly words: readonly string[], private readonly breaks: ReadonlySet<number>) {}

  /** Reads the small words at `at` that steer a refusal. Returns how many it used, or 0. */
  step(at: number): number {
    const plain = longest(this.words, at, NOT_A_REFUSAL);
    if (plain) { this.state = null; return plain; }
    const length = longest(this.words, at, REFUSALS);
    if (length) {
      const word = this.words.slice(at, at + length).join(" ");
      this.state = { word, lists: REFUSES_LISTS.has(word), verdict: null, blocked: false, settled: false, gap: false, joined: null, group: "" };
      return length;
    }
    return this.state && this.state.verdict === null ? longest(this.words, at, BETWEEN) : 0;
  }

  /** A comma before `at`. It ends most refusals, but not a list such as "not red, white or rosé". */
  comma(at: number) {
    const s = this.state;
    if (!s || !this.breaks.has(at) || s.verdict !== null) return;
    if (s.word === "no" || s.blocked) this.state = null; else s.blocked = true;
  }

  filler(at: number) {
    const word = this.words[at];
    // "Any white but sweet" refuses the sweet, while "any white, but dry" wishes for it. It is taken neither way.
    if (word === "but" && this.words.slice(0, at).some(before => EVERY.has(before))) {
      this.state = { word, lists: false, verdict: null, blocked: true, settled: false, gap: false, joined: null, group: "" };
      return;
    }
    const s = this.state;
    if (!s) return;
    s.gap = true;
    if (word === "but") this.state = null;
    else if (word === "or" || word === "and") s.joined = s.verdict === null ? null : word;
    else if (TURNS_TO_A_WISH.has(word) && s.verdict !== null) this.state = null;
    else if ((word === "for" || word === "with") && s.blocked && s.settled) this.state = null;
  }

  /** What the request says about the thing named at `at`. `group` tells things of one kind apart from others. */
  verdict(at: number, group: string): Verdict {
    const s = this.state;
    if (!s) return "wanted";
    let verdict: Verdict = "wanted";
    if (s.verdict === null) verdict = s.blocked ? "unclear" : "refused";
    else if (s.joined === "or" || this.listGoesOn(at, group)) verdict = s.verdict;
    else if (s.joined === "and") {
      const sameKind = s.group === group;
      // "And" joins two refusals or starts a wish. When it could be either, it is neither.
      verdict = s.lists && sameKind ? s.verdict : s.lists || sameKind ? "unclear" : "wanted";
    }
    // "Not in the mood for sweet white": what is unclear about "sweet" is unclear about the words right after it.
    else if (s.verdict === "unclear" && !s.gap && !this.breaks.has(at)) verdict = "unclear";
    if (verdict === "wanted") this.state = null;
    else this.state = { ...s, verdict, blocked: false, settled: false, gap: false, joined: null, group };
    return verdict;
  }

  /** A word that is on no label and means nothing here. The refusal reaches it, and may reach past it. */
  unknownWord(at: number): Verdict {
    const verdict = this.verdict(at, "name"), word = this.words[at];
    if (this.state) {
      const settled = WINE_TRAITS.has(word) || this.state.word === "without" && !word.endsWith("ing");
      this.state = { ...this.state, verdict: null, blocked: true, settled };
    }
    return verdict;
  }

  /** True when a refusal was left hanging at the end: "sweet wines, no thanks". */
  get hanging(): boolean { return this.state !== null && this.state.verdict === null && !this.state.blocked; }

  private listGoesOn(at: number, group: string): boolean {
    if (!this.breaks.has(at) || this.state?.group !== group) return false;
    for (let i = at; i < this.words.length && this.words[i] !== "but"; i++) if (this.words[i] === "or" || this.words[i] === "nor") return true;
    return false;
  }
}
