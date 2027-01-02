import { z } from "zod";

import { pageMarkSchema } from "@/domains/pilot/page-mark";
import { hasLoneSurrogate } from "@/domains/pilot/receiving/text-rules";
import { SETUP_REFUSALS } from "@/domains/setup/onboarding-contract";
import { ACCOUNT_CHANGED, NEW_PASSWORD_MAX_BYTES, NEW_PASSWORD_MIN } from "@/lib/pilot/account-contract";

/**
 * People port: joining, age, consent, profiles and who follows whom. It is the schema request for the People migrations
 * (from 0198) and for the `follows` part of the safety migration. The database checks everything here again. Section 2 of
 * the consumer build plan holds the rules for every table and function; this file adds only what is special to people.
 *
 * THREE FACTS THAT ARE NEVER THE SAME THING
 *   marked   the server made this account for a member: `app_metadata[MEMBER_MARK] = true`, which a person can't edit.
 *            Nobody has proved its email, so it gets no restaurant, can't create one (SETUP_DENIED) and can't be given
 *            one: `pilot_team_set_access` answers TEAM_ACCOUNT_UNAVAILABLE for it. Unmarked accounts do not change.
 *   joined   the account's actor has an open row in `member_profiles`. A restaurant account can join too. It is not
 *            marked, and keeps its restaurant.
 *   ready    joined, and the profile's latest age confirmation and latest consent count under today's versions. Every
 *            write of shared content needs it: `assert_can_act` (safety) refuses with PEOPLE_NOT_JOINED, PEOPLE_AGE_NEEDED
 *            or PEOPLE_CONSENT_NEEDED, in that order, before its own checks. Lanes that share content reuse these three.
 *
 * PEOPLE FUNCTIONS. To `authenticated`, who is read from the verified token and never from an argument. Each returns its
 * answer schema below exactly, `accountId` included. `open_member_signup` and `close_membership` (`delete_account`) differ.
 *   join_terroir (join), confirm_member_age (confirm_age), save_member_profile (save_profile), set_member_consent
 *   (set_consent), close_membership (delete_account), read_my_membership, read_member_profile, find_members,
 *   read_member_records. For the server's own client only: open_member_signup, and public_member_profile (signed out).
 *   Internal, by actor: the standing, which is joined, age confirmed and consent given. `assert_can_act` asks it first, for
 *   any actor. One with no open profile has not joined.
 *   Internal, by member id: one that names a person (`personSchema`), and one that says whether consent is withdrawn: that
 *   profile's latest consent row says no, whatever its version, also when the profile has closed since. `can_see` asks it
 *   of whoever shared the item, and hides it from everyone else while it is true. An old version hides nothing.
 * SAFETY MIGRATION: follow, unfollow, answer_follow, remove_follower and the three lists. It also replaces the People
 *   functions that must know follows, blocks, hidden names, suspension or rate: join_terroir (not while suspended),
 *   save_member_profile, close_membership, read_member_profile, public_member_profile, find_members and the naming one.
 *   Until then a "followers" profile is `name_only` and `relation` is no/no.
 *
 * MAKING AN ACCOUNT. The server calls `open_member_signup(p_account_id uuid)`, and commits it, before Auth makes the account
 * under that id. It adds one row, the id and the time, and returns nothing. The sign-up trigger makes no restaurant for an
 * announced id. It can't ask for the mark, which Auth writes just after it adds the account. So the row is the mark that the
 * database reads, wherever this file says "marked", and nothing deletes it, also when making the account fails. A row without
 * an account gives nobody anything: the server may try that id again, or a new one. An id that already has an account is
 * refused with MEMBER_ACCOUNT_EXISTS, a fault and not an answer for the person.
 *
 * WHICH ID. Content, follows, age and consent rows hold the member id, never the actor id, so a closed profile stays
 * "Former member" when the same account joins again under a new member id. What must outlast a profile, such as a block or
 * a suspension, holds for the actor behind the member id.
 *
 * JOINING. Take the account lock, make every check, then take the grant gate, and only when a grant must be written: it
 * is one lock for all restaurants. In one transaction it makes whatever is missing: the actor, one personal tenant named
 * PERSONAL_WORKSPACE_NAME, one personal grant (label `owner`, `can_service` and `can_manage_collection` on, every other
 * right off), one open profile, one age row, one consent row. An actor with a personal tenant keeps it and its name (the
 * oldest, if it owns more), and its active grant gains the two rights. Never two open profiles. Age and consent only gain rows.
 *
 * KEYS. The same key with the same command gives the first answer again with `replayed: true`. The same key with another
 * command is PEOPLE_KEY_CONFLICT. No password is ever stored or sent to a database function of ours.
 */

export const MEMBER_MARK = "terroir_member";
export const PERSONAL_WORKSPACE_NAME = "My cellar";
/** The only region a row may name while every row is invented. */
export const MEMBER_DATA_REGION = "local-synthetic";
/** One rule for every country until the owner sets a table. The visitor's age screen uses the same rule. */
export const AGE_RULE = { version: "age-1", minimumAge: 21 } as const;
/** What a member agrees to. The text is marked "test build" until the owner supplies the real one. */
export const MEMBER_CONSENT = { purpose: "membership", version: "membership-test-1" } as const;

/**
 * Who may see something. Every lane that shares content uses these words.
 *   everyone   signed-out visitors too      members   joined readers with a current age answer      only_me   the person alone
 *   followers  people whose follow is a "yes". A profile open to everyone or members lets any member become one at once,
 *              and narrowing it later keeps them, so a composer must not promise more.
 */
export const AUDIENCES = ["everyone", "members", "followers", "only_me"] as const;
export const audienceSchema = z.enum(AUDIENCES);
export type Audience = z.infer<typeof audienceSchema>;
/** For a profile only. A post never has a default audience. */
export const NEW_PROFILE_AUDIENCE: Audience = "followers";

const one = z.literal(1);
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Always UTC, always microseconds: `YYYY-MM-DD"T"HH24:MI:SS.US"Z"`. */
const moment = z.iso.datetime({ precision: 6 });
const ruleVersion = z.string().regex(/^[a-z0-9-]{1,40}$/);
const rowVersion = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
/** ISO 3166-1, two capital letters. Only the person reads it back. */
const country = z.string().regex(/^[A-Z]{2}$/);

/**
 * The public id of a member: a random id on the profile, never the actor id. Restaurant screens show actor ids to
 * colleagues, so an actor id here would tell them who a member is. It is the `id` in `/pilot/people?id=`.
 */
export const memberIdSchema = uuid;

export const HANDLE_MIN = 3;
export const HANDLE_MAX = 30;
/** Starts with a letter, then letters, digits and single underscores, and does not end with one. */
export const HANDLE_PATTERN = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
/**
 * Chosen once, stored in small letters, unique. It can't be changed yet, and nobody gets the handle of a closed
 * profile: either would let one person pass for another.
 */
const storedHandle = z.string().min(HANDLE_MIN).max(HANDLE_MAX).regex(HANDLE_PATTERN);
export const handleSchema = z.string().trim().toLowerCase().pipe(storedHandle);
/** Refused with PEOPLE_HANDLE_RESERVED, as is every handle that starts with "terroir". */
export const RESERVED_HANDLES = [
  "about", "account", "admin", "administrator", "anonymous", "api", "app", "collection", "contact", "deleted", "everyone",
  "followers", "former_member", "guest", "help", "hidden", "home", "inbox", "info", "join", "legal", "login", "market",
  "member", "members", "mod", "moderation", "moderator", "name_hidden", "news", "null", "official", "owner", "people",
  "pilot", "privacy", "producer", "producers", "root", "safety", "security", "settings", "staff", "support", "system",
  "team", "terms", "test", "undefined", "unknown", "user", "verified", "wine", "wines", "www",
] as const;
export function isReservedHandle(handle: string): boolean {
  return handle.startsWith("terroir") || (RESERVED_HANDLES as readonly string[]).includes(handle);
}

export const FORMER_MEMBER = "Former member";
export const NAME_HIDDEN = "Name hidden";
export const DISPLAY_NAME_MAX = 60;
/** Control characters, line separators, blank letters and marks that turn text round. They hide or fake a name. */
export const NAME_FORBIDDEN =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufeff\uffa0\ufff9-\ufffb]/;
/**
 * Reads as one of our own labels, or fakes a handle. NFKC first, then without any Default_Ignorable_Code_Point (the database
 * has no such class, so it lists the ranges), then the spaces. A name may still hold a joiner: some scripts and emoji need it.
 */
export function isReservedName(name: string): boolean {
  const plain = name.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
  return plain.includes("@") || plain.startsWith("terroir") || plain === FORMER_MEMBER.toLowerCase() || plain === NAME_HIDDEN.toLowerCase();
}
/** Needs a letter or a digit. Trimmed here, so a stray space is not a refusal. The database refuses an untrimmed name. */
export const displayNameSchema = z.string().trim().min(1).max(DISPLAY_NAME_MAX)
  .refine((name) => /[\p{L}\p{Nd}]/u.test(name) && !NAME_FORBIDDEN.test(name) && !hasLoneSurrogate(name) && !isReservedName(name));
/** What the database holds. An answer is checked and never tidied, or a bad row would look right. A name: its length only. */
const named = { memberId: memberIdSchema, handle: storedHandle, displayName: z.string().min(1).max(DISPLAY_NAME_MAX) };
const memberPerson = z.strictObject({ state: z.literal("member"), ...named });

/**
 * How any answer names a person. It travels with content the reader may see, whatever that person's profile audience.
 *   hidden  the person withdrew consent, or a moderator hid the name (safety adds the second). Shown as "Name hidden".
 *   former  the profile is closed, hidden before or not, or the account is gone. No id, so its remarks can't be linked.
 */
export const personSchema = z.discriminatedUnion("state", [
  memberPerson,
  z.strictObject({ state: z.literal("hidden"), memberId: memberIdSchema }),
  z.strictObject({ state: z.literal("former") }),
]);
export type Person = z.infer<typeof personSchema>;

/* ---------------------------------------------------------------- Commands: the body of POST /api/pilot/people */

/**
 * Self-declared. Only a yes is stored, with its rule and country. A no is refused with PEOPLE_AGE_NEEDED, stores nothing and
 * leaves an earlier yes as it was. A birth date is never asked for, sent or stored.
 */
export const ageAnswerSchema = z.strictObject({ oldEnough: z.boolean(), ruleVersion, country });
export const consentAnswerSchema = z.strictObject({ agreed: z.boolean(), version: ruleVersion });
const joinDetails = { handle: handleSchema, displayName: displayNameSchema, age: ageAnswerSchema, consent: consentAnswerSchema };

/** Auth stores no more than 255 characters. */
export const emailSchema = z.string().trim().toLowerCase().max(255).pipe(z.email());
export const newPasswordSchema = z.string().max(1024).refine((password) =>
  [...password].length >= NEW_PASSWORD_MIN && new TextEncoder().encode(password).length <= NEW_PASSWORD_MAX_BYTES);

/**
 * Sent signed out, by the join page. The server checks the form (age, consent and a reserved handle included) and the
 * attempt limit. Then it announces the account id (`open_member_signup`), makes the marked account under that id,
 * joins it in a session that it hands to nobody, and signs nobody in. After the checks the answer never varies: not for an
 * email in use, not for a handle that is taken. A person whose joining did not finish signs in and sends `join`.
 * The answer alone can't hide a used email: whoever then signs in with the password they chose learns it. Only an emailed
 * link closes that, and mail is off until the owner decides. No operation key: sent twice, the second finds the email in use.
 */
export const createAccountSchema = z.strictObject({
  version: one, kind: z.literal("create_account"), email: emailSchema, password: newPasswordSchema, ...joinDetails,
});

/** `accountId` is the account the page shows. It can only stop a write (ACCOUNT_CHANGED), never choose whose it is. */
const signedIn = { version: one, accountId: uuid, operationKey: uuid };
const towards = { ...signedIn, memberId: memberIdSchema };

export const memberCommandSchema = z.discriminatedUnion("kind", [
  /** Checked in this order: already joined, the versions, the two answers, the handle. */
  z.strictObject({ ...signedIn, kind: z.literal("join"), ...joinDetails }),
  /** When the age rule changed after the last answer. */
  z.strictObject({ ...signedIn, kind: z.literal("confirm_age"), age: ageAnswerSchema }),
  /**
   * Others see the name and the audience, so this needs a ready member, and safety adds suspension and rate. Never refused for
   * that: the same name with a narrower audience (later in AUDIENCES), and what is stored already, which answers `unchanged`.
   * No change of audience ends a follow or answers a waiting request. A name hidden by a moderator stays hidden.
   */
  z.strictObject({ ...signedIn, kind: z.literal("save_profile"), expectedVersion: rowVersion, displayName: displayNameSchema, audience: audienceSchema }),
  /**
   * `agreed: false` withdraws, whatever version is named here: PEOPLE_RULES_CHANGED stops only a yes. It stores and answers
   * the version last agreed to. From then on nobody else sees what this person shared (but moderators do, for something
   * reported), and they can share nothing new. They still read, keep bottles, export and delete. Agreeing again brings it
   * all back.
   */
  z.strictObject({ ...signedIn, kind: z.literal("set_consent"), consent: consentAnswerSchema }),
  /**
   * `close_membership` closes the profile. A marked account that never joined may use it too; an unmarked one that never
   * joined gets PEOPLE_NOT_JOINED. The name is wiped, the handle is kept only so that nobody gets it, follows end, and the
   * stored answers of the person's other keys go. In that step every other lane deletes or ends its own part: only messages
   * and shared pages stay, without a name. It answers `{ version, kind, deleteAccount, replayed }`: true for a marked account
   * with no restaurant access. Only then does the server soft-delete the account (0182 turns the actor off; past work may
   * point at the row, so a hard delete can be refused). If that fails, the same command tries again. An account that stays keeps its cellar and grants.
   * Never refused for age, consent or suspension. The server checks the password and passes it to nothing else. Bottles,
   * age and consent rows are kept, for nobody else to read, until the owner decides on retention.
   */
  z.strictObject({ ...signedIn, kind: z.literal("delete_account"), currentPassword: z.string().min(1).max(1024) }),
  /**
   * Follows a profile open to everyone or members at once. One that is "followers" gets a request and waits for a yes, or
   * the setting would protect nothing. A second `follow` while the request waits changes nothing, unless the profile has opened
   * to everyone or members since: then the request becomes a "yes". Anyone whose page answers PEOPLE_NOT_FOUND answers it here.
   * Goes through `assert_can_act`, whose own refusals (suspended, too many) the safety port names.
   */
  z.strictObject({ ...towards, kind: z.literal("follow") }),
  /**
   * Also takes back a request. Like `remove_follower` and a "no", it goes by the follow row alone: neither side's age, consent,
   * audience, rate or suspension refuses it. With no row, these two change nothing and answer the same for any id, real or not.
   */
  z.strictObject({ ...towards, kind: z.literal("unfollow") }),
  /**
   * A "yes" lets that person see more, so it goes through `assert_can_act`, as `follow` does. Either answer needs a request that
   * still waits. With none, or one answered on another device, it changes nothing and is PEOPLE_REQUEST_GONE, for any id.
   */
  z.strictObject({ ...towards, kind: z.literal("answer_follow"), accept: z.boolean() }),
  z.strictObject({ ...towards, kind: z.literal("remove_follower") }),
]);
export type MemberCommand = z.infer<typeof memberCommandSchema>;
export const peopleCommandSchema = z.union([createAccountSchema, memberCommandSchema]);
export type PeopleCommand = z.infer<typeof peopleCommandSchema>;

/* ---------------------------------------------------------------- Answers to commands */

export const accountCreatedSchema = z.strictObject({ version: one, kind: z.literal("create_account"), next: z.literal("sign_in") });

/** The version of a new profile goes on from the closed ones of its account, so a save from an old page is stale for it. */
export const myProfileSchema = z.strictObject({ ...named, audience: audienceSchema, profileVersion: rowVersion });
export type MyProfile = z.infer<typeof myProfileSchema>;

/** Both directions between the reader and one person. Only "yes" lets a follower see more. */
export const followStateSchema = z.enum(["no", "requested", "yes"]);
export const relationSchema = z.strictObject({ iFollow: followStateSchema, followsMe: followStateSchema });
export type Relation = z.infer<typeof relationSchema>;

const answered = { version: one, replayed: z.boolean() };
const related = { ...answered, memberId: memberIdSchema, relation: relationSchema };
export const memberAnswerSchema = z.discriminatedUnion("kind", [
  /** `already_joined`: the profile that exists, unchanged. Nothing in the second form was saved. */
  z.strictObject({ ...answered, kind: z.literal("join"), outcome: z.enum(["joined", "already_joined"]), tenantId: uuid, profile: myProfileSchema }),
  z.strictObject({ ...answered, kind: z.literal("confirm_age"), ruleVersion, country, confirmedAt: moment }),
  z.strictObject({ ...answered, kind: z.literal("save_profile"), outcome: z.enum(["saved", "unchanged"]), profile: myProfileSchema }),
  z.strictObject({ ...answered, kind: z.literal("set_consent"), outcome: z.enum(["saved", "unchanged"]), consent: consentAnswerSchema }),
  /** The server's answer. `membership_closed`: the account stays, because joining did not make it. It may join again. */
  z.strictObject({ ...answered, kind: z.literal("delete_account"), outcome: z.enum(["account_deleted", "membership_closed"]) }),
  z.strictObject({ ...related, kind: z.literal("follow") }),
  z.strictObject({ ...related, kind: z.literal("unfollow") }),
  z.strictObject({ ...related, kind: z.literal("answer_follow") }),
  z.strictObject({ ...related, kind: z.literal("remove_follower") }),
]);
export type MemberAnswer = z.infer<typeof memberAnswerSchema>;

/* ---------------------------------------------------------------- Reads: the query of GET /api/pilot/people */

export const FIND_LIMIT = 20;
export const PAGE_LIMIT = 50;
/**
 * For a joined reader with a current age answer. A whole handle finds anyone but "only_me". The start of one (`starts_with`, because `_` is a wildcard
 * in LIKE) finds only profiles open to everyone or members, so nobody can list the people who chose followers.
 * Blocked either way, closed, hidden or consent withdrawn: not found. The reader finds their own profile by the same rules.
 */
export const findTextSchema = z.string().trim().toLowerCase().transform((text) => text.replace(/^@/, ""))
  .pipe(z.string().min(HANDLE_MIN).max(HANDLE_MAX).regex(/^[a-z][a-z0-9_]*$/));
const cursor = pageMarkSchema.optional();

export const peopleQuerySchema = z.discriminatedUnion("view", [
  z.strictObject({ view: z.literal("me") }),
  z.strictObject({ view: z.literal("person"), id: memberIdSchema }),
  z.strictObject({ view: z.literal("find"), handle: findTextSchema }),
  /**
   * The joined reader's own three lists. Nobody sees another person's. `followers` and `following` hold each "yes".
   * `requests` holds those who wait for the reader's answer; one that the reader sent shows only as `iFollow` on that page.
   * A block ends follows and requests both ways in its own transaction, and unblocking brings none back.
   */
  z.strictObject({ view: z.literal("followers"), cursor }),
  z.strictObject({ view: z.literal("following"), cursor }),
  z.strictObject({ view: z.literal("requests"), cursor }),
  z.strictObject({ view: z.literal("records") }),
]);
export type PeopleQuery = z.infer<typeof peopleQuerySchema>;

/** Where this account stands, also with no actor, so Platform can call it to send a marked one to join and to check age. */
export const myMembershipSchema = z.discriminatedUnion("state", [
  z.strictObject({ version: one, view: z.literal("me"), state: z.literal("not_joined"), accountId: uuid, marked: z.boolean() }),
  z.strictObject({
    version: one, view: z.literal("me"), state: z.literal("joined"), accountId: uuid, marked: z.boolean(), tenantId: uuid,
    profile: myProfileSchema,
    /** Ready is a confirmed age and "given". "outdated": the terms changed, nothing is hidden. "withdrawn": others see nothing. */
    ageConfirmed: z.boolean(), consent: z.enum(["given", "outdated", "withdrawn"]),
  }),
]);
export type MyMembership = z.infer<typeof myMembershipSchema>;

/**
 * One person's page.
 *   full       the reader is in the audience, or is this person (who always sees their own name): the other lanes' panels
 *              may load.
 *   name_only  a joined reader and a "followers" profile that is not theirs to see: the name and the follow button.
 * Everyone else gets PEOPLE_NOT_FOUND: "only_me", blocked either way, consent withdrawn, a name hidden by a moderator, closed,
 * or no such id. `read_member_profile` first answers PEOPLE_NOT_JOINED, or PEOPLE_AGE_NEEDED for anyone's page but the
 * reader's own. For an account that has not joined, the server uses `public_member_profile` after Platform's age check, as
 * for a visitor. `relation` is null for a visitor and for the reader's own page.
 */
export const personPageSchema = z.strictObject({
  version: one, view: z.literal("person"), detail: z.enum(["full", "name_only"]),
  person: memberPerson, isMe: z.boolean(), relation: relationSchema.nullable(),
}).refine(({ isMe, detail, relation }) => isMe ? detail === "full" && relation === null
  : detail === "full" || (relation !== null && relation.iFollow !== "yes"));
export type PersonPage = z.infer<typeof personPageSchema>;

export const foundPeopleSchema = z.strictObject({ version: one, view: z.literal("find"), people: z.array(memberPerson).max(FIND_LIMIT) });
export const followListSchema = z.strictObject({
  version: one, view: z.enum(["followers", "following", "requests"]), accountId: uuid,
  /** Since the "yes", or in `requests` since it was asked. Newest first, then by member id: a page repeats and loses nobody. */
  people: z.array(z.strictObject({ person: personSchema, since: moment })).max(PAGE_LIMIT),
  nextCursor: z.string().min(1).max(200).nullable(),
});
export type FollowList = z.infer<typeof followListSchema>;

/** Everything the People tables hold about the reader, closed profiles too, oldest first. Each other lane exports its own content. */
export const memberRecordsSchema = z.strictObject({
  version: one, view: z.literal("records"), readAt: moment, membership: myMembershipSchema,
  /** The name is gone. The handle is still held, so it is told. */
  closedProfiles: z.array(z.strictObject({ memberId: memberIdSchema, handle: storedHandle, closedAt: moment })),
  ageConfirmations: z.array(z.strictObject({ ruleVersion, country, confirmedAt: moment, dataRegion: z.string().min(1) })),
  consents: z.array(z.strictObject({
    purpose: z.string().min(1), version: ruleVersion, agreed: z.boolean(), recordedAt: moment, dataRegion: z.string().min(1),
  })),
});
export type MemberRecords = z.infer<typeof memberRecordsSchema>;

/* ---------------------------------------------------------------- Refusals */

/**
 * The refusals of this port, with their status and words. The database raises the code as its message: PEOPLE_PROFILE_STALE,
 * PEOPLE_RULES_CHANGED and PEOPLE_REQUEST_GONE with SQLSTATE PT409. The last four are the route's own. A busy or unreachable
 * database is a 503 and not a refusal.
 */
export const PEOPLE_REFUSALS = {
  SETUP_AUTH_REQUIRED: SETUP_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: { status: 403, message: "This account is turned off, so nothing was changed." },
  PEOPLE_REQUEST_INVALID: { status: 400, message: "Check the details and try again." },
  PEOPLE_KEY_CONFLICT: { status: 409, message: "This form was already sent with other details. Reload the page and try again." },
  PEOPLE_NOT_JOINED: { status: 403, message: "Finish joining first." },
  PEOPLE_AGE_NEEDED: { status: 403, message: `Confirm that you are ${AGE_RULE.minimumAge} or older first. Nothing was saved.` },
  PEOPLE_CONSENT_NEEDED: { status: 403, message: "Agree to the member terms first. Nothing was saved." },
  PEOPLE_RULES_CHANGED: { status: 409, message: "The age rule or the member terms changed after you opened this page. Reload it and answer again. Nothing was saved." },
  PEOPLE_HANDLE_TAKEN: { status: 409, message: "Someone else has that handle. Try another." },
  PEOPLE_HANDLE_RESERVED: { status: 422, message: "That handle can't be used. Try another." },
  PEOPLE_PROFILE_STALE: { status: 409, message: "Your profile changed after you opened this page. Nothing you entered was saved." },
  /** One answer for every reason. It never says which. */
  PEOPLE_NOT_FOUND: { status: 404, message: "We can't find that person." },
  PEOPLE_SELF: { status: 400, message: "That's you. You can't follow yourself." },
  PEOPLE_REQUEST_GONE: { status: 409, message: "That follow request is no longer there. Reload the list." },
  [ACCOUNT_CHANGED]: { status: 409, message: "Someone else is signed in on this device now, so nothing was saved." },
  PEOPLE_TOO_MANY_ATTEMPTS: { status: 429, message: "Too many attempts, so nothing was saved. Wait a minute, then try again." },
  PEOPLE_PASSWORD_WRONG: { status: 403, message: "That isn't your current password, so this try did nothing." },
  PEOPLE_ALREADY_SIGNED_IN: { status: 409, message: "You're already signed in. Finish joining with this account, or sign out first." },
} as const satisfies Record<string, { status: number; message: string }>;
export type PeopleRefusalCode = keyof typeof PEOPLE_REFUSALS;
export function isPeopleRefusal(code: string): code is PeopleRefusalCode {
  return Object.hasOwn(PEOPLE_REFUSALS, code);
}

/* ---------------------------------------------------------------- What the fake and the real adapter both provide */

export type PeopleResult<T, Code extends string = PeopleRefusalCode> = { ok: true; value: T } | { ok: false; code: Code };
type Page<V extends PeopleQuery["view"]> =
  V extends "me" ? MyMembership : V extends "person" ? PersonPage : V extends "find" ? z.infer<typeof foundPeopleSchema>
    : V extends "records" ? MemberRecords : FollowList;

/** Made for one reader: the caller never says who is asking. A fault that is not a refusal is thrown. */
export interface PeoplePort {
  /**
   * `code` is one from above, or one that the Safety lane names: join, save_profile, follow and answer_follow can also get
   * SAFETY_SUSPENDED, SAFETY_NOT_OPEN or SAFETY_SLOW_DOWN. Those keep that lane's status and words.
   */
  run<K extends MemberCommand["kind"]>(command: Extract<MemberCommand, { kind: K }>): Promise<PeopleResult<Extract<MemberAnswer, { kind: K }>, string>>;
  read<V extends PeopleQuery["view"]>(query: Extract<PeopleQuery, { view: V }>): Promise<PeopleResult<Page<V>>>;
}
/**
 * The signed-out half. PEOPLE_HANDLE_TAKEN is left out on purpose: only a free email gets as far as the handle, so that refusal
 * would tell which emails have an account.
 */
export interface JoinPort {
  createAccount(request: z.infer<typeof createAccountSchema>): Promise<PeopleResult<z.infer<typeof accountCreatedSchema>,
    "PEOPLE_REQUEST_INVALID" | "PEOPLE_AGE_NEEDED" | "PEOPLE_CONSENT_NEEDED" | "PEOPLE_RULES_CHANGED" | "PEOPLE_HANDLE_RESERVED"
    | "PEOPLE_TOO_MANY_ATTEMPTS" | "PEOPLE_ALREADY_SIGNED_IN">>;
}
