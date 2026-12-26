import type { InboxRead, NamedWine } from "@/domains/pilot/inbox/port";
import { FORMER_MEMBER, NAME_HIDDEN, type Person } from "@/domains/pilot/people/port";
import { readingTime } from "@/domains/setup/reading-time";

/** The inbox in plain words. */
export type ChatRow = InboxRead<"chats">["rows"][number];

export const chatHref = (chatId: string) => `/pilot/inbox/chat?id=${chatId}`;
/** Where a first message to this person is written. It leads on to the chat when there is one. */
export const writeHref = (memberId: string) => `/pilot/inbox/chat?with=${memberId}`;
export const nameOf = (person: Person) => (person.state === "member" ? person.displayName : person.state === "hidden" ? NAME_HIDDEN : FORMER_MEMBER);

/** A time inside a sentence: "today, 6:42 PM" or "Mar 4, 6:42 PM". */
export const when = (at: string) => readingTime(at).replace(/^(Today|Yesterday),/, (word) => word.toLowerCase());

type DayAndTime = { day: string; time: string };
/** What was worked out today. It is slow, and a chat is drawn again for each letter that is typed and after each read. */
const known = { today: "", words: new Map<string, DayAndTime>() };

/** The day and the time of a message, for a heading and the line under it. A time has no comma in it, and a day may. */
export function dayAndTime(at: string): DayAndTime {
  const today = new Date().toDateString();
  if (known.today !== today) Object.assign(known, { today, words: new Map() });
  // Another time zone shows another time.
  const key = `${at} ${new Date(at).getTimezoneOffset()}`;
  const before = known.words.get(key);
  if (before) return before;
  const said = readingTime(at);
  const comma = said.lastIndexOf(", ");
  const words = { day: said.slice(0, comma), time: said.slice(comma + 2) };
  known.words.set(key, words);
  return words;
}

/** STAND-IN for the line that lane Wines makes of a wine, until its port is on main. */
export function wineLine({ producer, name, vintage }: NamedWine): string {
  return [producer, name, vintage === "non_vintage" ? "non-vintage" : vintage].filter((part) => part !== null).join(" ");
}
export const wineHref = ({ wineId, editionId }: NamedWine) => `/pilot/wines?${new URLSearchParams({ id: wineId, ...(editionId ? { edition: editionId } : {}) })}`;

/** What a message holds beside its words, or what is left of it. */
function besideWords({ wine, photos }: Pick<Extract<NonNullable<ChatRow["last"]>, { state: "shown" }>, "wine" | "photos">): string | null {
  return joined(wine ? wineLine(wine) : null, photos.length);
}
/** The same for a message on its way, which knows its wine by id only. */
export const besidesWords = (hasWine: boolean, photos: number) => joined(hasWine ? "A wine" : null, photos);
const joined = (wine: string | null, photos: number): string | null =>
  [wine, photos > 0 ? `${photos} ${photos === 1 ? "photo" : "photos"}` : null].filter((part) => part !== null).join(" and ") || null;

/** For a message whose wine or photos have gone since, and that had nothing else. */
export const GONE_WORDS = "This can’t be shown any more";

/** The newest message in one line of a list. Who wrote it stands before it, in the direction of the page. */
export function lastLine({ last, state }: Pick<ChatRow, "last" | "state">): string {
  if (last === null) return state === "closed" ? "Nothing to show" : "No messages yet";
  if (last.state === "removed") return "This message was removed";
  return last.text ?? besideWords(last) ?? GONE_WORDS;
}

/** How a chat stands, where the person has to know. A closed one can open again when the other person was only away. */
export const STATE_WORDS: Record<ChatRow["state"], string | null> = {
  open: null, request: null, waiting: "Waiting for an answer", closed: "You can’t write here now",
};

/** 100 stands for 100 or more. */
export const countWords = (count: number) => (count >= 100 ? "99+" : String(count));
