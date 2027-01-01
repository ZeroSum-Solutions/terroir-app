import { z } from "zod";

import { memberIdSchema, personSchema } from "@/domains/pilot/people/port";
import { mayAct, pageNameSchema, PRODUCER_REFUSALS, producerPageIdSchema, type ProducerRole } from "@/domains/pilot/producers/port";

import type { Room } from "./rooms";
import { chatIdSchema, count, cursor, INBOX_PAGE, messageSchema, moment, uuid, type Chat } from "./shapes";

/**
 * Inbox port, third part: what people write to a producer's page, and what its team answers. It is also the request to lane S, for
 * a migration after `producer_pages`. What `./port` says of chats holds here too, unless this file says otherwise. CHATS, WHO
 * ACTED, TAKEN AWAY, STANDING and LOCKS in `producers/port.ts` are the other half, and aren't said again. Until the tables are
 * there, nobody can write to a page. New is read_page_chats(p_page_id uuid, p_after text) and read_chat_with_page(p_page_id uuid),
 * to `authenticated`. `send_message`, `mark_chat_seen`, `leave_chat`, `delete_message`, `read_my_chats`, `read_chat`,
 * `read_inbox_counts` and `read_received_messages` know these chats from then on.
 *
 * ONE FOR A PERSON AND A TEAM. A row of `conversations` with the kind `page`: the page, the team (the id of its claim), the
 *   person's member id, when they left it, and two marks of what was seen, the person's and one for the whole team. The
 *   person's first message makes it. A page never writes first. After the person left, their next message makes a new one. Nobody
 *   has a row in `conversation_members` for it, so `messages` can't ask for the writer there any more.
 * WHO. The person, under that member id. And everybody on that team while it runs the page, managers and writers alike
 *   (`page_role`). It is asked on every read and for every message, so a place that ends takes the chats with it at once. An open
 *   page of a team's chat keeps what it shows after INBOX_NOT_FOUND only while `counts` still names that producer's page, and a
 *   chat that nobody has answered only while `received` lists a message of it. A later team never learns of them, and the person
 *   can still read theirs.
 * ON BOTH SIDES. Nobody writes to a page whose team they are on (INBOX_SELF). A chat from before they joined the team stays
 *   theirs as the person who wrote, `closed` while they are on it. As one of the team they don't find a chat that they began
 *   themselves, under this member id or an earlier one.
 * WRITING TO A PAGE. `send` gets the target `page`. In a chat that stands, the target `chat` does as well. It needs no yes, so
 *   `accept` is INBOX_NOT_FOUND, for both sides. The chat is `waiting` until somebody on the team has answered. Until then the
 *   person's photos are INBOX_PHOTOS_LATER and each message of theirs is counted as a `message_request`, but they may write more
 *   than one. While nobody has answered and the team finds nothing of what the person wrote, because it was deleted or hidden or
 *   the consent is withdrawn, the chat isn't there for the team.
 * ANSWERING. `send` gets the target `as_page`. Nothing else writes as the page: to the team, the target `chat` is INBOX_NOT_FOUND,
 *   so nobody speaks for a producer without meaning to. Each answer counts as a `message`, also the first one, and may carry
 *   photos at once. Such a photo has no other use, as WHO ACTED says: the migration of these chats teaches `attach_media` that, for
 *   everything that is written as a page.
 * WHO ANSWERED is never told to the person: no name, no count, and not that it was another person than before. So nothing about
 *   the writer of an answer changes what the person sees: no block, mute, withdrawn consent, closed profile or ended place. Only
 *   its photos go by Media's rules for their owner, so one can go when its writer withdraws consent or deletes it. That hint
 *   stays, as in the Producers port. The team reads who wrote each answer (`by`), named as in the view `team` there. Its
 *   colleagues find an answer whatever became of its writer, who is then `hidden` or `former`: it is the page's word.
 * BLOCKS AND MUTES. A block between the person and somebody on the team, whoever made it, takes the chat from that one alone: it
 *   is in no count of theirs and no list but `received`, and INBOX_NOT_FOUND to every command but `delete`. The person isn't told,
 *   and the others still have it. A mute closes nothing, as in `./port`: what the person writes counts nowhere as unread for the
 *   one who muted them, and a chat that nobody has answered is left out of that one's `page_chats`, also once it is `closed`. With
 *   a profile that has closed both go by what stood at that moment, as in `./rooms`.
 * A HIDDEN PAGE, OR AN EARLIER TEAM. The chat is `closed` (`personsPageChat`, `teamsPageChat`). While `page_shows` says no for the
 *   person, they find each answer as `removed` and still read what they wrote. So answers come back with a page that is
 *   restored, and never with a claim that was false. The team reads all of it while its page is hidden, and so does a person who
 *   is on it by now and isn't suspended.
 * LEAVING is for the person. A team can't leave a chat: INBOX_NOT_FOUND. It goes on reading what was said, and can't answer. A
 *   profile that closes has left its chats with pages. Nothing in their rows says so: it is read from the profile.
 * WITHDRAWN CONSENT of the person works as in `./port`: the team finds none of their messages, no name and no mark, and can't answer.
 * DELETING is for the person who wrote the message, also an answer, and also after they left the team. A manager can't delete what
 *   a colleague answered.
 * READ MARKS. What one of the team has seen, the team has seen. Both marks move from the start, and the person never learns of the
 *   team's: on a small team a mark that stops at a block would tell who is on it. The team sees what the person has seen of its answers.
 * SUSPENDED. Somebody who is suspended reads nothing of a team: `page_chats`, and `chat` and `seen` for a chat of their team, are
 *   SAFETY_SUSPENDED, `counts` names no page, `received` lists nothing that was written to one, and `can_see` is no. Only `could_open`
 *   is still yes, for a report. `page_chats` refuses for it before it looks for the page, as `team` does in the Producers port.
 *   Their own chats with pages stay as in `./port`.
 * REPORTS. `can_see` for a message goes by what the reader finds, and not for one that is `removed` to them. `could_open`, for a
 *   report, is yes for the person on every answer, and for whoever is on the team on every message of the person. It looks past
 *   leaving, a block, a withdrawn consent, a hidden page and a claim that was false. In `item_facts` the author is the person who
 *   wrote it, also for an answer, or no moderator could act on them. `is_party` is the person, and everybody whom it names for what
 *   is written as the page. An answer is to Safety what a page's post is: whoever reports it waits for no lock of its writer,
 *   `is_unsigned` says yes, so no suspension over it shows anywhere, and `written_as` names the page.
 * `received` lists what `isKeptFromPage` says. An answer is there with its page and without a `memberId`.
 * ORDER. To a page: the account's lock and the profile, then the page (`lock_item`), then the person's newest chat with it, and only
 *   then it asks who runs the page. As the page: the account, `lock_pair` with the person, the page, whose lock also holds the
 *   places on its team, the chat's row, and then it looks for a block. A profile that closes locks no chat with a page, because it
 *   changes nothing there. That would cross with the two above: its pages come after its chats.
 * REFUSALS. As `send` in `./port` up to SAFETY_NOT_OPEN, which here goes by two switches: `message` and `producer_page`. Then, to
 *   `page`: PRODUCER_NOT_FOUND for one that is missing or hidden, PRODUCER_NO_TEAM when nobody runs it, INBOX_SELF. To `chat` and
 *   `as_page`: INBOX_NOT_FOUND where the chat isn't there for the writer, then `closedRefusal`. An answer asks `assert_page_act` with
 *   `message` next. Then `assert_can_act`, the photos and the wine, as in `./port`.
 */

/** What a chat is now, whoever asks. */
export type PageChatFacts = {
  /** The team it was begun with runs the page now. */ sameTeam: boolean;
  /** A moderator hides the page. */ hidden: boolean;
  /** The person left the chat, or their profile has closed. */ left: boolean;
  /** The person withdrew consent, or their account is turned off. */ unreachable: boolean;
  /** The person is on the team now. */ joinedTeam: boolean;
  /** Somebody on the team has written in it, whatever became of that message. */ answered: boolean;
  /** The team finds something that the person wrote: not deleted, not hidden, and with their consent. */ readable: boolean;
};
/**
 * open      both have written: write, and send photos
 * waiting   no answer yet. The person can add to what they wrote, and the team can answer
 * closed    the reader can read it, and not write in it now
 */
export type PageChatState = "open" | "waiting" | "closed";

/** What the chat is to the person who wrote to the page, or null when it answers as one that does not exist. */
export function personsPageChat({ sameTeam, hidden, left, joinedTeam, answered }: PageChatFacts): PageChatState | null {
  if (left) return null;
  if (!sameTeam || hidden || joinedTeam) return "closed";
  return answered ? "open" : "waiting";
}

export type TeamReader = {
  /** The reader's place on the team that runs the page now, by `page_role`. */ role: ProducerRole | null;
  /** They are the person who began the chat, also under an earlier member id. */ isPerson: boolean;
  /** Either has blocked the other. With a closed profile: that stood when it closed. */ blocked: boolean;
};
/** What the chat is to somebody on the team, or null when it answers as one that does not exist. */
export function teamsPageChat({ sameTeam, hidden, left, unreachable, joinedTeam, answered, readable }: PageChatFacts, { role, isPerson, blocked }: TeamReader): PageChatState | null {
  if (!sameTeam || !mayAct(role, "message") || isPerson || blocked || !(answered || readable)) return null;
  if (hidden || left || unreachable || joinedTeam) return "closed";
  return answered ? "open" : "waiting";
}

/** What `send` answers in a chat that is `closed`: to the person, or to the team. The team knows its own page, so it hears why. */
export function closedRefusal({ sameTeam, hidden }: Pick<PageChatFacts, "sameTeam" | "hidden">, side: "person" | "team") {
  if (side === "team") return hidden ? "PRODUCER_HIDDEN" : "INBOX_CLOSED";
  return hidden || !sameTeam ? "PRODUCER_NO_TEAM" : "INBOX_CLOSED";
}

/** A message of the other side, not deleted and not hidden itself. What the reader's own side wrote is never kept. */
export type KeptFromPageFacts =
  | { reader: "person"; /** They left the chat. */ left: boolean; /** `page_shows` says no for them, so they find it as `removed`. */ taken: boolean }
  | ({
    reader: "team"; /** As in `PageChatFacts`. */ sameTeam: boolean; suspended: boolean; /** The person withdrew consent. */ withdrawn: boolean;
    /**
     * They could find it once: it was written, and their place on the team began, before the block and the withdrawal that stand now.
     * One that was lifted since isn't remembered. With a closed profile: that stood when it closed.
     */
    hadIt: boolean;
  } & TeamReader);
/**
 * Whether `received` lists it: one that was taken from the reader before they could report it. To the person, an answer in a chat
 * that they left, or of a page or a team that a moderator took away. To somebody on the team, what a block or a withdrawn consent
 * takes from them, and nothing that was written after that or before they came: it would tell them when that person writes, or wrote.
 */
export function isKeptFromPage(facts: KeptFromPageFacts): boolean {
  if (facts.reader === "person") return facts.left || facts.taken;
  const { sameTeam, role, isPerson, suspended, blocked, withdrawn, hadIt } = facts;
  return sameTeam && mayAct(role, "message") && !isPerson && !suspended && hadIt && (blocked || withdrawn);
}

/* ---------------------------------------------------------------- Commands */

/**
 * Where a message goes: to a page, or from it. `from` is the writer's own member id in both, as `me` or `from` gave it. A page
 * and its chats outlive a profile, so a message that an old tab still holds can't go out under the next one (INBOX_PROFILE_CHANGED).
 */
export const pageTargetSchema = z.strictObject({ kind: z.literal("page"), pageId: producerPageIdSchema, from: memberIdSchema });
export const asPageTargetSchema = z.strictObject({ kind: z.literal("as_page"), chatId: chatIdSchema, from: memberIdSchema });

/* ---------------------------------------------------------------- Reads */

const chat = {
  chatId: chatIdSchema, state: z.enum(["open", "waiting", "closed"]),
  /** When its newest message was written, whatever became of that message. */ at: moment,
  /** What the other side wrote after the reader's mark, or after the team's, and the reader finds. Without removed ones. Also from a profile that has closed since, unlike in a chat of two. */
  unread: count,
};
/** To the person who wrote: the page stands where a chat with a person has that person. */
export const pageChatSchema = z.strictObject({ ...chat, other: pageNameSchema });
export type PageChat = z.infer<typeof pageChatSchema>;

/** The page that a team writes as. They read its name also while a moderator hides it. */
export const ownPageSchema = z.strictObject({ pageId: producerPageIdSchema, /** As it is stored. */ name: z.string().min(1), hidden: z.boolean() });
export type OwnPage = z.infer<typeof ownPageSchema>;
/** To its team: the person who wrote. `as` tells it from every other chat. */
export const teamChatSchema = z.strictObject({ ...chat, other: personSchema, as: ownPageSchema });
export type TeamChat = z.infer<typeof teamChatSchema>;

/** Where an answer has more than one kind of chat. To the person, a chat with a page: */
export const isPageChat = (chat: Chat | Room | PageChat | TeamChat): chat is PageChat => chat.other.state === "page" || chat.other.state === "hidden_page";
/** And to its team. Ask this before taking one for a chat of two: it has all that those have. */
export const isTeamChat = (chat: Chat | Room | PageChat | TeamChat): chat is TeamChat => "as" in chat;

const [shown, removed] = messageSchema.options;
/**
 * Who on the team wrote it, and null for what the person wrote. `mine`: the reader did, under the member id that they have now. What
 * they wrote under an earlier one is by somebody `former`, and they find it in `records`, where they can still delete it.
 */
const by = personSchema.nullable();
export const teamMessageSchema = z.discriminatedUnion("state", [shown.extend({ by }), removed.extend({ by })])
  .refine((message) => message.by !== null || !message.mine);
export type TeamMessage = z.infer<typeof teamMessageSchema>;

/** The queries of the new views. A producer's page links to `/pilot/inbox/chat?page=`, and its team's screen to `/pilot/inbox?page=`. */
export const withPageQuerySchema = z.strictObject({ view: z.literal("with_page"), pageId: producerPageIdSchema });
export const pageChatsQuerySchema = z.strictObject({ view: z.literal("page_chats"), pageId: producerPageIdSchema, after: cursor.optional() });

/** What the answers in `./port` hold for these chats, and the two new ones. */
export const PAGE_ANSWERS = {
  /** In `counts`, beside what it has: every page whose team the reader is on, in the order of `mine` in the Producers port, and how many of its chats have something unread for them. */
  counts: z.strictObject({ pages: z.array(z.strictObject({ ...ownPageSchema.shape, chats: count })) }),
  /** A row of `chats`, between the reader's other chats. The chats of a team are never there. */
  chats: z.strictObject({ ...pageChatSchema.shape, /** The newest message this reader finds. */ last: messageSchema }),
  /** In `chat`, beside `me` and `next`, to the person and to the team. `seenByOther`: the newest answer that the person has seen. Null without one, and while the person has no name. To the person it is always null. */
  chat: z.union([
    z.strictObject({ chat: pageChatSchema, messages: z.array(messageSchema).max(INBOX_PAGE), seenByOther: z.null() }),
    z.strictObject({ chat: teamChatSchema, messages: z.array(teamMessageSchema).max(INBOX_PAGE), seenByOther: uuid.nullable() }),
  ]),
  /**
   * Before writing to a page. It refuses where a first message would: PRODUCER_NOT_FOUND, PRODUCER_NO_TEAM, INBOX_SELF. `chatId`: the
   * chat to open, or null when there is none to go on with. `as_request`: nobody has answered yet, so without photos.
   */
  with_page: z.strictObject({
    from: memberIdSchema, other: pageNameSchema.options[0], chatId: chatIdSchema.nullable(), message: z.enum(["at_once", "as_request"]),
  }).refine(({ chatId, message }) => chatId !== null || message === "as_request"),
  /**
   * The chats of a page with the team that runs it now, newest first. To somebody who isn't on it: PRODUCER_NOT_FOUND for a page that is
   * missing or hidden, and otherwise PRODUCER_NOT_ON_TEAM.
   */
  page_chats: z.strictObject({
    me: memberIdSchema, as: ownPageSchema, rows: z.array(z.strictObject({ ...teamChatSchema.omit({ as: true }).shape, /** The newest message this reader finds. */ last: teamMessageSchema })).max(INBOX_PAGE), next: cursor.nullable(),
  }),
  /** A row of `received`: an answer that was taken from the person. The other rows stay as they are, and never say that they were written to a page. */
  received: z.strictObject({ messageId: uuid, at: moment, memberId: z.null(), page: pageNameSchema }),
} as const;

const { PRODUCER_NOT_FOUND, PRODUCER_NO_TEAM, PRODUCER_HIDDEN, PRODUCER_NOT_ON_TEAM } = PRODUCER_REFUSALS;
/** The refusals of the Producers port that Inbox answers too. Each comes after the key is looked up, so it proves that nothing was sent. */
export const PAGE_REFUSALS = { PRODUCER_NOT_FOUND, PRODUCER_NO_TEAM, PRODUCER_HIDDEN, PRODUCER_NOT_ON_TEAM } as const;
