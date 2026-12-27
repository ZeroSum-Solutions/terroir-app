import { asksAboutHealthOrDiet } from "../tools/health-question";

/** The names this venue holds, as people typed them. */
export type VenueNames = Readonly<{ wines: readonly Readonly<{ producer: string; name: string }>[]; places: readonly string[] }>;

/** One spelling for what is said and what is recorded: plain small letters, with one space for anything that is no letter or number. */
export const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** A label that ends as a place does, or is a code alone: "Rack A-1", "Walk-in", "A-01". "What is in the House Red" asks about a wine, whatever a shelf is called. */
const SAYS_PLACE = /(?:^| )(?:cellar|bar|fridge|cooler|rack|bin|shelf|room|store|storeroom|kitchen|cabinet|warehouse|basement|door|wall|walk in)(?: (?:\d{1,3}[a-z]?|[a-z]\d{0,3})){0,2}$|^[a-z] ?\d{1,3}$/;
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
  /** Every two words or more that follow each other in a wine's name: "Bin 28" of "Test Bin 28 Shiraz". A place called that may mean the wine. */
  private readonly inWines = new Set<string>();
  private readonly places: ReadonlySet<string>;

  constructor(names: VenueNames) {
    for (const wine of names.wines) {
      const maker = fold(wine.producer), name = fold(wine.name);
      const words = `${maker} ${name}`.trim().split(" ");
      words.forEach((_, from) => {
        for (let end = from + 2; end <= Math.min(words.length, from + MAX_NAME_WORDS); end += 1) this.inWines.add(words.slice(from, end).join(" "));
      });
      for (const said of [maker, name]) this.inWines.add(afterThe(said));
      if (!short(maker) || !short(name)) continue;
      this.makers.add(maker);
      for (const said of [maker, name, `${maker} ${name}`]) this.wines.add(said);
    }
    this.places = new Set(names.places.map(fold).filter(short));
  }

  isWine = (said: string) => said !== "" && this.wines.has(said);
  isMaker = (said: string) => said !== "" && this.makers.has(said);
  isPlace = (said: string) => said !== "" && this.places.has(said);
  /** Asked as a place in so many words: "which bottles are in 2B". It still may be no wine's name, nor speak of health: "in Low Sugar". */
  isShelf = (said: string) => this.isPlace(said) && !this.inWines.has(afterThe(said)) && !asksAboutHealthOrDiet(said);
  isRoom = (said: string) => this.isShelf(said) && SAYS_PLACE.test(said);
  /** A name that can't be taken for a kind of wine: "do we have vegan red" may not be about Vegan Red. */
  isPlainWine = (said: string) => this.isWine(said) && !GOES_ON.test(said) && !asksAboutHealthOrDiet(said);
}
