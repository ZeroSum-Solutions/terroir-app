import type { LessonAuthor } from "@/domains/pilot/learn/port";

/** "Dec 26, 2026", by the reader's own clock. Only for what is drawn after a read, never on the server. */
export const dayOf = (at: string, locale?: string, timeZone?: string) =>
  new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone }).format(new Date(at));

export const nameOf = (author: LessonAuthor) => (author.kind === "terroir" ? "Terroir" : author.name);

/** A reader should know that a producer may be writing about its own work. */
export const AUTHOR_NOTE: Record<LessonAuthor["kind"], string | null> = {
  terroir: null,
  producer: "A producer wrote this lesson, not Terroir.",
};

/** Whose site a source is on, as a person reads it. */
export const siteOf = (url: string) => new URL(url).hostname.replace(/^www\./, "");
