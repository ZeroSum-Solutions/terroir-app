import { asksAboutHealthOrDiet } from "../tools/health-question";

/** The names this venue holds, as people typed them. */
export type VenueNames = Readonly<{ wines: readonly Readonly<{ producer: string; name: string }>[]; places: readonly string[] }>;

/** One spelling for what is said and what is recorded: plain small letters, with one space for anything that is no letter or number. */
export const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** A label that ends as a place does. "What is in the House Red" asks about a wine, whatever a shelf is called. */
const SAYS_PLACE = /(?:^| )(?:cellar|bar|fridge|cooler|rack|bin|shelf|room|store|storeroom|kitchen|cabinet|warehouse|basement|door)(?: (?:\d{1,3}[a-z]?|[a-z]\d{0,3}))?$/;
/** A name that goes on from the words before it: "do we have any for my mother", "what about with pills". */
const GOES_ON = /^(?:for|with|without|if|when|after|before|while|and|or|can|is|in|to|my)\b/;
/** A longer record could carry a sentence of its own to a provider. */
const MAX_NAME_WORDS = 8;
const short = (name: string) => name.split(" ").length <= MAX_NAME_WORDS;
export const afterThe = (said: string) => said.replace(/^(?:the|our) /, "");

/** The venue's names, whole. A part of a name, a plural or a misspelling is not on record. Built and asked in linear time. */
export class NameBook {
  private readonly wines = new Set<string>();
  private readonly makers = new Set<string>();
  /** Names with their maker, which can only mean that wine. */
  private readonly whole = new Set<string>();
  /** What wine names start with, two words or more: "Bin 28" of "Bin 28 Shiraz". */
  private readonly starts = new Set<string>();
  private readonly places: ReadonlySet<string>;

  constructor(names: VenueNames) {
    for (const wine of names.wines) {
      const maker = fold(wine.producer), name = fold(wine.name);
      if (!short(maker) || !short(name)) continue;
      this.makers.add(maker);
      if (maker !== "" && name !== "" && !asksAboutHealthOrDiet(maker)) this.whole.add(`${maker} ${name}`);
      for (const said of [maker, name, `${maker} ${name}`]) this.wines.add(said);
      for (const said of [maker, name].map(afterThe)) {
        const words = said.split(" ");
        for (let end = 2; end <= words.length; end += 1) this.starts.add(words.slice(0, end).join(" "));
        this.starts.add(said);
      }
    }
    this.places = new Set(names.places.map(fold).filter(short));
  }

  isWine = (said: string) => said !== "" && this.wines.has(said);
  isMaker = (said: string) => said !== "" && this.makers.has(said);
  isPlace = (said: string) => said !== "" && this.places.has(said);
  isRoom = (said: string) => this.isPlace(said) && SAYS_PLACE.test(said) && !this.starts.has(afterThe(said));
  /** A name that can't be taken for a kind of wine: "do we have vegan red" may not be about Vegan Red, but "Bravo Vegan Red" is. */
  isPlainWine = (said: string) => this.whole.has(said) || this.isWine(said) && !GOES_ON.test(said) && !asksAboutHealthOrDiet(said);
}
