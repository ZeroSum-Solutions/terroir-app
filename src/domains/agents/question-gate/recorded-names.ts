import { asksAboutHealthOrDiet } from "../tools/health-question";

/** The names this venue holds, as people typed them. */
export type VenueNames = Readonly<{ wines: readonly Readonly<{ producer: string; name: string }>[]; places: readonly string[] }>;

/** One spelling for what is said and what is recorded: plain small letters, with one space for anything that is no letter or number. */
export const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** A label that ends as a place does, or is a code alone: "Rack A-1", "Walk-in", "A-01". "What is in the House Red" asks about a wine, whatever a shelf is called. */
const SAYS_PLACE = /(?:^| )(?:cellar|bar|fridge|cooler|rack|bin|shelf|room|store|storeroom|kitchen|cabinet|warehouse|basement|door|wall|walk in)(?: (?:\d{1,3}[a-z]?|[a-z]\d{0,3})){0,2}$|^[a-z] ?\d{1,3}$/;
/** A name that promises a wine has less of something. Nothing here records that, so it is no plain name. */
const PROMISES = /\b(?:low|zero|no|0) (?:sugar|alcohol)\b|\balcohol free\b|\b(?:non|de) ?alcoholi/;
const speaksOfHealth = (said: string) => asksAboutHealthOrDiet(said) || PROMISES.test(said);
/** A name that goes on from the words before it: "do we have any for my mother", "what about with pills". */
const GOES_ON = /^(?:for|with|without|if|when|after|before|while|and|or|can|is|in|to|my)\b/;
/** A longer record could carry a sentence of its own to a provider. */
const MAX_NAME_WORDS = 8;
const short = (name: string) => name.split(" ").length <= MAX_NAME_WORDS;
export const afterThe = (said: string) => said.replace(/^(?:the|our) /, "");
/** "Bin 28" and "Bin28" are one label. */
const tight = (said: string) => afterThe(said).replaceAll(" ", "");
const IS_CODE = /^(?=.*\p{L})(?=.*\p{N})/u;

/** The venue's names, whole. A part of a name, a plural or a misspelling is not on record. Built and asked in linear time. */
export class NameBook {
  private readonly wines = new Set<string>();
  private readonly makers = new Set<string>();
  /** The places that a wine's name holds, however they are spaced: "Bin 28" of "Test Bin28 Shiraz". A place called that may mean the wine. */
  private readonly inWines = new Set<string>();
  private readonly places: ReadonlySet<string>;

  constructor(names: VenueNames) {
    this.places = new Set(names.places.map(fold).filter(short));
    const labels = new Set([...this.places].map(tight));
    const longest = Math.max(0, ...[...labels].map((label) => label.length));
    const found = (label: string) => { if (labels.has(label)) this.inWines.add(label); };
    for (const wine of names.wines) {
      const maker = fold(wine.producer), name = fold(wine.name);
      const words = `${maker} ${name}`.trim().split(" ");
      words.forEach((first, from) => {
        // One word of a name is no place, unless it is a code: "Cellar" is not taken by "Cellar Door Red".
        if (IS_CODE.test(first)) found(first);
        for (let label = first, next = from + 1; next < words.length; next += 1) {
          label += words[next];
          if (label.length > longest) break;
          found(label);
        }
      });
      for (const said of [maker, name]) found(tight(said));
      if (!short(maker) || !short(name)) continue;
      this.makers.add(maker);
      for (const said of [maker, name, `${maker} ${name}`]) this.wines.add(said);
    }
  }

  isWine = (said: string) => said !== "" && this.wines.has(said);
  isMaker = (said: string) => said !== "" && this.makers.has(said);
  isPlace = (said: string) => said !== "" && this.places.has(said);
  /** Asked as a place in so many words: "which bottles are in 2B". It still may be no wine's name, nor speak of health: "in Low Sugar". */
  isShelf = (said: string) => this.isPlace(said) && !this.inWines.has(tight(said)) && !speaksOfHealth(said);
  isRoom = (said: string) => this.isShelf(said) && SAYS_PLACE.test(said);
  /** A name that can't be taken for a kind of wine: "do we have vegan red" may not be about Vegan Red. */
  isPlainWine = (said: string) => this.isWine(said) && !GOES_ON.test(said) && !speaksOfHealth(said);
}
