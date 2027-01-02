import { isPageChat, isRoom, type InboxRead } from "@/domains/pilot/inbox/port";
import { FORMER_MEMBER, NAME_HIDDEN } from "@/domains/pilot/people/port";
import { wineWords, type NamedWine } from "@/domains/pilot/wines/port";
import { readingTime } from "@/domains/setup/reading-time";

/** The inbox in plain words. */
export type ChatRow = InboxRead<"chats">["rows"][number];
export type RequestRow = InboxRead<"requests">["rows"][number];
/** What somebody wrote to a producer's page, as its team finds it. */
export type TeamRow = InboxRead<"page_chats">["rows"][number];

export const chatHref = (chatId: string) => `/pilot/inbox/chat?id=${chatId}`;
/** Where a first message to this person is written. It leads on to the chat when there is one. */
export const writeHref = (memberId: string) => `/pilot/inbox/chat?with=${memberId}`;
export const clubHref = (clubId: string) => `/pilot/clubs/club?id=${clubId}`;
/** What people wrote to a producer's page, for its team. */
export const pageListHref = (pageId: string) => `/pilot/inbox?page=${pageId}`;
/** Where somebody writes to a producer, and that producer's page. */
export const writeToPageHref = (pageId: string) => `/pilot/inbox/chat?page=${pageId}`;
export const pageHref = (pageId: string) => `/pilot/producers?id=${pageId}`;
/** A person, the club whose room it is, or a producer's page. */
export function nameOf(other: ChatRow["other"]): string {
  switch (other.state) {
    case "club": case "page": return other.name;
    case "hidden_page": return "A page that a moderator hid";
    case "member": return other.displayName;
    case "hidden": return NAME_HIDDEN;
    case "former": return FORMER_MEMBER;
  }
}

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

export const wineHref = ({ wineId, editionId }: NamedWine) => `/pilot/wines?${new URLSearchParams({ id: wineId, ...(editionId ? { edition: editionId } : {}) })}`;

/** What a message holds beside its words, or what is left of it. */
export const besideWords = (wine: string | null, photos: number): string | null =>
  [wine, photos > 0 ? `${photos} ${photos === 1 ? "photo" : "photos"}` : null].filter((part) => part !== null).join(" and ") || null;

/** For a message whose wine or photos have gone since, and that had nothing else. */
export const GONE_WORDS = "This can’t be shown any more";

/** The newest message in one line of a list. Who wrote it stands before it, in the direction of the page. */
export function lastLine({ last, state }: Pick<ChatRow | TeamRow, "last" | "state">): string {
  if (last === null) return state === "closed" ? "Nothing to show" : "No messages yet";
  if (last.state === "removed") return "This message was removed";
  return last.text ?? besideWords(last.wine && wineWords(last.wine), last.photos.length) ?? GONE_WORDS;
}

/** How a chat stands, where the person has to know. A closed one can open again when the other person was only away. */
export const STATE_WORDS: Record<ChatRow["state"], string | null> = {
  open: null, request: null, waiting: "Waiting for an answer", closed: "You can’t write here now",
};
/** The same to the team of a producer's page. */
export const TEAM_STATE_WORDS: Record<TeamRow["state"], string | null> = { open: null, waiting: "Not answered yet", closed: "Nobody can answer here now" };

/** Of a chat with a producer's page, where more than one message can wait, and some of them may be taken back. */
export const NOT_ANSWERED = "Not answered yet";

/** What a chat is when it isn't one between two people. For the team of a page that is no news. */
export const kindOf = (row: ChatRow | TeamRow) => (isRoom(row) ? "Club" : isPageChat(row) ? "Producer" : null);
/** How the chat of a row stands, for the reader or for the team they are on. Nobody has anything to answer once the first message between two people was taken back. */
export const standOf = (row: ChatRow | TeamRow, ofTeam: boolean): string | null =>
  ofTeam && row.state !== "request" ? TEAM_STATE_WORDS[row.state] : row.state !== "waiting" ? STATE_WORDS[row.state] : isPageChat(row) ? NOT_ANSWERED : row.last?.state === "removed" ? null : STATE_WORDS.waiting;

/** 100 stands for 100 or more. */
export const countWords = (count: number) => (count >= 100 ? "99+" : String(count));
