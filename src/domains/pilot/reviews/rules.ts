import { AUDIENCES, type Audience } from "@/domains/pilot/people/port";
import { wineWords, type NamedWine } from "@/domains/pilot/wines/port";

import type { Total } from "./port";

/** The review rules as plain functions. The database applies the same ones. */

/** An average shows once this many people are in it. Until then only the count shows. */
export const AVERAGE_FROM = 5;

/** What a person said in one version of a review. */
export type Said = { halfStars: number; note: string | null; audience: Audience };

export type CountFacts = {
  audience: Audience;
  /** Of the member's reviews of this wine and vintage that aren't deleted, it is the one saved last. False for one that a merge set aside. */
  current: boolean;
  /** Deleted, or hidden by a moderator. */
  gone: boolean;
  byProducer: boolean;
  /** The writer is still joined, as in People's `standing`: an open profile on an account that is on. And consent is not withdrawn. */
  writerStands: boolean;
};

/**
 * Whether a review may count: then it is in the total of its vintage, and for the wine as a whole `totalOf` takes one per person.
 * Only one that every member could open may, so that no number tells what a private one says.
 * A block or a mute changes no number: the totals are the same for every reader. A suspended writer's reviews still count, and so
 * do those of one who has not agreed to the newest rules yet.
 */
export function isCounted({ audience, current, gone, byProducer, writerStands }: CountFacts): boolean {
  return current && !gone && !byProducer && writerStands && (audience === "everyone" || audience === "members");
}

/**
 * The count and the average of the reviews that `isCounted` lets in. For the wine as a whole a person can have one per vintage.
 * Only the one whose stars or note changed last speaks for them, or one person could set the average with thirty vintages.
 */
export function totalOf(counted: readonly { memberId: string; halfStars: number; /** When the stars or the note last changed. */ saidAt: string }[]): Total {
  const voices = new Map<string, { halfStars: number; saidAt: string }>();
  for (const review of counted) {
    const known = voices.get(review.memberId);
    if (!known || known.saidAt < review.saidAt) voices.set(review.memberId, review);
  }
  const count = voices.size;
  const sum = [...voices.values()].reduce((total, { halfStars }) => total + halfStars, 0);
  // Tenths of a star are sum / 2 / count * 10. Whole numbers all the way, so a half is always rounded up.
  return { count, averageTenths: count < AVERAGE_FROM ? null : Math.floor((10 * sum + count) / (2 * count)) };
}

/** The same stars and note for fewer people. That takes something back, so it is never refused. */
export function isOnlyNarrower(before: Said, after: Said): boolean {
  return before.halfStars === after.halfStars && before.note === after.note && AUDIENCES.indexOf(after.audience) > AUDIENCES.indexOf(before.audience);
}

/** "4.5 of 5 stars". */
export function starsInWords(halfStars: number): string {
  return `${halfStars / 2} of 5 stars`;
}

/** What a report copies: the wine, the stars and the note, one below the other. A moderator sees nothing else about it. */
export function reviewWords(wine: NamedWine, { halfStars, note }: Pick<Said, "halfStars" | "note">): string {
  return [wineWords(wine), starsInWords(halfStars), ...(note === null ? [] : [note])].join("\n");
}
