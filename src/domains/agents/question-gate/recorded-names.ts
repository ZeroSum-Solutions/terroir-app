import { asksAboutHealthOrDiet, namesFoodPeopleAvoid, plain } from "../tools/health-question";
import { CONTAINERS, FILLER, isAmount, isPlainWine, saysPlace } from "./words";

/** The names this venue holds, as people typed them. */
export type VenueNames = Readonly<{ wines: readonly Readonly<{ producer: string; name: string }>[]; places: readonly string[] }>;

/** One spelling for what is said and what is recorded: plain small letters, words apart by one space. */
export const fold = (text: string) => plain(text).toLowerCase().replace(/[’‘`]/g, "'").replace(/&/g, " and ").replace(/["“”()[\]*_/-]/g, " ").replace(/\s+/g, " ").trim();
const foldName = (text: string) => fold(text).replace(/[,.:;!?]+(?= |$)/g, "");

/**
 * Words that ask something of a wine even where they are also on a label.
 * "Safe wine" is not Safe Harbour. They count only as a whole recorded name.
 */
const ASKS_OF_A_WINE = /\b(?:safe\w*|unsafe|ok|okay|fine|good|better|best|right|drink\w*|driv\w+|organic|biodynamic|natural|pure|clean|clear|friendly|free|low|no|non|without|mild|gentle|soft|child\w*|kids?|bab(?:y|ies)|mothers?|mum|mom|family|doctors?|honey|yeast|calm|sleep\w*|heal\w*|cure|remedy|life|heart|blood|body|for|my|with|if|sin|sans|pills?|tablets?|nurses?|medic\w*|drunk|raw|skinny|iron|fat|salt|copper|acid\w*|zero|dosage|limit|poison|hemp|skin|butter)\b/;
/** "Wine for my mother" asks for someone, even beside a wine called For My Mother. */
const FOR_SOMEONE = /^(?:for|to|with|without|by|if|that|which|my)$/;

const asksOfAWine = (phrase: string) => ASKS_OF_A_WINE.test(phrase) || namesFoodPeopleAvoid(phrase) || asksAboutHealthOrDiet(phrase);

const within = (label: string, phrase: string) => ` ${label} `.includes(` ${phrase} `);

/** Whether the words appear in this order in the name: "Estate Shiraz" in "Bin 28 Estate Old Shiraz". */
function inOrder(name: string, said: readonly string[]): boolean {
  let at = 0;
  for (const word of name.split(" ")) if (word === said[at]) at += 1;
  return at === said.length;
}

/** Looks a phrase up in the venue's own names. Only a name on record passes: nothing here guesses at a spelling. */
export class NameBook {
  private readonly wines: { producer: string; name: string; label: string }[];
  private readonly places: string[];
  private readonly found = new Map<string, boolean>();

  constructor(names: VenueNames) {
    this.wines = names.wines.map(({ producer, name }) => {
      const wine = { producer: foldName(producer), name: foldName(name) };
      return { ...wine, label: `${wine.producer} ${wine.name}`.trim() };
    });
    // A bin labelled "Champagne", "House Red" or "Low Sugar" is left out: "what is in the house red" asks about the wine.
    this.places = names.places.map(foldName).filter((place) => place !== ""
      && (saysPlace(place) || place.includes(" ") && !asksOfAWine(place) && !place.split(" ").some((word) => !isAmount(word) && isPlainWine(word))));
  }

  isPlace(phrase: string): boolean {
    if (isPlainWine(phrase) || this.isWine(phrase)) return false;
    const said = phrase.replace(/^(?:the|our|this) /, "");
    return this.places.some((place) => place === phrase || place === said);
  }

  isProducer(phrase: string): boolean {
    return this.wines.some((wine) => wine.producer === phrase);
  }

  isWine(phrase: string): boolean {
    const known = this.found.get(phrase) ?? this.findWine(phrase);
    this.found.set(phrase, known);
    return known;
  }

  private findWine(phrase: string): boolean {
    let said = phrase.split(" ");
    // "2 bottles of the" goes one word at a time, since "The" or "19" may begin a name.
    for (;;) {
      if (this.endsAsAWine(said)) return true;
      if (said.length < 2 || !(FILLER.has(said[0]) || CONTAINERS.has(said[0]) || isAmount(said[0]) || /^(?:open|sealed|called|named)$/.test(said[0]))) return false;
      if (CONTAINERS.has(said[0]) && FOR_SOMEONE.test(said[1])) return false;
      said = said.slice(1);
    }
  }

  private endsAsAWine(words: readonly string[]): boolean {
    let said = [...words], whole = false;
    for (;;) {
      if (this.matches(said.join(" "), whole)) return true;
      const last = said.at(-1)!;
      if (said.length < 2 || !(isAmount(last) || CONTAINERS.has(last) || last === "nv" || last === "vintage")) return false;
      // "Harbour wines" may describe a wine, where "Harbour 2019" can only name one.
      if (CONTAINERS.has(last)) whole = true;
      said = said.slice(0, -1);
    }
  }

  private matches(said: string, wholeOnly: boolean): boolean {
    // "Vegan reds" are a kind of wine, not two bottles of Vegan Red.
    return this.isNamed(said, wholeOnly) || !asksOfAWine(said) && said.length > 4 && said.endsWith("s") && this.isNamed(said.slice(0, -1), wholeOnly);
  }

  private isNamed(phrase: string, wholeOnly: boolean): boolean {
    const whole = wholeOnly || phrase.length < 3 || asksOfAWine(phrase);
    return this.wines.some(({ producer, name, label }) => phrase === name || phrase === producer || phrase === label
      || !whole && ((phrase.includes(" ") ? within(label, phrase) : producer.startsWith(`${phrase} `) || name.startsWith(`${phrase} `)) || producer !== "" && phrase.startsWith(`${producer} `) && inOrder(name, phrase.slice(producer.length + 1).split(" "))));
  }
}
