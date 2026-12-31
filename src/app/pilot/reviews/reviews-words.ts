import { AVERAGE_FROM, PRICE_YEARS, type Rating, type ReviewRow } from "@/domains/pilot/reviews/port";
import { readingTime } from "@/domains/setup/reading-time";
import { priceWords } from "../market/market-words";

type Vintage = ReviewRow["vintage"];
export const countOf = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
/** "4.5 of 5 stars", from half stars. */
export const starsWords = (halfStars: number) => `${halfStars / 2} of 5 stars`;
export const vintageLabel = (vintage: Vintage) => (vintage === null ? "Vintage not given" : vintage === "non_vintage" ? "Non-vintage" : String(vintage));
export const agoWords = (at: string) => readingTime(at);

/** Below the rating. The number counts only reviews that everyone or every member can read. */
export function ratingWords({ count, average }: Rating): string {
  if (count === 0) return "No ratings yet.";
  const from = countOf(count, "rating", "ratings");
  return average === null ? `${from} so far. The average shows once ${AVERAGE_FROM} people have rated it.` : `From ${from}`;
}

type Range = { currency: Parameters<typeof priceWords>[0]["currency"]; low: string; high: string };
/** "EUR 39.50 to EUR 42.00", or one price when they are the same. */
export function rangeWords({ currency, low, high }: Range): string {
  const from = priceWords({ amountMinor: low, currency });
  return low === high ? from : `${from} to ${priceWords({ amountMinor: high, currency })}`;
}
export const PRICES_ARE = `What members paid or saw for one 750 ml bottle in the last ${PRICE_YEARS === 2 ? "two" : PRICE_YEARS} years. Readers are not told who added a price.`;

/** "December 20, 2026", in the reader's own language. A calendar date has no time zone. */
export const dateWords = (day: string, locale?: string) => new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
/** Today where the reader is, as a date field takes it. */
export function today(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
export const UNSTORABLE = "Some characters here can't be saved. Type the words again.";
/** Pasted words often hold tabs, which can't be stored. */
export const tidy = (text: string) => text.replace(/\t/g, " ").trim();
/** What a form is about, once the page shows something else. */
export const ELSEWHERE = "This is about what the page showed when you began. The page shows another vintage now.";
