import type { EventsRead, GUEST_LISTS } from "@/domains/pilot/clubs/port";
import type { Person } from "@/domains/pilot/people/port";
import { foldSearchText } from "@/lib/pilot/fold-search-text";

import type { ClubListCategory, ClubListFilterConfig } from "../club-list-filters";

export type GuestList = (typeof GUEST_LISTS)[number];
export type EventGuest = EventsRead<"guests">["rows"][number];
export type EventPourNote = EventsRead<"notes">["rows"][number];

const EVENT_LIST_MIN_ROWS = 3;

/** Builds folded-search text matching what `PersonName` displays for a person. */
export function personSearchText(person: Person): string {
  if (person.state === "member") return `${person.displayName} @${person.handle}`;
  return person.state === "hidden" ? "Name hidden" : "Former member";
}

/** Builds folded-search text matching what a tasting pour note row displays. */
export function pourNoteSearchText(note: EventPourNote): string {
  const author = note.mine ? "Your note" : personSearchText(note.person);
  const stars = note.halfStars === null ? "" : `${note.halfStars / 2} ${note.halfStars === 2 ? "star" : "stars"}`;
  return [author, stars, note.words ?? ""].filter(Boolean).join(" ");
}

export const POUR_NOTE_CATEGORIES: readonly ClubListCategory<EventPourNote>[] = [
  { id: "rated", label: "With stars", match: (note) => note.halfStars !== null },
  { id: "unrated", label: "No stars", match: (note) => note.halfStars === null },
];

/** Checks whether a single pour note matches the active search query and star category. */
export function matchesPourNoteFilter(note: EventPourNote, query: string, category: string): boolean {
  if (category === "rated" && note.halfStars === null) return false;
  if (category === "unrated" && note.halfStars !== null) return false;
  const terms = foldSearchText(query.trim()).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const haystack = foldSearchText(pourNoteSearchText(note));
  return terms.every((term) => haystack.includes(term));
}

export function guestFilterConfig(
  list: GuestList,
  isPast: boolean,
  query: string,
  onQuery: (value: string) => void,
): ClubListFilterConfig<EventGuest> {
  const labels = list === "going"
    ? {
        searchLabel: isPast ? "Find someone who had a seat" : "Find someone coming",
        clearSearchLabel: isPast ? "Clear past guests search" : "Clear coming guests search",
      }
    : list === "waiting"
      ? {
          searchLabel: isPast ? "Find someone who waited" : "Find someone waiting",
          clearSearchLabel: isPast ? "Clear past waitlist search" : "Clear waitlist search",
        }
      : {
          searchLabel: "Find someone kept out",
          clearSearchLabel: "Clear kept-out search",
        };
  return {
    ...labels,
    placeholder: "Name or @handle",
    textOf: (row) => personSearchText(row.person),
    singular: "person",
    plural: "people",
    minRows: EVENT_LIST_MIN_ROWS,
    query,
    onQuery,
  };
}

export function pourNotesFilterConfig(
  wineNumber: number,
  query: string,
  onQuery: (value: string) => void,
  category: string,
  onCategory: (value: string) => void,
  onFilterFocusChange: (focused: boolean) => void,
): ClubListFilterConfig<EventPourNote> {
  return {
    searchLabel: `Find in notes about wine ${wineNumber}`,
    placeholder: "Taster, words, or stars",
    clearSearchLabel: `Clear wine ${wineNumber} notes search`,
    textOf: pourNoteSearchText,
    categoryLabel: "Stars",
    allCategoryLabel: "All notes",
    categories: POUR_NOTE_CATEGORIES,
    singular: "note",
    plural: "notes",
    minRows: EVENT_LIST_MIN_ROWS,
    query,
    onQuery,
    category,
    onCategory,
    onFilterFocusChange,
    preserveHiddenRows: true,
  };
}
