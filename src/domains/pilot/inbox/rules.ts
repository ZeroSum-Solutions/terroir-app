import type { ItemKind } from "@/domains/pilot/safety/port";

type NoticeRule = { by: "named" | "unnamed" | "nobody"; again: "never" | "hourly" | "always"; about: ItemKind | null; opens: ItemKind | null };
/**
 * What a notice is about, and the page that a tap opens. For a follow both are null: a tap opens the person. The lane that
 * calls `notify` says when.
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
