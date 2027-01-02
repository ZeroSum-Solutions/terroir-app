import { z } from "zod";

import { attachedPhotosSchema, MEDIA_REFUSALS } from "@/domains/pilot/media/port";
import { memberIdSchema, PEOPLE_REFUSALS, personSchema } from "@/domains/pilot/people/port";
import { hasLoneSurrogate } from "@/domains/pilot/receiving/text-rules";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { pickedWineSchema } from "@/domains/pilot/wines/port";
import { SETUP_REFUSALS } from "@/domains/setup/onboarding-contract";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import { asPageTargetSchema, PAGE_ANSWERS, PAGE_REFUSALS, pageChatsQuerySchema, pageTargetSchema, withPageQuerySchema } from "./pages";
import { ROOM_ANSWERS, roomQuerySchema, roomTargetSchema } from "./rooms";
import { NOTICE_KINDS } from "./rules";
import { chatIdSchema, chatSchema, count, cursor, INBOX_PAGE, messageSchema, moment, uuid } from "./shapes";

/**
 * Inbox port, lane L10: chats between two people, the rooms of clubs, and notices. It is also the request to lane S. `./rules`
 * holds the decisions as plain functions, and the table of notices. `./rooms` is the part about rooms, and `./pages` the one about chats with a producer's page.
 *   First: the notices, in the migration that comes before the first lane that gives one.
 *   Then: `conversations`, for the chats between two people. Its table has a `kind`, with one value for now. Later migrations
 *   add club rooms, as `./rooms` says, and chats with a producer's page, as `./pages` says, each with its own columns, and replace
 *   the functions here that have to know.
 * What the database must hold and do beyond the types here:
 *
 * CHATS
 * Who. A chat is between two member ids, and nobody else ever reads it. A moderator sees one message, and only once it is
 *   reported.
 * First messages. A message to somebody who follows the writer opens a chat at once. To anybody else it is a request: one
 *   message, without photos and without read marks, until that person says yes, by `accept` or by writing back. Following the
 *   writer meanwhile is no yes. `leave` is a no, and the writer is not told: for them the request just waits. They can write a
 *   second one only after they took back the first, by deleting it or by leaving. After a no it is stored and answered in the
 *   same way, and shown to nobody else. A no is to the person: given on an older request, it goes for the newest one as well,
 *   unless they had said yes to that one. Only who said no ends it, by writing to them or through `open_chat`.
 *   A request whose message was deleted or is hidden is INBOX_NOT_FOUND to the one who was asked, also for `accept` and for a
 *   message into it, until there is a message to see again. Writing to that person by member id still opens the chat.
 * One chat. The pair's newest chat is the one that counts (`nextMessage`). When somebody who had said yes leaves, by writing
 *   first too, that chat is over: nobody can write in it, and the next message starts a new one. If both had said yes, the
 *   other can still read it. After somebody left, a message to them is a request again, also when they follow the writer. So a
 *   pair never has two chats that go on.
 * A side of a chat has `joined`, `left_at`, which is null while they are in it and again once they come back, and how far they
 *   have seen it.
 * A first message, whether it starts a chat or takes the place of one, goes only to somebody whose page the writer could open
 *   now, `full` or `name_only` in `people/port.ts`. Otherwise it is INBOX_NOT_FOUND. In a chat that stands, the page is not
 *   asked. Until the other person has said yes, the writer gets their name only while they could open that page, and
 *   otherwise `hidden`: a request must not show how a private profile goes on.
 * Blocks. While both profiles are open and either has blocked the other, the chat is missing for both in every view but
 *   `received` and `records`, and `leave` and `delete` still work. Nothing is deleted, so it is back after an unblock. Somebody
 *   may notice that, and Safety's words say so. A mute closes nothing: requests from that person are left out of the list and
 *   the counts, and what they write counts nowhere as unread.
 * Closing. A profile that closes has left all its chats, and joining again under a new id brings none of them back. A no ends
 *   with the profile too: only blocks and mutes go with the person. When either had blocked the other at that moment, the other
 *   person has left that chat too. From then on neither a block nor a mute is asked in it, because a new one would tell whose
 *   the closed profile was. So `can_see` asks `blocked_between` only while both profiles are open, and what a closed profile
 *   wrote never counts as unread. Closing deletes the stored answers as well, so a first message names the profile it is
 *   `from`: one that a page still holds can't go out a second time under the next profile (INBOX_PROFILE_CHANGED).
 * Withdrawn consent. The other person sees none of that person's messages, no name and no read mark, and can't write. It is the
 *   consent of that member id. Photos go by Media's own rule, which is the person's newest consent.
 * Suspended people read, leave, say no and delete, as Safety's `assert_can_act` is asked for `send` and `accept` alone.
 *   `send` asks it with the action `message`, or `message_request` for a request, and the kind `message`. `accept` asks it
 *   with `accept_chat` and no kind.
 * Order. A command on a chat takes the account lock, then `lock_pair`, then the chat's row, and only then reads the state and
 *   the time. `delete` takes the account lock, then `lock_item`, then the photos. A closing takes no `lock_pair`, which would
 *   hold the other's profile while its own is changed: it locks the rows of its chats in the order of their ids, and then
 *   changes either side. In one chat every message is later than the one before, by a microsecond if need be. So a page that
 *   has seen a message has been given every earlier one it may see.
 * Order of `send`. INBOX_PROFILE_CHANGED; the writer's own standing (`assert_standing`, first in `accept` as well) and
 *   SAFETY_NOT_OPEN while messages are off, so that nobody who may not write learns who is there; INBOX_SELF; then
 *   INBOX_NOT_FOUND for a chat that isn't there or a member id that is unknown, blocked or unreachable (`./rules`);
 *   INBOX_CLOSED; INBOX_REQUEST_WAITS; the page of a first message, INBOX_NOT_FOUND too, so that a spent allowance doesn't tell a
 *   private page from a block. Then `assert_can_act`, once, with the action that `nextMessage` gives, because it counts the use.
 *   Only then the photos and the wine.
 * Deleting removes the words, the wine and the photos (`detach_media`) for both, and leaves the row with its time. No key
 *   and no stored answer holds what a message said: S's `request_digest` is enough. A deleted message can't be reported.
 * Safety. This migration adds the kind `message` to the switches (off), `can_see`, `could_open`, `item_facts`, `is_party` and
 *   the photos of `item_photos_for_report`, and the rows of INBOX_HOURLY_ALLOWANCES. `can_contact` does not change. `can_see`
 *   says yes to each of the two people who has not left, while the message is not deleted or hidden, no block closes the chat,
 *   and its writer's consent is not withdrawn (this last one not for the writer). A photo's address goes by it. `could_open`,
 *   for a report, looks past leaving, blocks and consent. It goes by person: whoever closed a profile and joined again may
 *   still report what the earlier one was sent. `item_facts`: the author is the writer, not shared; the words are the
 *   text, then on its own line the wine as `name_wine` answers it, and an empty text, never null, when there is neither.
 * open_chat(p_from uuid, p_to uuid) returns uuid, internal, member ids. For a lane where BOTH have asked for contact: in Market
 *   when the seller answers an enquiry, never when it is sent. Both have said yes from then on, in the pair's newest chat,
 *   whose time stays as it was, or in a new one when that is over. It writes no message, and asks for no page, switch or
 *   allowance. INBOX_NOT_FOUND when either member id is not joined: `can_contact` goes by person and doesn't see that. The
 *   caller holds `lock_pair` and has just asked `can_contact`.
 * To `authenticated`: send_message, accept_chat, leave_chat, delete_message, mark_chat_seen, read_my_chats, read_my_requests,
 *   read_chat, read_chat_with, read_received_messages, read_inbox_counts, read_my_messages. Nothing here is for a visitor.
 *
 * NOTICES. A notice says who did what to which thing, and never holds a word anybody wrote, a club's or a page's name included.
 * notify(p_to uuid, p_by uuid, p_kind text, p_about uuid, p_opens uuid) returns void, internal. A lane's function calls it in
 *   its own transaction. `p_to` and `p_by` are member ids. `p_by` is the person behind it, also where the reader is not told
 *   who that is, and null only where NOTICE_KINDS says `nobody`. `p_about` is the thing itself and `p_opens` the page a tap
 *   opens, of the two kinds given there. A follow has neither. It does nothing when the two are the same person, when either
 *   has blocked the other, when `p_to` has muted `p_by`, or when the profile of `p_to` is closed. It never refuses for those,
 *   so the caller's command goes on. Ids that don't fit the kind are a fault and not a refusal, and the table checks the same,
 *   because one such row would make the whole list unreadable.
 * One row for each (to, by, kind, about), for good, where null equals null. Given again it is one notice still, and `again` in
 *   NOTICE_KINDS says if it takes the new time, and so is new again: `never`, so liking twice tells somebody once; `hourly`,
 *   when its time is an hour old, for what waits for an answer; `always`, for a tasting that moves twice.
 * forget_notice(p_to uuid, p_by uuid, p_kind text, p_about uuid) returns void, internal: what a person took back leaves the
 *   list. A row that the reader had seen, by their mark, stays for `notify` to bring back with its time. One that they had not
 *   seen is deleted, so that giving it again is new and they do hear of it. A thing that is gone needs no call: `can_see` says
 *   no to it.
 * The list asks again on every read, and leaves out a notice while `can_see` says no to its `about`, or the profile of `by` is
 *   closed. Where `by` is named, also while either has blocked the other, the reader has muted `by`, or `by` can't be named
 *   (`personSchema` is not `member`). Not for the others: a mute would tell who it was. Nothing says which one is left out, or
 *   why. A read asks about a few hundred at most, so there its page can end early, or be empty, and the counts can miss new ones
 *   that lie below. So the lane that gives a notice sees to it that its reader passes `can_see` for as long as it matters:
 *   somebody with an open invitation to a private club, or both sides of a listing that is sold.
 * Order. `notify`, `forget_notice`, `mark_notices_seen` and the closing of a profile take one lock on the notices of that
 *   member id, as the last of their locks, and only then look at the profile and the time. A function that gives or forgets
 *   notices of several people goes in the order of their member ids, also a yes to a follow, which does one of each. So nothing
 *   arrives behind a mark, or after the profile has closed. Closing deletes them.
 * Follows. People's functions land before this, so this migration replaces them to give the notices. A follow that needs no yes
 *   gives `followed`, also when it was a request before and the profile has opened since. One that has to wait gives
 *   `follow_asked`. A follow that changes nothing gives nothing. The answer yes gives `follow_accepted` to the one who asked.
 *   `follow_asked` is forgotten once the request is answered or ended in any way, and the other two when the follow ends, by a
 *   block too. When a profile closes nothing is forgotten one by one: notices to it are deleted, and those by it are left out
 *   as it is.
 * To `authenticated`: read_inbox_notices, mark_notices_seen.
 */
export { chatState, nextMessage, NOTICE_KINDS } from "./rules";
export type { ChatFacts, ChatState, NextMessage, Side } from "./rules";
export { isPageChat, isTeamChat } from "./pages";
export type { OwnPage, PageChat, TeamChat, TeamMessage } from "./pages";
export { isRoom } from "./rooms";
export type { Room, RoomMessage } from "./rooms";
export { chatIdSchema, INBOX_COUNT_MAX, INBOX_PAGE, messageSchema } from "./shapes";
export type { Chat, Message } from "./shapes";

const one = z.literal(1);
export const MESSAGE_MAX = 2000;
export const MESSAGE_PHOTOS_MAX = 4;
/** How far back `received` goes. */
export const INBOX_RECEIVED_DAYS = 30;
/** The rows these migrations add to `write_allowances`: how often one person may do it in a rolling hour. A no counts nowhere. */
export const INBOX_HOURLY_ALLOWANCES = { message: 300, message_request: 20, accept_chat: 120 } as const;

/* ---------------------------------------------------------------- Commands: the body of POST /api/pilot/inbox */

/** A person's words, as in `safety/port.ts`: line breaks (U+000A) are fine, other control characters and broken text are not. */
export const messageTextSchema = z.string().trim().min(1).max(MESSAGE_MAX)
  .refine((text) => !hasLoneSurrogate(text) && !/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(text));

/**
 * `member` starts a chat or finds the one there is. `from` is the writer's own member id, as `with` gave it, and stays with the
 * message for good. Any other id than their profile's now is INBOX_PROFILE_CHANGED. `chat` writes in one that the writer has open,
 * and `room` in the room of a club that they are in. `page` writes to a producer's page, and `as_page` answers as one.
 */
const targetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("member"), memberId: memberIdSchema, from: memberIdSchema }),
  z.strictObject({ kind: z.literal("chat"), chatId: chatIdSchema }),
  roomTargetSchema, pageTargetSchema, asPageTargetSchema,
]);

export const inboxCommandSchema = z.discriminatedUnion("kind", [
  /**
   * At least one of the three. Each photo is the writer's own, by the rules of `attach_media`, with nothing in `shown`. A wine
   * page that the writer can't see is INBOX_WINE_NOT_FOUND. When anything is refused, nothing is sent.
   */
  z.strictObject({
    kind: z.literal("send"), to: targetSchema, text: messageTextSchema.nullable(), wine: pickedWineSchema.nullable(),
    photos: attachedPhotosSchema.shape.photos.refine((photos) => photos.length <= MESSAGE_PHOTOS_MAX),
  }).refine(({ text, wine, photos }) => text !== null || wine !== null || photos.length > 0),
  /** A yes to a request. `unchanged` in a chat of the reader's that has none to answer. */
  z.strictObject({ kind: z.literal("accept"), chatId: chatIdSchema }),
  /**
   * The reader wants this chat no more: a no to a request, the end of a chat, or taking back one's own request. It leaves their
   * lists for good. Only a request they said no to comes back as the same chat, when they write to that person or
   * through `open_chat`. A block, age, consent or suspension never refuses it. Left before is `unchanged`.
   * `onlyRequest` is true for a no: when the reader has said yes meanwhile, also on another device, it ends nothing and is
   * INBOX_ANSWERED. That is looked at under the locks, so no page has to look first.
   */
  z.strictObject({ kind: z.literal("leave"), chatId: chatIdSchema, onlyRequest: z.boolean() }),
  /**
   * The reader's own message, in any chat, also one they left, and under an earlier profile. Never refused for age, consent,
   * suspension or not having joined. Deleted before is `unchanged`.
   */
  z.strictObject({ kind: z.literal("delete"), messageId: uuid }),
  /**
   * The reader has seen this chat up to this message. The mark only moves forward. `unchanged` when it was already there, and until
   * both have said yes, because a request has no read marks. A message that this chat doesn't show them is INBOX_NOT_FOUND. Never
   * refused for age, consent or suspension.
   */
  z.strictObject({ kind: z.literal("seen"), chatId: chatIdSchema, messageId: uuid }),
  /**
   * Notices up to this time are not new any more: the `at` of the newest one on the page. A time still to come counts as now.
   * The mark only moves forward, and `unchanged` says that it was there already. It asks for a joined member and no more: not for
   * age, consent or standing.
   */
  z.strictObject({ kind: z.literal("notices_seen"), until: moment }),
]);
export type InboxCommand = z.infer<typeof inboxCommandSchema>;

/**
 * `accountId` is the account the page shows. It can only stop the command (ACCOUNT_CHANGED), never choose whose it is. The same
 * key with the same command gives the first answer again with `replayed: true`, so a message whose answer was lost is sent
 * again and never doubled. That comes before standing, switch, allowance, person and chat are looked at. The same key with another
 * command is INBOX_KEY_CONFLICT. A refusal keeps no key. The two `seen`
 * commands keep none either, because doing them twice changes nothing.
 */
export const inboxRequestSchema = z.strictObject({ version: one, accountId: uuid, operationKey: uuid, command: inboxCommandSchema });
export type InboxRequest = z.infer<typeof inboxRequestSchema>;

const answered = { version: one, operationKey: uuid, replayed: z.boolean() };
const outcome = z.enum(["done", "unchanged"]);
export const inboxResultSchema = z.discriminatedUnion("kind", [
  /** `waiting`: it went as a request. */
  z.strictObject({ ...answered, kind: z.literal("send"), chatId: chatIdSchema, messageId: uuid, at: moment, state: z.enum(["open", "waiting"]) }),
  z.strictObject({ ...answered, kind: z.enum(["accept", "leave", "seen"]), chatId: chatIdSchema, outcome }),
  z.strictObject({ ...answered, kind: z.literal("delete"), messageId: uuid, outcome }),
  z.strictObject({ ...answered, kind: z.literal("notices_seen"), outcome }),
]);
export type InboxResult = z.infer<typeof inboxResultSchema>;

/** Whether an answer proves that this request was carried out. After an answer that proves nothing, or none: keep the request and send the same one again. */
export function matchesInboxResult({ operationKey, command }: InboxRequest, result: InboxResult): boolean {
  if (result.operationKey !== operationKey || result.kind !== command.kind) return false;
  if (command.kind === "send") return !("chatId" in command.to) || ("chatId" in result && result.chatId === command.to.chatId);
  if (command.kind === "delete") return "messageId" in result && result.messageId === command.messageId;
  return command.kind === "notices_seen" || ("chatId" in result && result.chatId === command.chatId);
}

/* ---------------------------------------------------------------- Reads: the query of GET /api/pilot/inbox */

/** `after` and `before` are cursors that an answer gave. They say nothing to a page. */
export const inboxQuerySchema = z.discriminatedUnion("view", [
  z.strictObject({ view: z.literal("counts") }),
  z.strictObject({ view: z.literal("chats"), after: cursor.optional() }),
  z.strictObject({ view: z.literal("requests"), after: cursor.optional() }),
  z.strictObject({ view: z.literal("chat"), id: chatIdSchema, before: cursor.optional() }),
  z.strictObject({ view: z.literal("with"), id: memberIdSchema }),
  roomQuerySchema, withPageQuerySchema, pageChatsQuerySchema,
  z.strictObject({ view: z.literal("received"), after: cursor.optional() }),
  z.strictObject({ view: z.literal("notices"), after: cursor.optional() }),
  z.strictObject({ view: z.literal("records"), after: cursor.optional() }),
]);
export type InboxQuery = z.infer<typeof inboxQuerySchema>;

const page = { version: one, accountId: uuid };
const next = cursor.nullable();
const chatRow = z.strictObject({ ...chatSchema.shape, /** The newest message this reader sees. */ last: messageSchema.nullable() });
const read = <V extends InboxQuery["view"], T extends z.ZodRawShape>(view: V, body: T) => z.strictObject({ ...page, view: z.literal(view), ...body });

export type NoticeKind = keyof typeof NOTICE_KINDS;
export const noticeKindSchema = z.enum(Object.keys(NOTICE_KINDS) as [NoticeKind, ...NoticeKind[]]);
const noticeSchema = z.strictObject({
  noticeId: uuid, kind: noticeKindSchema, by: personSchema.nullable(), aboutId: uuid.nullable(), opensId: uuid.nullable(), at: moment, isNew: z.boolean(),
}).refine(({ kind, by, aboutId, opensId }) => {
  const rule = NOTICE_KINDS[kind];
  return (rule.by === "named" ? by?.state === "member" : by === null) && (rule.about === null) === (aboutId === null) && (rule.opens === null) === (opensId === null);
});
export type Notice = z.infer<typeof noticeSchema>;

/**
 * Every answer to a read, by its view. All but `records` need a joined member with a current age answer (PEOPLE_NOT_JOINED,
 * PEOPLE_AGE_NEEDED); consent and suspension are not asked. A page has `INBOX_PAGE` rows at most, and only a `next` that is
 * null ends the list: a page of notices can be short, or empty, and still lead on. A chat or a notice that gets a new time while
 * somebody pages goes to the top, so it can be missing from a later page, and is on the first one when asked again.
 */
export const INBOX_VIEWS = {
  /** Chats with something unread, requests that wait, and new notices. Cheap enough to ask often. `me`: the reader's own member id. */
  counts: read("counts", { me: memberIdSchema, chats: count, requests: count, notices: count, /** Left out until there are such chats, also by the route: a page that is open since before would refuse it. */ pages: PAGE_ANSWERS.counts.shape.pages.optional() }),
  /** The reader's `open`, `waiting` and `closed` chats, those with a page among them, and their rooms, newest first. */
  chats: read("chats", { rows: z.array(z.union([chatRow, ROOM_ANSWERS.chats, PAGE_ANSWERS.chats])).max(INBOX_PAGE), next }),
  /** The reader's `request` chats, newest first, while the first message can be seen. */
  requests: read("requests", { rows: z.array(chatRow).max(INBOX_PAGE), next }),
  /**
   * The newest messages, or those before the cursor, oldest first. `next` leads to older ones. A page that is open asks for the
   * newest ones again. The answer replaces all that the page holds from the answer's oldest message on. When nothing the page
   * held is among them, or `chat.state` or `chat.other.state` has changed, it drops everything and starts from this answer. The
   * older stretches it keeps are read again when the tab is shown again, and about every half minute while it is on screen, so
   * what was deleted leaves those too, and so do the messages of somebody who withdrew consent after the chat had closed and
   * their name was hidden.
   * When an open page gets INBOX_NOT_FOUND, nobody can write there any more, but it keeps what it shows until it is closed, each
   * message with its report button: whoever sends abuse must not stop the report with a block. It does so only while `counts`
   * names the same `me`, because a new profile on the account may not read what an earlier one did, and a request only while
   * `received` lists its message, because one that was deleted leaves the page.
   */
  chat: z.union([
    read("chat", {
      me: memberIdSchema, chat: chatSchema, messages: z.array(messageSchema).max(INBOX_PAGE), next,
      /** The newest of the reader's own messages that the other person has seen. Null until both have said yes, and without a name. */
      seenByOther: uuid.nullable(),
    }),
    read("chat", { me: memberIdSchema, next, ...ROOM_ANSWERS.chat.shape }),
    read("chat", { me: memberIdSchema, next, ...PAGE_ANSWERS.chat.options[0].shape }),
    read("chat", { me: memberIdSchema, next, ...PAGE_ANSWERS.chat.options[1].shape }),
  ]),
  /**
   * Before writing to a person, by member id. INBOX_NOT_FOUND where a message to them would be, and for one's own id, also one of
   * an earlier profile (which `send` answers with INBOX_SELF). `chatId`: the chat to open, or null when there is none that the
   * reader can write in or is waiting in. `from`: the reader's own member id, for `send`. `message`: now `at_once`, `as_request` (so without photos), or `wait` for an answer.
   */
  with: read("with", { from: memberIdSchema, other: personSchema, chatId: chatIdSchema.nullable(), message: z.enum(["at_once", "as_request", "wait"]) }),
  /** The room of a club, by the club. INBOX_NOT_FOUND for whoever is not in it. */
  room: read("room", ROOM_ANSWERS.room.shape),
  /** Before writing to a producer's page, and the chats of one with its team. `./pages` says both. */
  with_page: PAGE_ANSWERS.with_page.safeExtend({ ...page, view: z.literal("with_page") }),
  page_chats: read("page_chats", PAGE_ANSWERS.page_chats.shape),
  /**
   * For a report or a block after the fact, newest first: messages of the last INBOX_RECEIVED_DAYS days that somebody else wrote to
   * the reader and that no other view shows them now, because somebody left, blocked the other or withdrew consent, or because
   * the writer's profile closed before an answer. Without words, name or reason. `memberId` is null when that id is not
   * joined, also while the account is turned off. Not what was deleted or hidden, and not what was written after the reader left.
   * An answer of a producer's page has that page, and no `memberId`, as `./pages` says.
   */
  received: read("received", { rows: z.array(z.union([z.strictObject({ messageId: uuid, at: moment, memberId: memberIdSchema.nullable() }), PAGE_ANSWERS.received])).max(INBOX_PAGE), next }),
  /** Newest first. `isNew`: after the reader's mark. A page without rows can still have a `next`. */
  notices: read("notices", { rows: z.array(noticeSchema).max(INBOX_PAGE), next }),
  /**
   * For a copy of one's own data: every message this person wrote and did not delete, under every profile, oldest first. Not who
   * it went to. Never refused for age, consent, suspension or a closed profile. Empty for an account that never joined.
   */
  records: read("records", {
    messages: z.array(z.strictObject({ messageId: uuid, chatId: chatIdSchema, at: moment, text: z.string().nullable(), wine: pickedWineSchema.nullable(), photoIds: z.array(uuid) })).max(INBOX_PAGE),
    next,
  }),
} as const;
export type InboxView = keyof typeof INBOX_VIEWS;
export type InboxRead<V extends InboxView> = z.infer<(typeof INBOX_VIEWS)[V]>;

/* ---------------------------------------------------------------- Refusals */

/**
 * Every refusal, with the status and the plain message a route answers. The database raises the code. For a read, the route
 * leaves out words about sending, saving or changing.
 */
export const INBOX_REFUSALS = {
  SETUP_AUTH_REQUIRED: SETUP_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: { status: 403, message: "This account is turned off." },
  [ACCOUNT_CHANGED]: { status: 409, message: "Someone else is signed in on this device now." },
  PEOPLE_NOT_JOINED: PEOPLE_REFUSALS.PEOPLE_NOT_JOINED,
  PEOPLE_AGE_NEEDED: PEOPLE_REFUSALS.PEOPLE_AGE_NEEDED,
  PEOPLE_CONSENT_NEEDED: PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED,
  SAFETY_SUSPENDED: SAFETY_REFUSALS.SAFETY_SUSPENDED,
  SAFETY_NOT_OPEN: SAFETY_REFUSALS.SAFETY_NOT_OPEN,
  SAFETY_SLOW_DOWN: SAFETY_REFUSALS.SAFETY_SLOW_DOWN,
  MEDIA_NOT_FOUND: MEDIA_REFUSALS.MEDIA_NOT_FOUND,
  INBOX_REQUEST_INVALID: { status: 400, message: "Something in this request isn't right. Nothing was changed." },
  INBOX_KEY_CONFLICT: { status: 409, message: "This was already sent with other words. Nothing new was sent." },
  /** One answer for a chat, message or person that is missing, left, private or blocked. */
  INBOX_NOT_FOUND: { status: 404, message: "We can't find that. It may have been removed." },
  INBOX_SELF: { status: 400, message: "You can't write to yourself, or to a page that you run." },
  INBOX_REQUEST_WAITS: { status: 409, message: "Your first message has no answer yet. You can write again once they answer." },
  INBOX_ANSWERED: { status: 409, message: "You answered this already, so nothing was changed. It is with your chats." },
  INBOX_PROFILE_CHANGED: { status: 409, message: "You have a new profile since you wrote this. Write it again to send it from there." },
  INBOX_CLOSED: { status: 409, message: "You can't write in this chat now. Nothing was sent." },
  INBOX_PHOTOS_LATER: { status: 409, message: "You can send photos once they have answered. Nothing was sent." },
  INBOX_WINE_NOT_FOUND: { status: 404, message: "We can't find that wine. Nothing was sent." },
  ...PAGE_REFUSALS,
} as const satisfies Record<string, { status: number; message: string }>;
export type InboxRefusalCode = keyof typeof INBOX_REFUSALS;
export function isInboxRefusal(code: string): code is InboxRefusalCode {
  return Object.hasOwn(INBOX_REFUSALS, code);
}
/**
 * After these an earlier try of the same request may have been carried out: keep the request, as after a fault. The first four
 * come before the key is looked up, and with the last two the key is gone, because the profile was closed: ask the person then.
 * Any other refusal proves that it never was: let the request go, and don't send it again unasked.
 */
const PROVES_NOTHING: readonly InboxRefusalCode[] = ["SETUP_AUTH_REQUIRED", "SETUP_ACTOR_DISABLED", ACCOUNT_CHANGED, "PEOPLE_NOT_JOINED", "INBOX_PROFILE_CHANGED"];
export const provesNothingDone = (code: InboxRefusalCode): boolean => !PROVES_NOTHING.includes(code);

/* ---------------------------------------------------------------- What the fake and the real adapter both provide */

export type InboxAnswer<T> = { ok: true; value: T } | { ok: false; refusal: InboxRefusalCode };

/** One signed-in person's way in. The session says who is asking; no method takes an actor. A fault that is not a refusal is thrown. */
export interface InboxPort {
  run(request: InboxRequest): Promise<InboxAnswer<InboxResult>>;
  read<V extends InboxView>(query: Extract<InboxQuery, { view: V }>): Promise<InboxAnswer<InboxRead<V>>>;
}
