import type { SeeFacts } from "@/domains/pilot/safety/port";
import type { ClubAccess, ClubAction, ClubPlace, PersonAction } from "./port";

/** The club rules as plain functions. The database applies the same ones, and the fake calls these. */

/** What the club itself says. `hidden`: a moderator hid it. */
export type ClubFacts = { access: ClubAccess; closed: boolean; hidden: boolean };
/**
 * Where one person stands in a club. `removed`: an organiser took them out, and only an organiser's invite can get them back in.
 * `organiserSince` is null for anyone who doesn't run the club. `offered`: a member who was asked to run it too and hasn't answered.
 */
export type Standing = { place: ClubPlace | "removed"; organiserSince: string | null; offered: boolean };

export const isIn = (place: Standing["place"]): boolean => place === "member" || place === "organiser";

/**
 * The club's own rule for `can_see`. Everyone may open a club that isn't private, signed out too, also when they were removed
 * or a block stands between them and an organiser. A private club opens for those who are in it or invited, a closed one only
 * for those who were in it when it closed.
 */
export function canSeeClub(club: ClubFacts, viewer: SeeFacts["viewer"], place: Standing["place"]): boolean {
  if (club.hidden) return false;
  if (!club.closed && club.access !== "private") return true;
  return viewer === "member" && (isIn(place) || (place === "invited" && !club.closed));
}

/** How long the database keeps that a place ended, and so how long somebody can still report a club after another person ended theirs. */
export const CLUB_REPORT_DAYS = 30;
/** For how long after somebody's no a new invite, or a new offer of the role, from the same club gives them no notice. */
export const CLUB_ASK_AGAIN_DAYS = 7;
/**
 * Who may report the club: whoever can see it, and for a while whoever could until somebody else ended that. Otherwise a person could
 * write abuse, show it to somebody, and shut them out before they report it. `daysSinceShutOut` is null when nobody did.
 */
export function canReportClub(club: ClubFacts, viewer: SeeFacts["viewer"], place: Standing["place"], daysSinceShutOut: number | null): boolean {
  if (viewer !== "member" || club.hidden) return false;
  return canSeeClub(club, viewer, place) || (daysSinceShutOut !== null && daysSinceShutOut < CLUB_REPORT_DAYS);
}

/** Of two organisers the one who took the role first stands above the other, so nobody can be put out by a person they let in. */
export function standsAbove(one: Standing, other: Standing): boolean {
  return one.organiserSince !== null && (other.organiserSince === null || one.organiserSince < other.organiserSince);
}

/**
 * Two texts match when the one holds the other after this: small letters without accents. The database does it with `fold_text`
 * (0215), which also finds wines and keeps the marks of some scripts. Marks alone fold to nothing, and nothing finds nothing.
 */
export const foldClubText = (text: string): string => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/ß/gu, "ss").replace(/œ/gu, "oe").replace(/æ/gu, "ae").replace(/ø/gu, "o").replace(/ł/gu, "l");

/**
 * What a member can do in a club, in the order a page shows it. `apart`: a block stands between them and an organiser. Someone who
 * was removed or is apart gets no action, and nothing says which of the two it is. In a club that a moderator hid, a person can only
 * take something back.
 */
export function clubActions(club: ClubFacts, me: Standing, { apart, onlyOrganiser, first }: { apart: boolean; onlyOrganiser: boolean; first: boolean }): ClubAction[] {
  const { place } = me;
  const open = !club.closed && !club.hidden, enters = open && !apart, runs = place === "organiser";
  const can: Record<ClubAction, boolean> = {
    join: enters && (place === "invited" || (club.access === "public" && (place === "none" || place === "asked"))),
    ask: enters && club.access === "request" && place === "none",
    take_role: open && place === "member" && me.offered,
    refuse_role: !club.closed && place === "member" && me.offered,
    edit: open && runs,
    invite: open && runs,
    close: !club.closed && runs && first,
    leave: place !== "none" && place !== "removed" && (club.closed || !onlyOrganiser),
  };
  return (Object.keys(can) as ClubAction[]).filter((action) => can[action]);
}

/** What an organiser can do about one person on the club's lists. Nobody else can do any of it, and nothing in a closed club. */
export function personActions(club: ClubFacts, me: Standing, them: Standing, { isMe, onlyOrganiser }: { isMe: boolean; onlyOrganiser: boolean }): PersonAction[] {
  if (club.closed || me.place !== "organiser") return [];
  const below = !isMe && standsAbove(me, them);
  const can: Record<PersonAction, boolean> = {
    admit: ["none", "asked", "removed"].includes(them.place),
    make_organiser: them.place === "member" && !them.offered,
    make_member: them.offered || (them.place === "organiser" && (isMe ? !onlyOrganiser : below)),
    remove: ["asked", "invited", "member", "organiser"].includes(them.place) && below,
  };
  return (Object.keys(can) as PersonAction[]).filter((action) => can[action]);
}
