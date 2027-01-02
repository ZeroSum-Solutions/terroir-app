import type { StoryKind } from "./port";

/** The story rules as plain functions. The database applies the same ones. They compare moments and dates as text, which works because every one is written the same way, in UTC. */

type Placed = { kind: StoryKind; id: string; date: string | null; arrivedAt: string };
const place = ({ date, arrivedAt, kind, id }: Placed) => [date ?? "", arrivedAt, kind, id];

/**
 * Newest first, and one order for everybody: by date, then by arrival, kind and id, each from high to low. In SQL that is one row
 * comparison with collation "C". A date that is only a year or a month stands where that year or month begins, so it
 * comes after everything dated more exactly within it. An unknown date comes last. A tasting still to come is at the top.
 */
export function storyOrder(one: Placed, other: Placed): number {
  const [a, b] = [place(one), place(other)];
  const at = a.findIndex((part, index) => part !== b[index]);
  return at < 0 ? 0 : a[at] < b[at] ? 1 : -1;
}

export type StoryFacts = {
  /** What `can_see` answers for this reader and this item. Always true for a statement that still stands: everyone may read it. */
  sees: boolean;
  /** The reader muted the person who wrote it. False for what readers see under a page's or a club's name: asking would tell who wrote it. */
  muted: boolean;
  /**
   * Whether the item shows everyone who sees it that it is about this wine. False for a tasting while every pour of this wine in it is
   * covered, for the organiser too: the story is asked for one wine, so an entry or a count would give it away.
   */
  namesWine: boolean;
};
export function inStory({ sees, muted, namesWine }: StoryFacts): boolean {
  return sees && !muted && namesWine;
}

/** What arrived after the mark, and isn't the reader's own. Without a watch nothing is new. */
export function isNewEntry({ arrivedAt, own }: { arrivedAt: string; own: string | null }, seenUntil: string | null): boolean {
  return seenUntil !== null && own === null && arrivedAt > seenUntil;
}

export type WatchMarks = { since: string; seenUntil: string };
const earlier = (one: string, other: string) => (one < other ? one : other);
/** One watch for a person who watched two pages that are one now. Showing something as new twice is better than never. */
export function joinWatches(one: WatchMarks, other: WatchMarks): WatchMarks {
  return { since: earlier(one.since, other.since), seenUntil: earlier(one.seenUntil, other.seenUntil) };
}

/** The most characters of a text that a story shows, counted as Postgres does. A post's own page has the rest; for a review or a statement the Reviews panel on the wine's page has it. */
export const STORY_TEXT_MAX = 400;
export function startOf(whole: string): { text: string; cut: boolean } {
  const characters = [...whole];
  return { text: characters.slice(0, STORY_TEXT_MAX).join(""), cut: characters.length > STORY_TEXT_MAX };
}
