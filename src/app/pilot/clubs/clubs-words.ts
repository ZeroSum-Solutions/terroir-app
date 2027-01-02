import type { ClubAccess, ClubAction, ClubCard, ClubPlace } from "@/domains/pilot/clubs/port";

/** Clubs in plain words, and where their pages are. */

/** With `text` it searches. */
export const CLUBS_HOME = "/pilot/clubs";
/** Without an `id` it starts a new club. */
export const CLUB_PAGE = "/pilot/clubs/club";
export const clubHref = (clubId: string, show?: "edit" | "people") => `${CLUB_PAGE}?id=${clubId}${show ? `&show=${show}` : ""}`;
/** The chat of everybody who is in the club. */
export const roomHref = (clubId: string) => `/pilot/inbox/chat?club=${clubId}`;

export const ACCESS_WORDS: Record<ClubAccess, string> = { public: "Open to everyone", request: "Ask to join", private: "Private" };
export const membersWords = (members: number) => (members === 1 ? "1 member" : `${members.toLocaleString("en-US")} members`);
/** "Porto · Ask to join · 12 members". */
export const aboutCard = ({ area, access, closed, members }: Pick<ClubCard, "area" | "access" | "closed" | "members">) =>
  [area, closed ? "Closed" : ACCESS_WORDS[access], membersWords(members)].filter(Boolean).join(" · ");

export const PLACE_WORDS: Record<Exclude<ClubPlace, "none">, string> = {
  asked: "You asked to join", invited: "You’re invited", member: "You’re a member", organiser: "You run this club",
};
/** How a person gets out, by where they stand: the button, and the question before what can't be undone. */
export const LEAVE_WORDS: Record<Exclude<ClubPlace, "none">, { press: string; ask: string; yes: string; no: string; done: string }> = {
  asked: { press: "Take back your request", ask: "Take back your request?", yes: "Take it back", no: "Keep it", done: "You took back your request." },
  invited: { press: "Say no", ask: "Say no to the invite?", yes: "Say no", no: "Keep the invite", done: "You said no to the invite." },
  member: { press: "Leave the club", ask: "Leave the club?", yes: "Leave", no: "Stay", done: "You left the club." },
  organiser: { press: "Leave the club", ask: "Leave the club?", yes: "Leave", no: "Stay", done: "You left the club." },
};

/** A person's own place on their list, what waits for their yes, and for an organiser how many people wait. */
export function mineNote({ place, waiting, can }: { place: Exclude<ClubPlace, "none">; waiting: number | null; can: readonly ClubAction[] }) {
  const more = can.includes("take_role") ? "You’re asked to run it too" : waiting ? (waiting === 1 ? "1 person asks to join" : `${waiting.toLocaleString("en-US")} people ask to join`) : null;
  return [PLACE_WORDS[place], more].filter(Boolean).join(" · ");
}

/** What it takes to come back, for somebody who is about to leave. Nobody can promise it: the club may change, and so may their account. */
export const BACK_WORDS: Record<ClubAccess | "hidden", string> = {
  public: "The club is open to everyone right now, but that can change.",
  request: "To come back, you have to ask again, and an organiser says yes or no.",
  private: "You won’t see it any more. To come back, you need a new invite.",
  hidden: "You may not be able to come back, even when the club is up again.",
};
/** For who is in the club. The chat begins anew for somebody who comes back, and no page leads them to an older message, also to report it. */
export const CHAT_GONE = "You won’t find what was written in the club’s chat any more, even if you come back.";
export const CHAT_FIRST = "What you wrote there stays. If a message there should be reported or deleted, do that first.";
/** For a no to an invite of a club that isn't private. Somebody who was put out before can't come in without one, and isn't told so. */
export const NEW_INVITE = "You may need a new invite to come in later.";

/** What closing means. While a moderator has the club down, nobody reads it. */
export const CLOSE_WORDS = {
  open: "Nobody can join, change the club or write in its chat any more, and it can’t be opened again. Its members can still read it.",
  hidden: "Nobody can join, change the club or write in its chat any more, and it can’t be opened again.",
} as const;
