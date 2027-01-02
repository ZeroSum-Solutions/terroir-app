import { z } from "zod";

import { CLUB_REPORT_DAYS, isIn, type ClubFacts, type Standing } from "@/domains/pilot/clubs/port";
import { memberIdSchema, personSchema } from "@/domains/pilot/people/port";

import { chatIdSchema, count, INBOX_PAGE, messageSchema, moment } from "./shapes";

/**
 * Inbox port, second part: the room of a club. It is also the request to lane S, for the migration `clubs`, or for a later one
 * that gives a room to every club there is. What `./port` says of chats holds for a room too, unless this file says otherwise.
 * Until the tables are there, no chat is a room. From then on `send_message`, `mark_chat_seen`, `read_my_chats`,
 * `read_inbox_counts`, `read_chat` and `read_received_messages` know rooms as well. New is read_room(p_club_id uuid), to
 * `authenticated`, for the view `room`.
 *
 * ONE FOR EACH CLUB. A row of `conversations` with the kind `room` and its club, made in the transaction that starts the club.
 *   There are no other groups: whoever wants one starts a private club. The name is the club's as it is now.
 * WHO. Whoever is in the club by `club_place`, while `can_see` says yes to the club (`roomState`). Both are asked on every read and
 *   for every message, and no list of who is in a room is kept here. So nobody who was put out reads it on their next request,
 *   and while a moderator hides the club its room is gone for everybody. It is INBOX_NOT_FOUND then, as for an id that isn't there.
 * FROM WHEN. A person finds what was written since they came in, by the `since` of `club_place`. Whoever wrote before that
 *   didn't know them. So somebody who leaves and comes back starts again, and doesn't find what they wrote before themselves.
 *   It is still in `records`, and they can still delete it.
 * WRITING. `send` gets a third target, `roomTargetSchema`. A room outlives a profile, so the message names the profile it is
 *   `from`, as a first message does: one that a page still holds can't go out a second time under the next profile
 *   (INBOX_PROFILE_CHANGED). The target `chat` is INBOX_NOT_FOUND for a room. Photos go at once. It asks `assert_can_act` with the
 *   action `message` and the kind `message`, in the order of `send` in `./port`. In a closed club the room is `closed`: those
 *   who are in it read it, and nobody writes (INBOX_CLOSED).
 * NAMES. Every message says who wrote it (`by`), also once that person has left the club. After their profile has closed it says
 *   `former`, and the messages stay.
 * WHAT IS LEFT OUT (`showsInRoom`). Messages between two people of whom either has blocked the other, messages of somebody the
 *   reader muted, and of somebody who withdrew consent. Nothing says that one was left out, so `at`, `last`, `unread` and the
 *   place of a room in the list go only by what this reader finds. With a profile that has closed, a block or a mute counts if it
 *   stood at that moment, and for good: one made later would tell whose profile it was, and so would undoing one. An unblock
 *   deletes its row, so the closing writes down who stood in a block with that person, since when, and who had muted them. A
 *   block with an organiser ends a place in the club, which is for the Clubs port.
 * READ MARKS. Everybody has their own. Nobody learns who has read what: `seenByOther` is always null. A mark from before the
 *   reader came back does no harm, because nothing that old is counted.
 * ACCEPT AND LEAVE are INBOX_NOT_FOUND for a room. Leaving the room is leaving the club.
 * LISTS. A room is in `chats` once there is a message in it that the reader finds, so that somebody who joins many clubs has no
 *   row of empty ones. Until then it is reached from the club's page. `counts.chats` counts it while it has something unread.
 * DELETING is as in any chat, for one's own messages, also after leaving. An organiser can't take away what somebody else
 *   wrote: they can put that person out, and report it. What is deleted or hidden stays as `removed`, with its writer's name.
 * REPORTS. `can_see` for a message in a room is WHO, FROM WHEN and WHAT IS LEFT OUT, without the mute, and not for one that is
 *   deleted or hidden. `could_open`, for a report, is `wasThere`: whoever was in the club when it was written, while that stay
 *   lasts and for CLUB_REPORT_DAYS days after it ended, whoever ended it. It looks past a block, a withdrawn consent and a
 *   moderator who hides the club. So the row that Clubs keeps of an ended place also says since when the person was in, and it
 *   stays its days when they come back: their own way in only marks it, Clubs passes over a marked one, and `could_open` and
 *   `received` for messages read it all the same. `is_party` is whoever wrote the message, and everybody whom `is_party` of the
 *   club names, so that nobody judges a report from their own club.
 * `received` lists a message of a room as `isKeptForReport` says: one that was taken from the reader before they could report it.
 *   Otherwise a person could write abuse and put its reader out. Whoever leaves by themselves could report it until then. What was
 *   written after a block is never in it while that block stands: the reader never found that, and the list would tell them when
 *   that person writes. With a profile that has closed it goes by what stood at that moment, as WHAT IS LEFT OUT does. A mute
 *   counts then too, because it can't be undone any more.
 * ORDER. `send` takes the account's lock and the profile, then the club (`lock_item`), then the chat's row, and only then asks
 *   `club_place`. So no message lands after its writer was put out or the club was closed. A profile that closes changes nothing
 *   in a room's row, so it locks none, unlike in `./port`: its clubs come after its chats, and a room before its club would
 *   cross with `send`. That also holds for a read mark or a key that leads to that row.
 */

/** What a club's room is to one person, or null when it answers as one that does not exist. `place` is the answer of `club_place`. */
export function roomState(club: ClubFacts, place: Standing["place"]): "open" | "closed" | null {
  if (!isIn(place) || club.hidden) return null;
  return club.closed ? "closed" : "open";
}

export type RoomMessageFacts = {
  /** The reader wrote it, under the member id they have now. */ mine: boolean;
  /** It was written before the reader's place in the club began. */ before: boolean;
  /** Either has blocked the other, or the reader muted the writer. With a closed profile: what stood when it closed. */
  blocked: boolean; muted: boolean;
  /** The writer withdrew consent. */ withdrawn: boolean;
};
/** Whether a reader for whom the room is there finds a message in it, be it `shown` or `removed`. */
export function showsInRoom({ mine, before, blocked, muted, withdrawn }: RoomMessageFacts): boolean {
  return !before && (mine || !(blocked || muted || withdrawn));
}

/** One stretch of time that somebody was in the club. `daysAgo` is how long ago it ended, and null while it lasts. */
export type Stay = { from: string; to: string | null; daysAgo: number | null };
/** Whether somebody was in the club when a message was written, and can still report it. Times are as the database writes them. */
export function wasThere(at: string, stays: readonly Stay[]): boolean {
  return stays.some(({ from, to, daysAgo }) => from <= at && (to === null || at <= to) && (daysAgo === null || daysAgo < CLUB_REPORT_DAYS));
}

export type KeptFacts = {
  mine: boolean;
  /**
   * How the stay stands that it was written in, as far as `wasThere` goes back. `ended`: by somebody else, or by any block that
   * ends a place in the Clubs port, whoever made it and also if it was the reader. `left`: by themselves, or with their profile.
   */
  stay: "lasts" | "left" | "ended";
  /**
   * What keeps it from a reader who is still in that stay. Either has blocked the other. With a closed profile: one of them had when
   * it closed, also if that was undone since, or the reader had muted the writer. A block made later doesn't count.
   */
  blocked: boolean;
  /** The writer withdrew consent, or a moderator hides the club. */ withdrawn: boolean; clubHidden: boolean;
  /** It was written after a block between the two that stands. With a closed profile: that stood when it closed, for good. */ afterBlock: boolean;
};
/** Whether `received` lists a message of a room that is neither deleted nor hidden. A later stay changes nothing for an earlier one. */
export function isKeptForReport({ mine, stay, blocked, withdrawn, clubHidden, afterBlock }: KeptFacts): boolean {
  return !mine && !afterBlock && (stay === "ended" || (stay === "lasts" && (blocked || withdrawn || clubHidden)));
}

/** Where a message to a room goes. `from` is the writer's own member id, as `me` in the chat's answer. */
export const roomTargetSchema = z.strictObject({ kind: z.literal("room"), chatId: chatIdSchema, from: memberIdSchema });

/* ---------------------------------------------------------------- Reads */

/** The club, where a chat with a person has that person. Its name is checked for its length only, as in the Clubs port. */
export const roomNameSchema = z.strictObject({ state: z.literal("club"), clubId: chatIdSchema, name: z.string().min(1) });

const [shown, removed] = messageSchema.options;
/** A message in a room. It says who wrote it, the reader too. */
export const roomMessageSchema = z.discriminatedUnion("state", [shown.extend({ by: personSchema }), removed.extend({ by: personSchema })]);
export type RoomMessage = z.infer<typeof roomMessageSchema>;

export const roomSchema = z.strictObject({
  chatId: chatIdSchema, other: roomNameSchema, state: z.enum(["open", "closed"]),
  /** When the newest message that this reader finds was written. Without one: when they came in. */
  at: moment,
  /** What others wrote after the reader's mark and the reader finds, without removed ones. Also from a profile that has closed since, unlike in a chat of two. */
  unread: count,
});
export type Room = z.infer<typeof roomSchema>;
/** Where an answer has a room or a chat of two people. */
export const isRoom = <C extends { other: { state: string } }>(chat: C | Room): chat is Room => chat.other.state === "club";

/** The query of the new view. The club's page and its link `/pilot/inbox/chat?club=` know the club and not the chat. */
export const roomQuerySchema = z.strictObject({ view: z.literal("room"), clubId: chatIdSchema });

/** What the answers in `./port` hold for a room, beside or in place of what they hold for two people. Where a list has both kinds, `other.state` tells them apart. */
export const ROOM_ANSWERS = {
  /** A row of `chats`, between those with one person. */
  chats: z.strictObject({ ...roomSchema.shape, /** The newest message this reader finds. */ last: roomMessageSchema }),
  /** In `chat`, beside `me` and `next`. */
  chat: z.strictObject({ chat: roomSchema, messages: z.array(roomMessageSchema).max(INBOX_PAGE), seenByOther: z.null() }),
  /** The answer to `room`, beside `me`. INBOX_NOT_FOUND where `roomState` is null. */
  room: z.strictObject({ me: memberIdSchema, room: roomSchema }),
} as const;
