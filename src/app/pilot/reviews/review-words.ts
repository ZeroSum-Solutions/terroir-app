import type { Audience } from "@/domains/pilot/people/port";
import { AVERAGE_FROM, HALF_STARS, type Total } from "@/domains/pilot/reviews/port";
import { vintageWords, type NamedWine } from "@/domains/pilot/wines/port";

/** The Reviews lane in plain words. */

/** The stars a person can choose, as whole half stars: 2 is one star. */
export const STAR_CHOICES = Array.from({ length: HALF_STARS.max - HALF_STARS.min + 1 }, (_, i) => HALF_STARS.min + i);

export const AUDIENCE_WORDS: Record<Audience, { name: string; about: string }> = {
  everyone: { name: "Everyone", about: "Also people who aren’t signed in" },
  members: { name: "Members", about: "Everybody who has joined Terroir" },
  followers: { name: "My followers", about: "It won’t count in the average" },
  only_me: { name: "Only me", about: "It won’t count in the average" },
};

/** Words for the vintage a review is about: "2019", or that none was given. */
export const aboutWords = ({ vintage }: Pick<NamedWine, "vintage">) => (vintage === null ? "without a vintage" : `of ${vintageWords(vintage)}`);

/** What stands beside the average, or in its place. The count is people, not reviews. */
export function totalWords({ count, averageTenths }: Total): string {
  if (count === 0) return `No average yet. It shows once ${AVERAGE_FROM} people have rated it.`;
  const people = `${count} ${count === 1 ? "person" : "people"}`;
  return averageTenths === null ? `Rated by ${people}. An average shows from ${AVERAGE_FROM}.` : `of 5 stars, from ${people}`;
}
/** "3.8", always with one decimal, so that 4.0 is not taken for one person's 4. */
export const averageWords = (averageTenths: number) => (averageTenths / 10).toFixed(1);

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** When a source said it, as far as that is known: "12 May 1961", "May 1961" or "1961". */
export function saidOnWords(saidOn: string | null): string {
  if (saidOn === null) return "Date not known";
  const [year, month, day] = saidOn.split("-");
  return [day && String(Number(day)), month && MONTHS[Number(month) - 1], year].filter(Boolean).join(" ");
}
