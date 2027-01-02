import type { ListingCard, MarketRead, Price } from "@/domains/pilot/market/port";
import { COST_CURRENCY_EXPONENTS } from "@/domains/pilot/receiving/cost";

/** What Market says about a wine, a price and a day. */
type Wine = NonNullable<ListingCard["wine"]>;

/**
 * "180.00", as `readAmount` takes it: a third decimal stands only where one is needed, and then with a zero after it, or 12.345 could
 * be twelve thousand. The digits stay text all the way, so no cent is lost.
 */
export function amountText({ amountMinor, currency }: Price): string {
  const places = COST_CURRENCY_EXPONENTS[currency];
  if (places === 0) return amountMinor;
  const digits = amountMinor.padStart(places + 1, "0");
  return `${digits.slice(0, -places)}.${digits.slice(-places)}`.replace(/(\.\d\d)(\d)$/, (_, two: string, third: string) => (third === "0" ? two : `${two}${third}0`));
}
/** "EUR 1,800.00". The code and not a sign, because $ is the sign of three of the currencies. */
export function priceWords(price: Price): string {
  return new Intl.NumberFormat("en", { style: "currency", currency: price.currency, currencyDisplay: "code" })
    .format(amountText(price) as Intl.StringNumericLiteral).replace("\u00a0", " ");
}
export const samePrice = (one: Price | null, other: Price | null) => one?.amountMinor === other?.amountMinor && one?.currency === other?.currency;

export const vintageWords = (vintage: Wine["vintage"]) => (vintage === null ? "no vintage given" : vintage === "non_vintage" ? "non-vintage" : String(vintage));
/** "Clos Exemple, 2019, 750 ml", for beside the wine's own name. */
export const bottleWords = (wine: Pick<Wine, "producer" | "vintage">, sizeMl: number) => `${wine.producer}, ${vintageWords(wine.vintage)}, ${sizeMl} ml`;

/** "January 25, 2027", in the reader's own language and time zone. */
export const dayWords = (at: string, locale?: string) => new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(new Date(at));

type State = Pick<ListingCard, "state" | "bottleGone" | "expiresAt">;
const goneWords = (whose: string) => `The bottle was opened or taken out of ${whose} collection`;
/** What became of a listing, for a member who reads it. Only the seller ever gets `paused`. */
export function stateWords({ state, bottleGone, expiresAt }: State): string {
  switch (state) {
    case "open": return `On show until ${dayWords(expiresAt)}.`;
    case "agreed": return `The seller accepted an offer, so nobody else can make one now.${bottleGone ? ` ${goneWords("the seller’s")}.` : ""}`;
    case "bottle_gone": return `${goneWords("the seller’s")}, so this is off show.`;
    case "paused": return "Off show for now.";
    case "expired": return "This listing has run out.";
    case "ended": return "The seller ended this listing.";
  }
}
/** The same for its seller. `outcome` is how they ended it. */
export function ownStateWords(listing: State & Pick<ListingCard, "seller" | "wine">, outcome: "finished" | "taken_down" | null): string {
  switch (listing.state) {
    case "open": return missedBecause(listing) ?? stateWords(listing);
    case "agreed": return `You accepted an offer, so nobody else can make one now.${listing.bottleGone ? ` ${goneWords("your")}.` : ""}`;
    case "bottle_gone": return `${goneWords("your")}, so this is off show.`;
    case "paused": return "Nobody can see this now, because you’re suspended.";
    case "expired": return "Its days are over, so it’s off show until you save it again.";
    case "ended": return outcome === "finished" ? "You said that the sale is done." : "You took this down.";
  }
}
/** Why members may miss a listing that is open, or null. Its state doesn't tell. */
function missedBecause({ seller, wine }: Pick<ListingCard, "seller" | "wine">): string | null {
  if (seller.state !== "member") return "Members can’t see your name now, so they may not see this listing. Your profile or the Safety page says why.";
  return wine === null ? "The wine’s page was taken away, so members can’t find this in the list now. They can if the page comes back, or once you link the bottle to another page and save this again." : null;
}

type Offer = NonNullable<MarketRead<"enquiry">["offer"]>;
/** What became of the reader's own offer. */
export function offerWords({ state, price, madeAt }: Offer, listing: Pick<ListingCard, "state"> | null): string {
  const offer = priceWords(price);
  switch (state) {
    case "waiting": return `You offered ${offer} on ${dayWords(madeAt)}. The seller hasn’t answered it yet.`;
    case "accepted": return listing?.state === "ended" ? `The seller accepted your offer of ${offer}, and says that the sale is done.` : `The seller accepted your offer of ${offer}.`;
    case "declined": return `The seller declined your offer of ${offer}.`;
    case "withdrawn": return `You took back your offer of ${offer}.`;
    case "closed": return `Your offer of ${offer} is closed, so the seller can’t accept it any more.`;
  }
}
/** The same for the seller, about a buyer's offer. */
export function theirOfferWords({ state, price }: Offer): string {
  const offer = priceWords(price);
  switch (state) {
    case "waiting": return `Offers ${offer}`;
    case "accepted": return `You accepted ${offer}.`;
    case "declined": return `You declined ${offer}.`;
    case "withdrawn": return `Took back an offer of ${offer}.`;
    case "closed": return `The offer of ${offer} is closed.`;
  }
}

/** "2019", "May 2019", "May 17, 2019", in the reader's own language. A calendar date has no time zone. */
export function whenWords(when: string | null, locale?: string): string {
  if (when === null) return "Date not known";
  const [year, month, day] = when.split("-").map(Number);
  if (month === undefined) return when;
  return new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", ...(day && { day: "numeric" }), timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, day ?? 1)));
}

/* The kinds, sources and confidences are those of `bottles/port.ts`, told here to somebody else than the owner. */
const RECORDED: Record<string, string> = {
  added: "Added to the seller’s collection", move: "Moved within the collection", placed: "Put in its place in storage", left: "Taken out of its place in storage",
  take_out: "Taken out of the seller’s collection", put_back: "Put back in the seller’s collection", year: "The seller corrected its vintage",
};
const SAID: Record<string, string> = { bought: "Bought", gift: "Received as a gift", inherited: "Inherited", stored: "Kept somewhere", inspected: "Looked at closely" };
const KNOWN: Record<string, string> = {
  memory: "they were there", paper: "a receipt or other paper", bottle: "the bottle or its label", seller: "whoever sold it to them said so", someone: "somebody told them",
};
const SURE: Record<string, string> = { sure: "They are sure.", likely: "They think this is right.", unsure: "They are not sure." };
const from = (words: Record<string, string>, key: string, other: string) => (Object.hasOwn(words, key) ? words[key] : other);

/** One line of the past that a seller chose to show. Who says it comes with every line, because Terroir vouches for its own records only. */
export function historyWords({ kind, source, when, words, confidence }: MarketRead<"listing">["history"][number]) {
  if (confidence === null) return { said: false, title: from(RECORDED, kind, "Something else"), date: whenWords(when), who: "Recorded by Terroir", details: [] };
  return {
    said: true, title: from(SAID, kind, "Something else"), date: whenWords(when), who: "The seller says so",
    details: [...(words?.trim() ? [words] : []), `How they know: ${from(KNOWN, source, "they can’t say")}. ${from(SURE, confidence, "")}`.trim()],
  };
}
