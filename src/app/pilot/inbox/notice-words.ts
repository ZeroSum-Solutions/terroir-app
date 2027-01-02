import type { InboxRead, Notice, NoticeKind } from "@/domains/pilot/inbox/port";
import type { ItemKind } from "@/domains/pilot/safety/port";

/** The requests to follow, each with its yes and no. The page of who asks has neither, and is closed to the reader when they show it to nobody. */
const REQUESTS = "/pilot/people";
/** The page that a tap on a notice opens, by what it opens there. */
const PAGES = {
  post: "/pilot/feed/post", club: "/pilot/clubs/club", club_event: "/pilot/clubs/event", producer_page: "/pilot/producers", listing: "/pilot/market/listing",
} as const satisfies Partial<Record<ItemKind, string>>;
type Opens = keyof typeof PAGES;

type Says = { /** After the name of who did it. */ did: string; opens: Opens | null } | { /** Nobody is named. */ says: string; opens: Opens };
/** What each notice says. It knows no title and no word of anybody, so it can't say which club or listing: the page it opens does. */
const WORDS: Record<NoticeKind, Says> = {
  followed: { did: "follows you now", opens: null },
  follow_asked: { did: "asks to follow you", opens: null },
  follow_accepted: { did: "said yes, so you follow them now", opens: null },
  post_commented: { did: "commented on your post", opens: "post" },
  comment_replied: { did: "replied to your comment", opens: "post" },
  post_liked: { did: "likes your post", opens: "post" },
  comment_liked: { did: "likes your comment", opens: "post" },
  club_invited: { says: "You’re invited to a club", opens: "club" },
  club_asked: { says: "Somebody asks to join your club", opens: "club" },
  club_role: { says: "You’re asked to help run a club", opens: "club" },
  club_let_in: { says: "A club you asked to join let you in", opens: "club" },
  event_moved: { says: "A tasting on your list has a new time or place", opens: "club_event" },
  event_cancelled: { says: "A tasting on your list was cancelled", opens: "club_event" },
  event_seat: { says: "You have a seat now at a tasting you waited for", opens: "club_event" },
  producer_invite: { says: "You’re invited to help run a producer’s page", opens: "producer_page" },
  producer_claim: { says: "There is a decision about a producer’s page that you run or asked to run", opens: "producer_page" },
  enquiry_received: { says: "Somebody asks about a bottle you’re selling", opens: "listing" },
  offer_received: { says: "You have an offer for a bottle you’re selling", opens: "listing" },
  offer_accepted: { says: "Your offer was accepted", opens: "listing" },
  offer_declined: { says: "Your offer was turned down", opens: "listing" },
  offer_closed: { says: "Your offer has ended", opens: "listing" },
  agreement_ended: { says: "A buyer took back an offer that you had accepted", opens: "listing" },
  listing_flagged: { says: "A bottle you’re selling was opened, finished or taken out of your cellar", opens: "listing" },
};

export type NoticeRow = InboxRead<"notices">["rows"][number];

/** A notice in words, with the name apart because it may be written in another direction, and where it leads. */
export function noticeWords({ kind, by, opensId }: Notice): { name: string | null; words: string; href: string } {
  const said = WORDS[kind];
  const name = by?.state === "member" ? by : null;
  const href = said.opens !== null && opensId !== null ? `${PAGES[said.opens]}?id=${opensId}` : kind === "follow_asked" ? REQUESTS : `/pilot/people?id=${name?.memberId ?? ""}`;
  return { name: name?.displayName ?? null, words: "did" in said ? said.did : said.says, href };
}
