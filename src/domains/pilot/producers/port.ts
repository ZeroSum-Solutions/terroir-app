import { z } from "zod";

import { attachedPhotosSchema, shownPhotosSchema } from "@/domains/pilot/media/port";
import { NAME_FORBIDDEN, personSchema } from "@/domains/pilot/people/port";
import { hasLoneSurrogate } from "@/domains/pilot/receiving/text-rules";
import { reasonSchema } from "@/domains/pilot/safety/port";
import { PRODUCER_NAME_MAX, producerNameSchema } from "./names";
import type { ProducerRefusalCode } from "./refusals";
import { PRODUCER_ROLES } from "./rules";

/**
 * Producers port, lane L11: producer pages, claims, and the people who may act for a page. It is also the request to lane S for
 * the `producer_pages` migration. `./rules` holds the decisions as plain functions, `./names` what a name is. Announcements and
 * following a page are Feed's, chats with a page Inbox's, lessons Learn's: this file only says who may act as the page there.
 *
 * PAGE. A shared thing (`SHARED_KINDS` in `safety/port.ts`) that everyone may read. It is no account and no tenant. Any
 *   member can add one that is missing: a name and a country, nothing else. It keeps the member id of whoever added it, and no
 *   answer shows that. It is then UNCLAIMED: nobody speaks for it. The country never changes, and the name only in ways that
 *   keep its `producerNameKey`, or a team could turn its page into another producer. Nobody can add a page beside one that shows
 *   with the same key and country. A page is never deleted. A moderator can hide it, and then it holds its name no longer:
 *   nobody is shut out by what somebody else wrote. If it is restored after somebody added the name again, both show, until a
 *   moderator hides one. Nothing tells the moderators that a hidden page was cleaned up.
 * CLAIM. "I work there", with a few words for the moderators. While it waits it gives nothing, not even a mark on the page.
 *   Several people may claim one page, and a yes to one closes the others. A page with a team can't be claimed: a manager adds
 *   people. Nor can a hidden page. A claim that already waits on one can be declined or taken back, and is accepted only once the
 *   page is restored. Whatever became of a claim, the same person can claim the page again.
 * TEAM. An accepted claim is the team, and its `claimId` is the team's id. The claimant is its first manager. A place on a
 *   team belongs to a member id and keeps its start and its end. An invitation belongs to the team that sent it. When the last
 *   manager goes, the team ends, and with it every other place on it and every invitation of it that waits. The page is then
 *   unclaimed again and keeps its words, posts and photos. A later team never sees who was on this one (but see the label under
 *   WHO ACTED), its history or its chats, and can't change what it wrote (`mayChange`).
 * TAKEN AWAY. When a moderator finds that a claim was false, nobody sees any more what that team wrote as the page, also when
 *   the team ended first. So whatever is written as a page holds the page id and the team id, and `can_see` asks `page_shows`
 *   about both. The page itself keeps each value that its name, region and `about` ever had, with the team that saved it. Those
 *   of this team go, and the newest that is left stands again. A photo holds the team that added it or last changed its
 *   description, and goes with that team. What a save leaves as it was stays the earlier team's. A photo that the false team
 *   took off doesn't come back. When this changes the page, `pageVersion` goes up by one, so that a form which still holds the
 *   false words is PRODUCER_STALE.
 * WHO ACTED. Each act for a page writes one row of its history: the act, the person's member id and the time. An answer in a
 *   chat does not: Inbox keeps its writer. Only the team that the row belongs to reads it. No answer to anyone else names or
 *   counts the people of a team, or says who wrote something, with three exceptions:
 *   - An invitation names the manager who sent it.
 *   - A review of the producer's own wine says that its writer works or worked there, also after they left, while the page is
 *     hidden, and when they joined after they wrote it. The screens of a review, a claim and an invitation say so first.
 *   - Moderators see who made a claim, that person's role on the team now, and who wrote what was reported.
 *   Three things would give a person away without a name:
 *   - A photo on a page, or on anything written as it, has no other use, on no item of any kind: when either item is one of
 *     these, `attach_media` answers MEDIA_NOT_FOUND for a photo that is new to it and used elsewhere. A picker uploads anew.
 *   - A photo leaves the page while its uploader's consent is withdrawn, and for good with their account or when they delete it,
 *     also after they left the team. Somebody who watches both can see the two go at one moment. That hint stays.
 *   - When the last manager closes their profile, the page shows as unclaimed at that moment. That hint stays too.
 * STANDING. A command that adds, changes or sends takes its locks and then asks `assert_can_act` once, before any other check,
 *   for the signed-in person alone, with the action named beside it below and the kind `producer_page`. What another person
 *   needs, such as a claimant, is looked up: `use_allowance` locks the signed-in account, whoever it is asked about. These never
 *   ask it: leaving, taking back a claim or an invitation, saying no to one, and deleting a post or a lesson. So age, consent,
 *   suspension, the switch, an allowance and a hidden page refuse none of them. Where a role is needed they ask `page_role` and
 *   not `assert_page_act`, and who has none gets the same answer from both. Moderators' commands ask only what MODERATORS says.
 * BLOCKS. A person can only invite somebody they may contact (`can_contact`). A block between the two ends the invitation in
 *   the block's transaction. It ends no place on a team, or one person could throw out another. On `team` and `history` both
 *   are still named: a team must see who acts for it, and a name that vanished would announce the block.
 * CHATS. A chat with a page holds the page id and the id of the team it was opened with, and only people of that team read and
 *   answer it. A new one goes to the team that runs the page now (`page_team`). PRODUCER_NO_TEAM is the answer when nobody runs
 *   it, and in an older chat also when another team does by now or the page was hidden. A page is no person: writing to it never
 *   asks `can_contact`, and a block with somebody on the team never changes the answer, or it would tell who they are. But
 *   somebody on the team with a block between them and the other person gets that chat in no list, count, notice or read, and to
 *   open or answer it is as if it weren't there. Their colleagues still have it, and nobody is told.
 * LEAVING TERROIR. Closing a profile ends its places as `leave` does (the last manager's ends the team), its waiting claims,
 *   and the invitations it sent or got. The words of all its claims are wiped. An account that is turned off keeps its places,
 *   because it can be turned on again. Until then it shows as `former`, and a manager can remove it.
 * WINES. A wine page names its producer. It and a producer page belong together when the two names have the same key. Names
 *   alone decide, so two producers with one name share their wines here, and the screens say "wines that name this producer".
 *   No team can add a stranger's wine, or drop its own to lose the label on its reviews. A merge doesn't lose it either.
 * MODERATORS. The claims list, `decide_claim` and `end_team` need what the desk needs (`reviewRefusal`, `moderator_refusal` in
 *   the database). Each decision about a claim (yes, no, ended, taken away) is one row that nobody changes or deletes: the claim,
 *   the decision, the note, the moderator's actor id and member id, and the time. No answer says which moderator it was. A
 *   moderator is a party to a page if they, also under an earlier member id, are or ever were on a team of it, or ever made a
 *   claim on it. A party gets no claim on that page, and the two commands answer PRODUCER_GONE. Safety's `is_party` says yes for
 *   the same people, for the page and for whatever is written as it, and for the page also for whoever added it. A block
 *   changes nothing here, or a person could choose their judge.
 */
export { PRODUCER_NAME_MAX, producerNameKey, producerNameSchema, producerSearchWords } from "./names";
export { isProducerRefusal, PRODUCER_REFUSALS } from "./refusals";
export type { ProducerRefusalCode } from "./refusals";
export { mayAct, mayChange, PAGE_ACTS, pageActRefusal, PRODUCER_ROLES } from "./rules";
export type { PageAct, PageActFacts, ProducerRole } from "./rules";

const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Always UTC, always microseconds, as in `people/port.ts`. */
const at = z.string().datetime({ precision: 6 });
const version = z.literal(1);
const positive = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const count = z.number().int().min(0).max(1_000_000_000);
const role = z.enum(PRODUCER_ROLES);
export const producerPageIdSchema = id;

export const PRODUCER_REGION_MAX = 80;
export const PRODUCER_WORDS_MAX = 1000;
/** People and waiting invitations together, on one team. */
export const TEAM_MAX = 50;
/** Teams that one person can be on, and claims of one person that can wait. */
export const TEAMS_PER_PERSON = 20;
export const WAITING_CLAIMS_MAX = 5;
/** Rows on one page of any list here. */
export const PRODUCER_PAGE_LIMIT = 50;
/** Producer pages that one wine page shows. */
export const PAGES_PER_WINE = 5;

const regionSchema = z.string().trim().min(1).max(PRODUCER_REGION_MAX).refine((text) => !NAME_FORBIDDEN.test(text) && !hasLoneSurrogate(text));
/** A person's words, with line breaks. */
const words = z.string().trim().min(1).max(PRODUCER_WORDS_MAX)
  .refine((text) => !hasLoneSurrogate(text) && !/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(text));
/** ISO 3166-1, two capital letters. */
const country = z.string().regex(/^[A-Z]{2}$/);

/**
 * How any lane's answer names a page. `state` tells it from a person, so it can stand in one union with `personSchema`.
 * `hidden_page` is for something of the reader's own that still shows, such as a chat. What the page wrote is hidden with it.
 */
export const pageNameSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("page"), pageId: id, name: z.string().min(1) }),
  z.strictObject({ state: z.literal("hidden_page"), pageId: id }),
]);
export type PageName = z.infer<typeof pageNameSchema>;

/* ---------------------------------------------------------------- Commands: the body of POST /api/pilot/producers */

/** How often one person may do a thing in a rolling hour: the rows this migration adds to `write_allowances`. */
export const PRODUCER_HOURLY_ALLOWANCES = { producer_add: 10, producer_claim: 5, producer_edit: 60, producer_invite: 30, producer_join: 20 } as const;

const onPage = <K extends string>(kind: K) => ({ kind: z.literal(kind), pageId: id });
export const producerCommandSchema = z.discriminatedUnion("kind", [
  /** `producer_add`. */
  z.strictObject({ kind: z.literal("add_page"), name: producerNameSchema, country }),
  /** `producer_claim`. While a claim of this person waits, a second one is `unchanged`. A hidden page is PRODUCER_NOT_FOUND. */
  z.strictObject({ ...onPage("claim"), statement: words }),
  z.strictObject(onPage("withdraw_claim")),
  /**
   * A manager, `producer_edit`. It replaces what is there. PRODUCER_STALE is checked first. A name with another key is
   * PRODUCER_REQUEST_INVALID. `photos` left out stay as they are; otherwise `attach_media` takes them. When nothing differs it is
   * `unchanged`: the same version and no history row.
   */
  z.strictObject({
    ...onPage("save_page"), expectedVersion: positive, name: producerNameSchema, region: regionSchema.nullable(), about: words.nullable(),
    photos: attachedPhotosSchema.optional(),
  }),
  /**
   * A manager, `producer_invite`. Somebody on the team is `unchanged`, whatever the role and whatever stands between the two.
   * Then: somebody whose profile page answers this manager PEOPLE_NOT_FOUND (`name_only` is enough to invite), or who may not be
   * contacted, is PEOPLE_NOT_FOUND. Then: somebody whom this manager already invited in the same role is `unchanged`. Any other
   * invitation to that person is replaced. One ends when the manager who sent it is no longer a manager, or somebody who was
   * thrown out could come back through a friend. A suspension of the sender doesn't end it.
   */
  z.strictObject({ ...onPage("invite"), memberId: id, role }),
  /** Any manager, for any invitation. */
  z.strictObject({ ...onPage("withdraw_invite"), memberId: id }),
  /**
   * The invited person. A yes is `producer_join`, and PRODUCER_HIDDEN while the page is hidden. A no writes no history row and
   * sends no notice, but the team sees that the invitation is gone, and the screen says so.
   */
  z.strictObject({ ...onPage("answer_invite"), accept: z.boolean() }),
  /** A manager, `producer_edit`. Somebody who isn't on the team is PEOPLE_NOT_FOUND. The last manager can't become a writer. */
  z.strictObject({ ...onPage("set_role"), memberId: id, role }),
  /** A manager, `producer_edit`, for anyone but themselves (PRODUCER_SELF). From then on that person can't act for the page. */
  z.strictObject({ ...onPage("remove_member"), memberId: id }),
  /** Nobody is kept on a team. The last manager is asked first: only with `endTeam` true do they go, and the team ends. */
  z.strictObject({ ...onPage("leave"), endTeam: z.boolean() }),
  /**
   * A moderator. `claimsSeen` is `claimsMade` of the row they judged: a yes closes every other claim on the page, so one that
   * came in since is PRODUCER_STALE. A yes also needs a page that isn't hidden (PRODUCER_HIDDEN), and a claimant who could act
   * now: joined, with age and consent, not suspended, not on too many teams (PRODUCER_PERSON_UNAVAILABLE).
   */
  z.strictObject({ kind: z.literal("decide_claim"), claimId: id, accept: z.boolean(), note: words, claimsSeen: positive }),
  /**
   * A moderator, for a claim that was accepted, on a hidden page too. `falseClaim` true is TAKEN AWAY, also after the team
   * ended, and stays so. False is for a team that was hijacked, or that has no manager who can act: it ends as when its last
   * manager leaves, and the right person can claim the page. That the claimant is no longer on the team doesn't prove a hijack:
   * they may have been removed rightly. For a team that ended before, nothing of the team that runs the page now changes.
   */
  z.strictObject({ kind: z.literal("end_team"), claimId: id, falseClaim: z.boolean(), note: words }),
]);
export type ProducerCommand = z.infer<typeof producerCommandSchema>;

/**
 * What a screen sends. `accountId` is the account the page shows: it can only stop the command (ACCOUNT_CHANGED). The same key
 * with the same command gives the first answer again with `replayed: true`, with another command PRODUCER_KEY_CONFLICT.
 */
export const producerRequestSchema = z.strictObject({ version, accountId: id, operationKey: id, command: producerCommandSchema });
export type ProducerRequest = z.infer<typeof producerRequestSchema>;

const ABOUT_CLAIMS: readonly ProducerCommand["kind"][] = ["claim", "decide_claim", "end_team"];
/** `unchanged`: it was already so. `claimId` for the three commands about a claim, `pageVersion` for `save_page`, else null. */
export const producerResultSchema = z.strictObject({
  version, operationKey: id, replayed: z.boolean(), kind: z.enum(producerCommandSchema.options.map((option) => option.shape.kind.value)),
  pageId: id, claimId: id.nullable(), pageVersion: positive.nullable(), outcome: z.enum(["done", "unchanged"]),
}).refine(({ kind, claimId, pageVersion }) => (claimId !== null) === ABOUT_CLAIMS.includes(kind) && (pageVersion !== null) === (kind === "save_page"));
export type ProducerResult = z.infer<typeof producerResultSchema>;

/** Whether an answer proves that this request was carried out. Any other answer leaves the outcome unknown. */
export function matchesProducerResult({ operationKey, command }: ProducerRequest, result: ProducerResult): boolean {
  return result.operationKey === operationKey && result.kind === command.kind
    && (!("pageId" in command) || result.pageId === command.pageId) && (!("claimId" in command) || result.claimId === command.claimId);
}

/* ---------------------------------------------------------------- Reads: the query of GET /api/pilot/producers */

/** Lists in order of name go by this many first characters of the key or the name, then by id. */
export const PRODUCER_SORT_CHARS = 60;
/**
 * `next` goes back as `after` for the next page, and no screen reads it. In order of name it is the id, a space and those
 * characters. In order of time it is the time, a space and the id. Only its form is checked. A row that it names is never looked
 * up, or a hidden one would answer differently from one that never was. Keys and names are ordered, and compared with `after`, by
 * the collation "C".
 */
const listOf = <T extends z.ZodType>(row: T) => z.strictObject({ rows: z.array(row).max(PRODUCER_PAGE_LIMIT), next: z.string().min(1).max(200).nullable() });
/** What was stored is never refused here, so one odd row can't close a page. */
const stored = z.string();
/**
 * A page as a list shows it. `claimed`: a moderator accepted a team, and it runs the page. Until the owner decides how a
 * producer is really verified, the badge for that says "Test" and never "verified".
 */
export const producerCardSchema = z.strictObject({ pageId: id, name: stored.min(1), country, region: stored.nullable(), claimed: z.boolean() });
export type ProducerCard = z.infer<typeof producerCardSchema>;

const claimStateSchema = z.enum(["waiting", "accepted", "declined", "closed", "withdrawn", "ended", "taken_away"]);
export type ClaimState = z.infer<typeof claimStateSchema>;
/** For its team, the rule that a moderator named when they last hid the page. Null while it shows. Safety sends no notice about a shared thing. */
const hiddenFor = reasonSchema.nullable();
/** `decidedAt` is when a moderator said yes or no to the claim, and null when none did. */
const claimTimes = { state: claimStateSchema, at, decidedAt: at.nullable() };
export const HISTORY_ACTS = [
  "team_started", "page_saved", "invited", "invite_withdrawn", "joined", "role_changed", "removed", "left",
  "post_written", "post_changed", "post_deleted", "lesson_written", "lesson_changed", "lesson_deleted",
] as const;
export type HistoryAct = (typeof HISTORY_ACTS)[number];

/**
 * Every read, by the `view` the route takes. The first four are for everyone, and leave out what a moderator hid. The others
 * are for the signed-in person only. A joined reader needs a current age answer for all but `mine` and `my_claims`.
 */
export const PRODUCER_VIEWS = {
  /** In order of key. With `name`, the pages where each word of its key starts one of `producerSearchWords`. Without a word it finds nothing. */
  directory: listOf(producerCardSchema),
  /** A page that is hidden opens for its team alone. Its photos are listed there, but only their own uploader can load them. */
  page: z.strictObject({
    page: producerCardSchema.extend({ about: stored.nullable(), photos: shownPhotosSchema, pageVersion: positive }),
    /** What the reader is to this page. Null for a visitor, and for an account that has not joined or is turned off. */
    me: z.strictObject({ role: role.nullable(), hiddenFor, invitedAs: role.nullable(), claimWaits: z.boolean(), iFollow: z.enum(["no", "yes"]) }).nullable(),
  }),
  /** The wine pages that name this producer and still stand, in order of name. A hidden producer page is PRODUCER_NOT_FOUND, for its team too. */
  wines: listOf(z.strictObject({ wineId: id, name: stored.min(1) })),
  /** The producer pages that this wine page names: those with a team first, then by id. The id goes through `wine_now`. Empty also when the wine page is missing or hidden. */
  of_wine: z.strictObject({ pages: z.array(producerCardSchema).max(PAGES_PER_WINE) }),
  /**
   * Not refused for age, so that a person can always leave or say no. Teams in order of key, then id. The newest 50
   * invitations. Two yeses at the same moment can pass `TEAMS_PER_PERSON` by one, and the list still shows them all.
   * `onlyManager`: the team ends if this person leaves or closes the profile, and both screens say so first.
   */
  mine: z.strictObject({
    teams: z.array(z.strictObject({ pageId: id, name: stored.min(1), role, since: at, hiddenFor, onlyManager: z.boolean() })),
    invites: z.array(z.strictObject({ page: pageNameSchema, role, by: personSchema, at })).max(PRODUCER_PAGE_LIMIT),
  }),
  /** The claims of this profile, newest first, never those of one that was closed. As open as `mine`. `closed`: somebody else's was accepted. */
  my_claims: listOf(z.strictObject({ claimId: id, page: pageNameSchema, statement: stored, ...claimTimes })),
  /**
   * For its team only, also while the page is hidden. Managers first, then who came first. Invitations newest first. `memberId`
   * stands beside the person, because an account that is turned off shows as `former` and can still be removed.
   */
  team: z.strictObject({
    page: producerCardSchema, hiddenFor, role,
    members: z.array(z.strictObject({ memberId: id, person: personSchema, isMe: z.boolean(), role, since: at })).min(1).max(TEAM_MAX),
    invites: z.array(z.strictObject({ memberId: id, person: personSchema, role, at })).max(TEAM_MAX),
  }),
  /** For its team only: what was done for the page since this team started, newest first. `about` is the person it was done to. */
  history: listOf(z.strictObject({
    id, act: z.enum(HISTORY_ACTS), by: z.union([personSchema, z.strictObject({ state: z.literal("moderator") })]), about: personSchema.nullable(),
    role: role.nullable(), /** The post or the lesson. */ itemId: id.nullable(), at,
  })),
  /**
   * For moderators. `waiting`: longest-waiting first. `accepted`: the teams that run a page now, latest first. `past`: declined,
   * ended and taken away, latest first. With `pageId`, those of one page.
   */
  claims: listOf(z.strictObject({
    claimId: id, page: producerCardSchema, hidden: z.boolean(), person: personSchema, ...claimTimes,
    /** While it is `accepted`, else null: the claimant's role on the team now, and whether any manager could act now. It counts and names nobody. */
    team: z.strictObject({ claimantRole: role.nullable(), managed: z.boolean() }).nullable(),
    /** Null once the profile is closed, and while the account is turned off or consent is withdrawn. */ statement: stored.nullable(),
    /** The note of the newest decision about this claim. Only moderators read it. */ note: stored.nullable(),
    /**
     * Other claims of this person, also under an earlier member id, that were declined or taken away. On any page, also one that
     * the reader is a party to: it can tell them that a claim was refused there, but a repeated false claim must show.
     */
    refusedBefore: count,
    /** How many claims were ever made on this page, and how many others wait. */ claimsMade: positive, othersWaiting: count,
  })),
} as const;
export type ProducerView = keyof typeof PRODUCER_VIEWS;
export type ProducerRead<V extends ProducerView> = z.infer<(typeof PRODUCER_VIEWS)[V]>;
/** A read as the route answers it. `accountId` is the signed-in account it was made for, null when it is the same for everyone. */
export const producerViewAnswerSchema = <V extends ProducerView>(view: V) =>
  z.strictObject({ version, accountId: id.nullable(), view: z.literal(view), body: PRODUCER_VIEWS[view] });

const typed = (text: string) => !text.includes("\u0000") && !hasLoneSurrogate(text);
const after = z.string().min(1).max(200).refine(typed).optional();
export const producerQuerySchema = z.discriminatedUnion("view", [
  z.strictObject({
    view: z.literal("directory"), after,
    name: z.string().trim().min(1).max(PRODUCER_NAME_MAX).refine(typed).optional(),
  }),
  z.strictObject({ view: z.literal("page"), id }),
  z.strictObject({ view: z.literal("wines"), id, after }),
  z.strictObject({ view: z.literal("of_wine"), id }),
  z.strictObject({ view: z.literal("mine") }),
  z.strictObject({ view: z.literal("my_claims"), after }),
  z.strictObject({ view: z.literal("team"), id }),
  z.strictObject({ view: z.literal("history"), id, after }),
  z.strictObject({ view: z.literal("claims"), state: z.enum(["waiting", "accepted", "past"]), pageId: id.optional(), after }),
]);
export type ProducerQuery = z.infer<typeof producerQuerySchema>;

/* ---------------------------------------------------------------- What the fake and the real adapter both provide */

export type ProducerAnswer<T> = { ok: true; value: T } | { ok: false; refusal: ProducerRefusalCode };
/** Made for one reader, signed in or a visitor whose age was checked: no method takes an actor. A fault that is not a refusal is thrown. */
export interface ProducersPort {
  run(request: ProducerRequest): Promise<ProducerAnswer<ProducerResult>>;
  read<Q extends ProducerQuery>(query: Q): Promise<ProducerAnswer<ProducerRead<Q["view"]>>>;
}

/**
 * FUNCTIONS. To `authenticated`, the person read from the verified token: one for each command, and `read_producer_page`,
 *   `read_my_producers`, `read_my_producer_claims`, `read_producer_team`, `read_producer_history`, `read_producer_claims`. To
 *   `service_role` alone, after the age check: `public_producer_page` (its `me` is null), `public_producer_directory`,
 *   `public_producer_wines`, `public_wine_producers`. The last three say the same to everyone, so members get them too.
 *   `read_producer_page` first raises SETUP_ACTOR_DISABLED, PEOPLE_NOT_JOINED or PEOPLE_AGE_NEEDED and never answers as for a
 *   visitor, or somebody who hasn't said their age could call it themselves. For an account that has not joined or is turned
 *   off the server uses `public_producer_page`, after the age check.
 * INTERNAL, for this lane and others:
 *   page_role(actor, page): `manager`, `writer` or null, on the team that runs the page now. page_team(page): its id, or null.
 *   assert_page_act(actor, page, act) returns the team id, or raises what `pageActRefusal` says. It holds the person's place on
 *     the team until the transaction ends, so a post and the removal of its writer never pass each other: the post is first, or
 *     it is refused. It can wait for that, so the caller asks `assert_can_act` for what it writes after this. To write a
 *     `message` the caller holds `lock_pair` with the person who wrote to the page before it calls this, and then looks for a
 *     block between the two (CHATS), or an answer could land after the block.
 *   note_page_act(team, actor, act, about, role, item) writes the history row, in the same transaction.
 *   page_name(page) answers `pageNameSchema`. page_shows(page, team): not hidden, and the claim of that team was not taken away.
 *   on_wine_team(member, wine page, since): this very member id was on a team, at any moment from `since` until now, of a page
 *     that the wine names. A page counts when it is hidden, a team not when its claim was taken away. The wine is any of its
 *     `wine_ids`, hidden or not. By the person instead of the member id, it would tell who wrote the review of a "Former member".
 * IT ALSO REPLACES, to teach them about pages: Feed's functions that write, change and read a post, and its follow of a
 *   `producer_page`; Inbox's that open, read and answer a chat; Reviews' rule for own wines; the newest `attach_media`, which
 *   asks the photo rule above in a new statement once it has locked the photos; People's closing of a profile; and Safety's
 *   `can_see`, `could_open`, `is_party`, `item_facts` and what a new block ends. For a page, `item_facts` gives the name, the
 *   region and `about`, and as its author whoever saved it last, or else added it. For a post written as one it is the person
 *   who wrote it: nobody else can change it. Whoever is on the team that runs a page now reads its posts as a follower does. The
 *   kind lands switched off.
 * NOTICES. Through Inbox's `notify`, with nobody as their sender. `producer_invite` goes to the invited person. For
 *   `decide_claim`, `producer_claim` goes to the claimant and to everybody whose claim the yes closed. For `end_team` it goes to
 *   everybody whose place that ends, and to the claimant when the claim was false. An invitation that ends in any other way than
 *   a yes or a no takes its notice with it (`forget_notice`).
 * LOCKS. The account, then the two people (`lock_pair`) where a command names one, then the page, or several in order of id,
 *   then places, then photos. Everything about one page's claims, team and invitations goes under its lock, so two claims are
 *   never both accepted, and two managers who step down at once never leave a team without one. That lock is an advisory one or
 *   `for no key update`, never `for update`: a post's foreign key would wait for it, while it waits for the writer's place.
 *   `add_page` takes one on the key and the country. Closing a profile updates its own row first, as `end_membership` does now,
 *   so that it meets `lock_pair` there. Only then does it list its pages, lock them in order of id, end its places, claims and
 *   invitations, and let its photos go.
 */
