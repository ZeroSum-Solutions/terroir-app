import { z } from "zod";

import { attachedPhotosSchema, MEDIA_REFUSALS, shownPhotosSchema } from "@/domains/pilot/media/port";
import { displayNameSchema, memberIdSchema, NAME_FORBIDDEN, PEOPLE_REFUSALS, personSchema } from "@/domains/pilot/people/port";
import { hasLoneSurrogate } from "@/domains/pilot/receiving/text-rules";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { SETUP_REFUSALS } from "@/domains/setup/onboarding-contract";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

/**
 * Clubs port, lane L12: clubs and who is in them. It is also the request to lane S for the migration `clubs`. Tastings, their
 * seats, wines and notes are a second part of this port, for `club_events`. `./rules` holds the decisions as plain functions.
 * What the database must hold and do beyond the types here:
 *
 * Places. One row for a person and a club: asked, invited, member or organiser, and since when. No row is `none`. A row holds
 *   the member id. `since` starts again when somebody asks, is invited or gets in. A change of role keeps it: the role has its
 *   own time, always later than that of every other organiser of the club. A member's row also holds when they last said no to
 *   an offer of the role, so that goes with the place. Whoever starts a club is its first organiser.
 * Removals. Somebody who was put out or whose request was turned down is out for good. That is a fact of its own beside the
 *   place, for the actor, with the member id it was made for: closing a profile and joining Terroir again does not undo it, and
 *   nothing says that the new id is the same person. An organiser can invite them again. Only their yes ends the removal, so
 *   when that invite ends in any other way it still stands. Nobody is told that they were removed. Whoever leaves just before
 *   an organiser puts them out is removed all the same (`remove_person`), and the removal says that the place had already
 *   ended, whoever ended it.
 * Endings. For 30 days (`CLUB_REPORT_DAYS`) the database keeps each place that ended: whose, under which member id, which
 *   place, its `since`, when it ended, and whether the person ended it or somebody else did. An invite that did nothing because
 *   of a block isn't kept, and a place that ended with its profile was ended by neither. The person's own way in marks theirs,
 *   an invite or a request doesn't. Four things read the ones without a mark: Reports, `is_party`, Notices and `remove_person`.
 *   A marked one counts for none of them. It stays its 30 days for Inbox alone, which reads both kinds: whoever comes back can
 *   still report what was written in the club's room before. Nothing else shows an ending.
 * Organisers. All have the same rights, but only the one who took the role first can close the club, and only an earlier one
 *   can take the role from a later one or put them out (`standsAbove`). So nobody loses a club to somebody they let in. The
 *   club's page names organisers to every member of Terroir, so nobody gets the role without a yes of their own.
 * Blocks. A block between an organiser and somebody who is in, asked or invited ends that other person's place in the same
 *   transaction, whoever made the block. Between two organisers it ends the later one's. One that a suspended organiser makes
 *   with somebody who is in ends their own place instead, while another organiser could run the club, or a block would do what
 *   Suspended forbids. While it stands that person can't join or ask, and an unblock brings no place back. So nobody hears
 *   through a club from a person they blocked. The refusal is CLUBS_UNAVAILABLE, as for somebody who was removed, and the page
 *   doesn't say that the reader's own block is the reason: somebody could block back to find out who runs the club. Another
 *   organiser who invites that person gets the same answer as for anybody else, or they would learn of the block. The invite
 *   waits on the organisers' list and does nothing while the block stands. For the organiser who has the block there is no such
 *   row: the list leaves it out, and every command answers as if it weren't there. Two ordinary members who blocked each other
 *   both stay, and are left out of each other's lists. The numbers count everybody. A person can work out a block from that,
 *   and an organiser from a removed person who isn't on the list, which is accepted, as in `safety/rules.ts`. Safety's block
 *   sheet says for everybody, once clubs are open: "If one of you runs a club that the other is in, one of you loses that
 *   place, and undoing the block doesn't bring it back." For a reader who is suspended it adds: "While you're suspended,
 *   blocking somebody who is in a club you run takes you out of it, if someone else can run it."
 * `club_place(actor, club)` answers where a person stands, and since when: a place above, `removed` or `none`. Every function
 *   here asks it on every call. While a block stands between the person and an organiser (for an organiser: an earlier one) no
 *   place counts, so a row that should be gone opens nothing.
 * Room. Each club gets one room in Inbox, and `inbox/port.ts` says how. If that isn't on main when `clubs` is built, `clubs`
 *   leaves the room out, as `producer_pages` left out its chats, and a later migration gives one to every club there is.
 *   `club_place` is a place, not a permission: the room opens for somebody who is in (`isIn`) while `can_see` says yes to the
 *   club, so never for somebody who asked or was invited, nor while a moderator hides the club. What can be read and written
 *   there, also in a closed club, is for Inbox's port.
 * Leaving Terroir. Whenever a profile closes, on whatever path, all places of that person end and their removals stay. A club
 *   that loses its last organiser that way closes. One whose account is turned off still counts for this, because closing can't
 *   be undone. Withdrawn consent and a suspension change no place.
 * An account that is turned off keeps its places, and they count again once it is turned on. Until then `people` and
 *   `organisers` leave the person out, and they are no organiser for CLUBS_LAST_ORGANISER or for who may close the club, and
 *   nobody can let them in or offer them the role: those commands answer as if they had no place.
 * Closing. It can't be undone. Requests, invites and offers of the role end, nobody can join or change anything, and those who
 *   are in can still read it and leave. A club is never deleted: a closed one can still be reported, hidden and restored.
 * Access. A club that turns private ends its waiting requests. Any other change answers none. A private club can't open up
 *   (CLUBS_STAYS_PRIVATE) while anybody else is in it whose place, or for an organiser whose role, began after it last turned
 *   private. A club that starts as a private one turned private just before its first organiser's place began. They were
 *   promised that nobody else is told.
 * Seeing. `can_see` for `club` is `canSeeClub`. A club belongs to no one person (`SHARED_KINDS`), so a mute, a withdrawn
 *   consent and a block don't hide it, apart from the places that a block ends.
 * Reports. `could_open` for `club` is `canReportClub`. Its days count from the last time somebody else ended the person's place
 *   as invited, member or organiser: by a block between them, whoever made it, by putting them out, by taking the invite back
 *   or by closing the club. A place that didn't count at that moment, because a block stood already, starts nothing. The right
 *   goes when they are in again or close their profile. `item_facts` gives the name, the area and `about`, the photos as a
 *   report keeps them (`item_photos_for_report`), and as the author whoever last changed one of these. It is shared and never
 *   deleted. `is_party` is also everybody who is in the club or was in it in those 30 days, beside the writers that Safety
 *   counts, so nobody leaves a club to judge a report about it.
 * Order. A command asks for an open profile (`writer_profile`), finds a replay, and takes its locks. Only then one in
 *   `CLUBS_ADDING` asks `assert_can_act(actor, action, 'club')`, once: it locks the person, and a moderator's decision takes
 *   the pair before that. So an answer of `unchanged` uses the allowance too. The others take something back or say no: only an
 *   open profile is asked, never age, consent or rate, and they go by the caller's place alone, also in a club that a moderator
 *   hid. Next comes CLUBS_NOT_FOUND for a club the caller can't see, then CLUBS_NOT_ORGANISER. What is already so is
 *   `unchanged`, before any other refusal but CLUBS_STALE.
 * Suspended. A suspended organiser can't put out somebody who is in, take the role from somebody else, or close a club that
 *   another organiser could run (SAFETY_SUSPENDED). They can still leave, give up the role, say no to a request, take an invite
 *   or an offer back, and close a club that only they run, because that is their way out.
 * Locks. After the account's own lock every command holds its caller's open profile (`hold_profile`), and one that names
 *   somebody else takes Safety's lock on the pair, which holds that person's account and profile (`lock_pair`). Then a command
 *   locks the club as a report and a decision do (`lock_item`), and only then reads places and blocks, in a new statement. A
 *   block, after its lock on the pair, locks every club in which either of the two has a place, in order of id, and only then
 *   looks for places to end. A closing profile does the same for that person's clubs once the profile row has changed. So a
 *   place and a block that land together can't miss each other. Photos come last, as in `attach_media`. A closing profile locks
 *   them in `member_profiles_end_posts_trg`, so the trigger that ends its places has a name before that one.
 * Notices, by Inbox's `notify`, one to each person, in order of member id and last in the transaction. If `clubs` lands before
 *   `notify` it gives none, and the migration that brings `notify` adds them here. They name the club and never who acted.
 *   `club_invited` is by the organiser who invites, `club_role` (an offer of the role) by the one who offers, and `club_asked`,
 *   to each organiser whose account isn't turned off, by the person who asks, so that blocks and mutes hold. Those three go
 *   again (`forget_notice`) once the invite, the offer or the request ends, however it ends, also when the club closes with its
 *   last organiser's profile. A block and a closing profile forget them after all other triggers on that row, because Inbox's
 *   lock is the last one. Within 7 days (`CLUB_ASK_AGAIN_DAYS`) of a person's own no to an invite or to an offer, a new one
 *   from the same club gives no notice. It stands all the same, and shows in `mine` or on the club's page. `club_let_in`, for
 *   somebody who asked, is by nobody. Being removed, turned down or losing the role gives none.
 * Functions. A command or a query is its JSON as below, after parsing. To `authenticated`, who is read from the token:
 *   write_club(p_operation_key uuid, p_command jsonb) and read_clubs(p_query jsonb). To `service_role` alone:
 *   public_clubs(p_query jsonb) for `club` and `clubs`, after the server's age check, for a visitor and for an account that has
 *   not joined or is turned off. The migration also adds the switch `club`, off, the allowances below, and `club` to the four
 *   functions that know each kind: `item_facts`, `can_see`, `could_open` and `is_party`.
 */
export { CLUB_ASK_AGAIN_DAYS, CLUB_REPORT_DAYS, canReportClub, canSeeClub, clubActions, foldClubText, isIn, personActions, standsAbove } from "./rules";
export type { ClubFacts, Standing } from "./rules";

const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Always UTC, always microseconds, as in `people/port.ts`. */
const at = z.iso.datetime({ precision: 6 });
const count = z.number().int().min(0).max(1_000_000_000);
const rowVersion = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
/** A few paragraphs. Line breaks (U+000A) are fine. Other control characters and broken text are refused, here and again in the database. */
const paragraphs = (max: number) => z.string().trim().min(1).max(max)
  .refine((text) => !hasLoneSurrogate(text) && !/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(text));
const line = (max: number) => z.string().trim().min(1).max(max).refine((text) => !hasLoneSurrogate(text) && !NAME_FORBIDDEN.test(text));

/**
 * Who may open the club, and how a person gets in.
 *   public    everyone opens it, signed out too. Any member of Terroir joins at once.
 *   request   everyone opens it. An organiser says yes to each person.
 *   private   only those who are in it or invited open it. Nobody else is told that it exists.
 * An invite works for all three.
 */
export const CLUB_ACCESS = ["public", "request", "private"] as const;
export const clubAccessSchema = z.enum(CLUB_ACCESS);
export type ClubAccess = z.infer<typeof clubAccessSchema>;

export const clubPlaceSchema = z.enum(["none", "asked", "invited", "member", "organiser"]);
/** What a person is told about their own place. `none` also for someone who was removed. */
export type ClubPlace = z.infer<typeof clubPlaceSchema>;
export const clubActionSchema = z.enum(["join", "ask", "take_role", "refuse_role", "edit", "invite", "close", "leave"]);
export type ClubAction = z.infer<typeof clubActionSchema>;
export const personActionSchema = z.enum(["admit", "make_organiser", "make_member", "remove"]);
export type PersonAction = z.infer<typeof personActionSchema>;

/** One more is CLUBS_ORGANISERS_FULL. An organiser whose account is turned off counts here, because they may come back. */
export const CLUB_ORGANISERS_MAX = 10;
export const CLUB_ABOUT_MAX = 1000;
export const CLUB_AREA_MAX = 80;
/** The rows this migration adds to `write_allowances`: how often one person may do a thing in a rolling hour. `club`: start or change one. */
export const CLUBS_HOURLY_ALLOWANCES = { club: 20, join_club: 30, admit_to_club: 60 } as const;

/* ---------------------------------------------------------------- Commands: the body of POST /api/pilot/clubs */

/** A club's name goes by the rules for a person's name, or it could pass for one of our own labels. `area` is a town or a region, never an address. */
const details = {
  name: displayNameSchema, about: paragraphs(CLUB_ABOUT_MAX).nullable(), area: line(CLUB_AREA_MAX).nullable(), access: clubAccessSchema,
  /** Left out: the photos stay as they are. */
  photos: attachedPhotosSchema.optional(),
};
const club = { clubId: id };
const person = { ...club, memberId: memberIdSchema };

export const clubsCommandSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("start_club"), ...details }),
  /**
   * An organiser changes the club. `expectedVersion` is the one they opened, otherwise CLUBS_STALE. Saving and closing make a
   * new version. People who come and go don't.
   */
  z.strictObject({ kind: z.literal("save_club"), ...club, expectedVersion: rowVersion, ...details }),
  z.strictObject({ kind: z.literal("close_club"), ...club }),
  /**
   * "I want in", whatever the club asks for: an invited person and anyone in a public club is a member at once, and in a
   * `request` club this asks. Asking twice changes nothing.
   */
  z.strictObject({ kind: z.literal("join_club"), ...club }),
  /**
   * "I want out": leaves, takes back a request or turns down an invite. With no place it changes nothing and answers the same
   * for any id, real or not. The only organiser of an open club gets CLUBS_LAST_ORGANISER.
   */
  z.strictObject({ kind: z.literal("leave_club"), ...club }),
  /**
   * An organiser says yes to one person. Someone who asked is a member at once. Anyone else is invited, someone who was removed
   * too, and says yes or no themselves. To invite, the caller must be able to open that person's page (`full` or `name_only` in
   * `people/port.ts`), otherwise CLUBS_PERSON_NOT_FOUND. A profile that is on `only_me` can still be invited under the member
   * id that this club removed, or a slip of the finger couldn't be put right. Not when their place had already ended before the
   * removal, whoever ended it. The answer goes by the member id alone: when a person came back under a new one, nothing says
   * so. `from` is the place that the screen showed: with `asked`, somebody who took their request back meanwhile is
   * CLUBS_PERSON_MOVED and not invited.
   */
  z.strictObject({ kind: z.literal("admit_person"), ...person, from: z.enum(["none", "asked"]) }),
  /**
   * An organiser puts a member out, turns down a request or takes back an invite. The first two are a removal. `from` is the
   * place that the screen showed. If the person has another one now, the answer is CLUBS_PERSON_MOVED, so that nobody is put
   * out by a press on "take the invite back". Without a place it is `unchanged`, and says no more: if that member id had a
   * place other than `invited` that ended in the last 30 days, the person is removed all the same, unless the organiser is
   * suspended or the person has a place again under another id. `from: "invited"` never removes anybody.
   */
  z.strictObject({ kind: z.literal("remove_person"), ...person, from: clubPlaceSchema.exclude(["none"]) }),
  /**
   * On somebody else, `organiser` offers a member the role and `member` takes the offer or the role back. On oneself,
   * `organiser` says yes to an offer and `member` says no to it or gives the role up. A block shows only at the yes: while one
   * stands between that person and anyone who is in, asked or invited (an invite that does nothing counts as none), it is
   * CLUBS_UNAVAILABLE, as for an offer that was taken back. An offer to somebody who withdrew consent is CLUBS_UNAVAILABLE too.
   */
  z.strictObject({ kind: z.literal("set_role"), ...person, role: z.enum(["organiser", "member"]) }),
]);
export type ClubsCommand = z.infer<typeof clubsCommandSchema>;
export type ClubsCommandKind = ClubsCommand["kind"];
/** The commands that add or show something, and the allowance each uses. A `set_role` to `member` is no such command. */
export const CLUBS_ADDING = {
  start_club: "club", save_club: "club", join_club: "join_club", admit_person: "admit_to_club", set_role: "admit_to_club",
} as const satisfies Partial<Record<ClubsCommandKind, keyof typeof CLUBS_HOURLY_ALLOWANCES>>;

/** What a screen sends. `accountId` is the account whose page it is: it can only stop the command (ACCOUNT_CHANGED), never choose whose it is. */
export const clubsRequestSchema = z.strictObject({ version: z.literal(1), accountId: id, operationKey: id, command: clubsCommandSchema });
export type ClubsRequest = z.infer<typeof clubsRequestSchema>;

/** The same key with the same command gives the first answer again with `replayed: true`. With another command it is CLUBS_KEY_CONFLICT. */
const answered = { version: z.literal(1), operationKey: id, replayed: z.boolean(), outcome: z.enum(["done", "unchanged"]), ...club };
export const clubsResultSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...answered, kind: z.enum(["start_club", "save_club"]), clubVersion: rowVersion }),
  z.strictObject({ ...answered, kind: z.literal("close_club") }),
  /** `place`: where the caller stands now. */
  z.strictObject({ ...answered, kind: z.enum(["join_club", "leave_club"]), place: clubPlaceSchema }),
  /** `place`: where that person stands now. `none` for someone who was removed, `member` for someone who was offered the role. */
  z.strictObject({ ...answered, kind: z.enum(["admit_person", "remove_person", "set_role"]), memberId: memberIdSchema, place: clubPlaceSchema }),
]);
export type ClubsResult = z.infer<typeof clubsResultSchema>;

/** Whether an answer proves that this request was carried out. Any other answer leaves the outcome unknown. */
export function matchesClubsResult({ operationKey, command }: ClubsRequest, result: ClubsResult): boolean {
  if (result.operationKey !== operationKey || result.kind !== command.kind) return false;
  if ("clubId" in command && result.clubId !== command.clubId) return false;
  return !("memberId" in command) || ("memberId" in result && result.memberId === command.memberId);
}

/* ---------------------------------------------------------------- Reads: the query of GET /api/pilot/clubs */

/** 50 rows a page. `next` is opaque: send it back as `after`. A row that came or went in between makes a page lose or repeat nothing else. */
const pageOf = <T extends z.ZodType>(row: T) => z.strictObject({ rows: z.array(row).max(50), next: z.string().min(1).max(200).nullable() });
const after = z.string().min(1).max(200).optional();
/** `%` and `_` are ordinary characters here. */
export const clubsFindTextSchema = z.string().trim().min(2).max(CLUB_AREA_MAX).refine((text) => !hasLoneSurrogate(text) && !NAME_FORBIDDEN.test(text));

export const CLUB_LISTS = ["members", "asked", "invited", "removed"] as const;
export const clubsQuerySchema = z.discriminatedUnion("view", [
  z.strictObject({ view: z.literal("club"), clubId: id }),
  /**
   * The clubs that aren't private, newest first. With `text`: those whose name or area holds it, both after `foldClubText`. The
   * database uses `fold_text`, which keeps the marks of some scripts.
   */
  z.strictObject({ view: z.literal("clubs"), text: clubsFindTextSchema.optional(), after }),
  /** The reader's own places, latest first. */
  z.strictObject({ view: z.literal("mine"), after }),
  /**
   * Longest in, or longest waiting, first. `members` holds organisers too and is for those who are in. The others are for
   * organisers. With `memberId`: that person's row, or none when the list leaves them out for any reason.
   */
  z.strictObject({ view: z.literal("people"), clubId: id, list: z.enum(CLUB_LISTS), memberId: memberIdSchema.optional(), after }),
]);
export type ClubsQuery = z.infer<typeof clubsQuerySchema>;

/** What was stored. A read checks its shape and never refuses its words, so one odd row can't close a page. */
const stored = { clubId: id, name: z.string().min(1), area: z.string().nullable(), access: clubAccessSchema, closed: z.boolean(), members: count };
/** `photo` is the first one that the reader may load. */
export const clubCardSchema = z.strictObject({ ...stored, photo: shownPhotosSchema.element.nullable() });
export type ClubCard = z.infer<typeof clubCardSchema>;

/**
 * Every read, by the `view` the route takes. `club` and `clubs` are open to a visitor, and to an account that has not joined or
 * is turned off: `public_clubs` answers those, with no person in it and no private or closed club. `read_clubs` raises
 * SETUP_ACTOR_DISABLED, PEOPLE_NOT_JOINED and then PEOPLE_AGE_NEEDED, and never answers as for a visitor. Only `mine` doesn't ask
 * for the age answer. Whoever can see the club but isn't in it gets CLUBS_NOT_MEMBER from `people`.
 */
export const CLUBS_VIEWS = {
  club: z.strictObject({
    ...stored, about: z.string().nullable(), photos: shownPhotosSchema, clubVersion: rowVersion,
    /** Longest in the role first. Null where `me` is, and for somebody who was removed or has a block with an organiser alike. */
    organisers: z.array(personSchema).max(CLUB_ORGANISERS_MAX).nullable(),
    /**
     * Null for a visitor, and for an account that has not joined or is turned off. `memberId` is the reader's own, to know their
     * row in `people`. `can` is `clubActions`: what they can do here now, apart from a refusal of `assert_can_act` or for being
     * suspended. A yes to the role can still be CLUBS_UNAVAILABLE or CLUBS_ORGANISERS_FULL.
     */
    me: z.strictObject({ memberId: memberIdSchema, place: clubPlaceSchema, since: at.nullable(), can: z.array(clubActionSchema) })
      .refine(({ place, since }) => (place === "none") === (since === null)).nullable(),
  }),
  clubs: pageOf(clubCardSchema),
  /**
   * `club` is null while a moderator hides it: the person can still leave, or close it if they took the role first. `can` as
   * above. `waiting` is how many rows `asked` has for this reader now, so 0 while the club is hidden, and null for one who
   * isn't an organiser.
   */
  mine: pageOf(z.strictObject({
    clubId: id, club: clubCardSchema.nullable(), place: clubPlaceSchema.exclude(["none"]), since: at, can: z.array(clubActionSchema), waiting: count.nullable(),
  })),
  /**
   * Leaves out anyone who is blocked either way. `removed` leaves out those who are invited again too, whose account is turned
   * off or closed, or who withdrew consent, and `place` is `none` there. In `invited` and `removed` somebody whose page the
   * reader can't open now is `hidden`: a list that an organiser fills shows nothing that the person closed since. Such a person
   * isn't in `removed` at all if their place had already ended before the removal. `can` is `personActions`, and empty for a
   * reader who isn't an organiser. A yes in it can still be refused: CLUBS_ORGANISERS_FULL, or CLUBS_UNAVAILABLE for somebody
   * who withdrew consent. `offered`: this member was offered the role. Always false for a reader who isn't an organiser.
   */
  people: pageOf(z.strictObject({ person: personSchema, place: clubPlaceSchema, since: at, offered: z.boolean(), can: z.array(personActionSchema) })),
} as const;
export type ClubsView = keyof typeof CLUBS_VIEWS;
export type ClubsRead<V extends ClubsView> = z.infer<(typeof CLUBS_VIEWS)[V]>;
/** A read as the route answers it. `accountId` is who is signed in, joined or not, and null for a visitor. */
export const clubsViewAnswerSchema = <V extends ClubsView>(view: V) =>
  z.strictObject({ version: z.literal(1), accountId: id.nullable(), view: z.literal(view), body: CLUBS_VIEWS[view] });

/* ---------------------------------------------------------------- Refusals */

/** Every refusal, with the status and the plain message a route answers. The database raises the code. */
export const CLUBS_REFUSALS = {
  SETUP_AUTH_REQUIRED: SETUP_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: SAFETY_REFUSALS.SETUP_ACTOR_DISABLED,
  [ACCOUNT_CHANGED]: SAFETY_REFUSALS[ACCOUNT_CHANGED],
  /** From `assert_can_act`, in its order. */
  PEOPLE_NOT_JOINED: PEOPLE_REFUSALS.PEOPLE_NOT_JOINED,
  PEOPLE_AGE_NEEDED: PEOPLE_REFUSALS.PEOPLE_AGE_NEEDED,
  PEOPLE_CONSENT_NEEDED: PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED,
  SAFETY_SUSPENDED: SAFETY_REFUSALS.SAFETY_SUSPENDED,
  SAFETY_NOT_OPEN: SAFETY_REFUSALS.SAFETY_NOT_OPEN,
  SAFETY_SLOW_DOWN: SAFETY_REFUSALS.SAFETY_SLOW_DOWN,
  /** From `attach_media`. */
  MEDIA_NOT_FOUND: MEDIA_REFUSALS.MEDIA_NOT_FOUND,
  MEDIA_ITEM_FULL: MEDIA_REFUSALS.MEDIA_ITEM_FULL,
  CLUBS_REQUEST_INVALID: { status: 400, message: "Something in this request isn't right. Nothing was saved." },
  CLUBS_KEY_CONFLICT: { status: 409, message: "This request was already used for something else. Nothing new was saved." },
  /** One answer for missing, private, hidden and closed. */
  CLUBS_NOT_FOUND: { status: 404, message: "We can't find that club. It may be private, closed or taken down." },
  CLUBS_PERSON_NOT_FOUND: { status: 404, message: "We can't find that person." },
  CLUBS_NOT_MEMBER: { status: 403, message: "Only members of this club can see that." },
  CLUBS_NOT_ORGANISER: { status: 403, message: "Only an organiser of this club can do that." },
  CLUBS_STALE: { status: 409, message: "This club changed after you opened it. Nothing you entered was saved." },
  CLUBS_PERSON_MOVED: { status: 409, message: "This person's place in the club changed after you opened the list. Nothing was saved." },
  CLUBS_STAYS_PRIVATE: { status: 409, message: "People joined this club because it's private, so it can't be opened up. Start a new club instead." },
  CLUBS_LAST_ORGANISER: { status: 409, message: "You're the only organiser. Make someone else an organiser first, or close the club." },
  CLUBS_ORGANISERS_FULL: { status: 409, message: `A club can have up to ${CLUB_ORGANISERS_MAX} organisers. Nothing was saved.` },
  /** One answer for a closed club, somebody who was removed, a block, and an action that `personActions` leaves out. It never says which. */
  CLUBS_UNAVAILABLE: { status: 409, message: "You can't do that in this club. Nothing was saved." },
} as const satisfies Record<string, { status: number; message: string }>;
export type ClubsRefusalCode = keyof typeof CLUBS_REFUSALS;
export function isClubsRefusal(code: string): code is ClubsRefusalCode {
  return Object.hasOwn(CLUBS_REFUSALS, code);
}

/* ---------------------------------------------------------------- What the fake and the real adapter both provide */

export type ClubsAnswer<T> = { ok: true; value: T } | { ok: false; refusal: ClubsRefusalCode };

/**
 * One reader's way in, signed in or a visitor whose age the server checked. The session says who it is: no method takes an actor.
 * A fault that is not a refusal is thrown.
 */
export interface ClubsPort {
  run(request: ClubsRequest): Promise<ClubsAnswer<ClubsResult>>;
  read<Q extends ClubsQuery>(query: Q): Promise<ClubsAnswer<ClubsRead<Q["view"]>>>;
}
