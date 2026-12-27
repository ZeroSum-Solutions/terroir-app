import { asksAboutHealthOrDiet } from "../tools/health-question";

/** The names this venue holds, as people typed them. */
export type VenueNames = Readonly<{ wines: readonly Readonly<{ producer: string; name: string }>[]; places: readonly string[] }>;

/** One spelling for what is said and what is recorded: plain small letters, with one space for anything that is no letter or number. */
export const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** A label that says it is a place. "What is in the House Red" asks about a wine, whatever a shelf is called. */
const SAYS_PLACE = /\b(?:cellar|bar|fridge|cooler|rack|bin|shelf|room|store|storeroom|kitchen|cabinet|warehouse|basement)\b/;

/** The venue's names, whole. A part of a name, a plural or a misspelling is not on record. Built and asked in linear time. */
export class NameBook {
  private readonly wines = new Set<string>();
  private readonly makers = new Set<string>();
  private readonly places: ReadonlySet<string>;

  constructor(names: VenueNames) {
    for (const wine of names.wines) {
      const maker = fold(wine.producer), name = fold(wine.name);
      this.makers.add(maker);
      for (const said of [maker, name, `${maker} ${name}`]) this.wines.add(said);
    }
    this.places = new Set(names.places.map(fold));
  }

  isWine = (said: string) => said !== "" && this.wines.has(said);
  isMaker = (said: string) => said !== "" && this.makers.has(said);
  isPlace = (said: string) => said !== "" && this.places.has(said);
  isRoom = (said: string) => this.isPlace(said) && SAYS_PLACE.test(said) && !this.isWine(said);
  /** A name that can't be taken for a kind of wine: "any vegan red" may not be about Vegan Red. */
  isPlainWine = (said: string) => this.isWine(said) && !asksAboutHealthOrDiet(said);
}
