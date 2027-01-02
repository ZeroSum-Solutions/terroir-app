import type { EventTime } from "@/domains/pilot/clubs/port";
import { FORMER_MEMBER, NAME_HIDDEN, type Audience } from "@/domains/pilot/people/port";
import type { StoryDate, StoryEntry, StoryKind, StorySource } from "@/domains/pilot/story/port";

/** A story in plain words. A statement is the wine's page or a vintage that was added: nothing published elsewhere is connected yet. */
export const KINDS: Record<StoryKind, string> = { wine_statement: "Wine record", wine_review: "Review", post: "Post", club_event: "Tasting", lesson: "Lesson" };

/** A tasting to come stands on top of the story, so its kind says that it is still ahead. */
export const tastingWords = ({ startsAt }: Pick<EventTime, "startsAt">, now: number) => (Date.parse(startsAt) > now ? "Coming tasting" : KINDS.club_event);

export const SEEN_BY: Record<Audience, string> = {
  everyone: "Yours, open to everyone", members: "Yours, for members", followers: "Yours, for your followers", only_me: "Only you can see this",
};

/** Always the calendar of the vintages and of a bare year, also where the reader's own counts the years another way. */
const parts = (locale: string | undefined, timeZone: string | undefined, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...options, timeZone, calendar: "gregory" });
const DAY = { day: "numeric", month: "long", year: "numeric" } as const;

/** Only as exact as the date is: a year stays a year. A moment is a day for the reader; the time of day tells nothing here. */
export function dateWords(date: StoryDate, locale?: string, timeZone?: string): string {
  if (date === null) return "Date unknown";
  if (date.length === 4) return date;
  if (date.length === 7) return parts(locale, "UTC", { month: "long", year: "numeric" }).format(new Date(`${date}-01T00:00:00Z`));
  if (date.length === 10) return parts(locale, "UTC", DAY).format(new Date(`${date}T00:00:00Z`));
  return parts(locale, timeZone, DAY).format(new Date(date));
}

/** The clock on the wall where the tasting is, and the place whose clock it is, because the reader may be far away. */
export function startWords({ startsLocal, timeZone }: Pick<EventTime, "startsLocal" | "timeZone">, locale?: string): string {
  const starts = parts(locale, "UTC", { ...DAY, hour: "numeric", minute: "2-digit" }).format(new Date(`${startsLocal}:00Z`));
  return `${starts}, ${timeZone.split("/").at(-1)!.replaceAll("_", " ")} time`;
}

/** The date that an entry stands under. */
export const entryDate = (entry: StoryEntry, locale?: string) => (entry.kind === "club_event" ? startWords(entry.time, locale) : dateWords(entry.date, locale));

/** With its word, because a bare year beside a date reads like another date. */
export function vintageWords(vintages: StoryEntry["vintages"]): string {
  const years = vintages.flatMap(({ vintage }) => (vintage === "non_vintage" ? [] : [vintage]));
  return [...(years.length ? [`vintage ${years.join(", ")}`] : []), ...(years.length < vintages.length ? ["non-vintage"] : [])].join(", ");
}

/** Half stars from 2 to 10. */
export const starWords = (halfStars: number) => `${halfStars / 2} out of 5 stars`;

export type SourceLine = { words: string; href: string | null; note: string | null };
/** The words of Wines. */
const CONFIDENCE = { high: "Checked", medium: "From its source, not checked", low: "Not checked yet" } as const;

/** Who says so, and the page about them if there is one. */
export function sourceLine(source: StorySource): SourceLine {
  switch (source.state) {
    case "member": return { words: source.displayName, href: `/pilot/people?id=${source.memberId}`, note: `@${source.handle}` };
    case "hidden": return { words: NAME_HIDDEN, href: null, note: null };
    case "former": return { words: FORMER_MEMBER, href: null, note: null };
    case "page": return { words: source.name, href: `/pilot/producers?id=${source.pageId}`, note: "Producer" };
    case "club": return { words: source.name, href: `/pilot/clubs/club?id=${source.clubId}`, note: "Club" };
    case "terroir": return { words: "Terroir", href: null, note: null };
    case "outside": return { words: source.source, href: source.link, note: CONFIDENCE[source.confidence] };
  }
}

/** The page of the thing itself. A review and a published statement have none: the Reviews panel of the wine's page shows them whole. */
export function itemPage({ kind, id }: Pick<StoryEntry, "kind" | "id">): { href: string; words: string } | null {
  if (kind === "post") return { href: `/pilot/feed/post?id=${id}`, words: "Open post" };
  if (kind === "club_event") return { href: `/pilot/clubs/event?id=${id}`, words: "Open tasting" };
  return kind === "lesson" ? { href: `/pilot/learn/lesson?id=${id}`, words: "Open lesson" } : null;
}
