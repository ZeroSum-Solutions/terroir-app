import type { ItemKind } from "@/domains/pilot/safety/port";

/**
 * The rules of a chat between two people as plain functions, and the table of notices. The database applies the same ones.
 * `./port` says in words what they mean.
 *
 * A side has two marks. `joined`: this person said yes, by writing in the chat, by `accept`, through `open_chat`, or because
 * they followed the writer when it began. `left`: they left, said no to the request, or their profile closed. Whoever says yes
 * is in it again, so `left` goes then.
 */
export type Side = { joined: boolean; left: boolean };

export type ChatFacts = {
  mine: Side;
  other: Side;
  /** Both profiles are open and either has blocked the other. What a block does once a profile closes is in `./port`, at Closing. */
  blocked: boolean;
  /** The other member id is not joined (its profile closed, or its account is turned off or gone), or its consent is withdrawn. */
  unreachable: boolean;
};

/**
 * open      both said yes: write, send photos, see what was read
 * waiting   the reader wrote first and has no answer. A no looks the same, so nobody is told that they were turned down
 * request   the other person wrote first and waits for the reader's yes
 * closed    the reader can read it and not write in it: never again once the other left, and otherwise while they can't be reached
 */
export type ChatState = "open" | "waiting" | "request" | "closed";

/** What a chat is to one of its two people, or null when it answers as one that does not exist. */
export function chatState({ mine, other, blocked, unreachable }: ChatFacts): ChatState | null {
  if (mine.left || blocked) return null;
  if (!mine.joined) return other.left || unreachable ? null : "request";
  if (unreachable || (other.joined && other.left)) return "closed";
  return other.joined ? "open" : "waiting";
}

/**
 * What a message to this person does now.
 *   same_chat     it goes into the pair's newest chat. Both have said yes from then on, also a writer who had said no before
 *   same_request  it takes the place of the first message, which the writer deleted. It goes into the same chat and waits there.
 *                 The other side stays as it was, so after a no it is shown to nobody but its writer
 *   new_chat      it starts a chat that needs no yes, because that person follows the writer
 *   new_request   it starts a chat that waits for a yes. When that person said no to the chat before, the no goes with it: their
 *                 side starts as having left, at the time they did
 *   wait          refused: the first message has no answer yet, or the answer was no
 */
export type NextMessage = "same_chat" | "same_request" | "new_chat" | "new_request" | "wait";

/**
 * `newest` is the newest chat between these two profiles, also one that the writer left. Null when there never was one.
 * `takenBack`: the writer has deleted every message of theirs in it. `followsMe`: that person follows the writer now. It counts
 * only where a chat begins, and not for somebody who left the last one or never answered it.
 */
export function nextMessage(newest: { mine: Side; other: Side; takenBack: boolean } | null, followsMe: boolean): NextMessage {
  if (newest === null) return followsMe ? "new_chat" : "new_request";
  const { mine, other, takenBack } = newest;
  // Over for good: one of the two had said yes, by writing first too, and left. So what the writer took back never returns.
  if ((mine.joined && mine.left) || (other.joined && other.left)) return followsMe && other.joined && !other.left ? "new_chat" : "new_request";
  if (other.joined) return "same_chat";
  return takenBack ? "same_request" : "wait";
}

type NoticeRule = { by: "named" | "unnamed" | "nobody"; again: "never" | "hourly" | "always"; about: ItemKind | null; opens: ItemKind | null };
/**
 * What a notice is about, and the page that a tap opens. For a follow both are null: a tap opens the person, and for
 * `follow_asked` the reader's requests, where the yes and the no are. The lane that calls `notify` says when.
 *   by     named    the reader is told which person did it
 *          unnamed  a person did it and `notify` is told who, for blocks, mutes and `again`. The answer leaves it out
 *          nobody   something happened to the thing itself, or a page did it, whose people are never told. `p_by` is null
 *   again  whether giving it again makes it new again. The words are in NOTICES in `./port`
 */
export const NOTICE_KINDS = {
  followed: { by: "named", again: "never", about: null, opens: null },
  follow_asked: { by: "named", again: "hourly", about: null, opens: null },
  follow_accepted: { by: "named", again: "hourly", about: null, opens: null },
  post_commented: { by: "named", again: "never", about: "comment", opens: "post" },
  comment_replied: { by: "named", again: "never", about: "comment", opens: "post" },
  post_liked: { by: "named", again: "never", about: "post", opens: "post" },
  comment_liked: { by: "named", again: "never", about: "comment", opens: "post" },
  club_invited: { by: "unnamed", again: "hourly", about: "club", opens: "club" },
  club_asked: { by: "unnamed", again: "hourly", about: "club", opens: "club" },
  club_role: { by: "unnamed", again: "hourly", about: "club", opens: "club" },
  club_let_in: { by: "nobody", again: "always", about: "club", opens: "club" },
  event_moved: { by: "nobody", again: "always", about: "club_event", opens: "club_event" },
  event_cancelled: { by: "nobody", again: "always", about: "club_event", opens: "club_event" },
  event_seat: { by: "nobody", again: "always", about: "club_event", opens: "club_event" },
  producer_invite: { by: "nobody", again: "hourly", about: "producer_page", opens: "producer_page" },
  producer_claim: { by: "nobody", again: "always", about: "producer_page", opens: "producer_page" },
  enquiry_received: { by: "unnamed", again: "hourly", about: "listing", opens: "listing" },
  offer_received: { by: "unnamed", again: "hourly", about: "listing", opens: "listing" },
  offer_accepted: { by: "nobody", again: "always", about: "listing", opens: "listing" },
  offer_declined: { by: "nobody", again: "always", about: "listing", opens: "listing" },
  offer_closed: { by: "nobody", again: "always", about: "listing", opens: "listing" },
  agreement_ended: { by: "nobody", again: "always", about: "listing", opens: "listing" },
  listing_flagged: { by: "nobody", again: "always", about: "listing", opens: "listing" },
} as const satisfies Record<string, NoticeRule>;
