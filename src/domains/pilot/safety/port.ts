import { z } from "zod";

import { PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { hasLoneSurrogate } from "@/domains/pilot/receiving/text-rules";
import { SETUP_REFUSALS } from "@/domains/setup/onboarding-contract";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

/**
 * Safety port, lane L2: blocks, mutes, reports and moderation. It is also the request to lane S for the
 * Safety migrations, which come after People's and before Media's.
 * `./rules` holds the decisions as plain functions. What the database must hold and do beyond the types here:
 *
 * People. A command names a person by the public `memberId` of `people/port.ts`. A member id ends with its profile, so
 *   blocks, mutes, suspensions, moderator grants and uses of an allowance belong to the actor behind it: closing a
 *   profile and joining again escapes none of them. Every command and every read needs a member who has joined. Nothing
 *   here changes a person's restaurant access.
 * Follows. The commands and reads are in `people/port.ts`; the table lands here. A block ends follows and waiting requests
 *   both ways in the same transaction; an unblock brings nothing back. Commands on one pair of people take one lock on that
 *   pair, so a follow can't land after the block that should have ended it.
 * Blocks and mutes. One row per member id that a person blocked or muted. It also holds the actor behind that id, so it
 *   still counts when they come back under a new id. A block works both ways; a mute only thins out the lists of the
 *   person who muted. Blocking or muting the new id too is `done`, because `unchanged` would say who it is, and then both
 *   rows have to be undone. `relation` answers for the id it is asked about. A person can still work it out, because
 *   blocking the old id closes the new one too. No rate, age, consent or suspension check, because these only reduce
 *   contact. They work and answer the same whether or not the caller can open that person's page. The row keeps the
 *   `memberId` it was made with, never a later one of the same person. It keeps the name as it was at that moment only if
 *   the caller could open the page then (`full` or `name_only` in `people/port.ts`): otherwise muting an id would read a
 *   private name. A list also shows no name while a moderator hides it or consent is withdrawn, and the name is wiped
 *   when that person leaves. No name never says why. Only an id that never belonged to anyone is `SAFETY_NOT_FOUND`.
 * Reports. Allowed when `canReport` says yes, within the allowance, also for a person who is suspended or withdrew
 *   consent, and while the kind's switch is off. A kind whose tables have not landed is `SAFETY_NOT_OPEN`. An age answer
 *   that is missing or outdated is `PEOPLE_AGE_NEEDED`. One's own item is `SAFETY_SELF`. For a message, a private club or
 *   event, a tasting note and an enquiry, the kind's own rule decides who could open it. A report looks past a block, a
 *   follow and a withdrawn consent there too, never past that rule: for an outsider the item is `SAFETY_NOT_FOUND`. A
 *   `member_profile` is asked with the audience `members`, whatever its own is, because a handle and a name also reach
 *   people who can't open the profile. The server copies the item's words, its photo ids and who wrote them into the
 *   report; the caller never sends them. For a kind in `SHARED_KINDS` the writer is whoever last changed it, or nobody. A
 *   kind that can have photos also copies, in the same transaction and in order, what `item_photos_for_report`
 *   of `media/port.ts` answers: ids, descriptions and sizes, also when a photo's owner withdrew consent. The
 *   migration that adds the kind adds that. A case shows the descriptions at the end of `text`, so a changed one makes a
 *   new version. A person has one undecided report per version of an item, and at most three undecided ones per item.
 *   Reports never hide anything, however many there are.
 *   Because a report looks past a block, no lane's read gives the real id of something that it doesn't show, not in a mark for the next page
 *   either. It gives a stand-in, or nothing. Whoever reported the real one would learn that a block closed it, and by a suspension who wrote it.
 * Evidence. A photo named in an undecided report stays readable through `can_review_photo`, also after its owner takes it out
 *   of the item, deletes it or leaves. `is_evidence` tells `media/port.ts` when its bytes may go.
 * Order. Reports and decisions on one item take one lock on that item, then a suspend or a lift one on the person. Under the
 *   lock each report gets the item's next number, from 1.
 * Decisions. Append-only: no update or delete, for any role. `seen.decisions` must equal the number made on this item so
 *   far. For every action `seen.reports` can't be more than were made, or a report that lands just then would be closed
 *   unseen. For a suspend or a lift `seen.suspensions` must match too. Whichever of these three fails, the answer is
 *   `SAFETY_CASE_CHANGED`, given before any about whether the action is available. An action in `CLOSING_ACTIONS` closes
 *   the open reports numbered 1 to `seen.reports`; a later one stays open. The latest hide or restore says whether an
 *   item is hidden. A person is suspended while any suspend made after their latest lift, in any case, still runs, so one
 *   lift ends them all. `standing` shows the one that ends last, a case shows every one that runs. A suspension ends by
 *   itself when `until` passes. Warn, suspend and lift act on the item's writer. A kind in `SHARED_KINDS` never offers
 *   them and sends no notice: who changed it last may not have written what was reported.
 * What others stop seeing. While a suspension runs that was decided on a signed item, others don't see the person's open listings, a visitor
 *   included: each is `paused`, and opens to a moderator only in a case. It goes by the actor, asks at every read and deletes nothing: all
 *   is back when the last such suspension ends or is lifted. Words and photos stay, and a moderator hides those one by one. Whether the
 *   photos on the person's own posts should go too is not decided yet.
 * Unsigned items (`isUnsigned`, asked at every read). A suspension that is decided on one takes no listing down, and its lift
 *   never turns the outcome of a report about it to `reversed`. Whoever reported it would see both at one moment, and know who wrote it, or who
 *   a former member is now. `former` goes by the member id that wrote the item, never by the actor, who may have joined again. For a lift it is asked
 *   as of that lift: what was told before the writer left stays told. The cost, which
 *   we chose: a buyer may write to a seller who can't answer until the suspension ends.
 * Moderators. `moderator_grants` is written by a local script, never by a function the app can call. The desk, a case and
 *   a decision all need a joined moderator with a current age answer (`reviewRefusal`).
 * Something that nobody reported. A moderator hides it by way of a report of their own: that one opens the case to them, unless they are
 *   a party to it or a block stands between them and the writer, and it keeps the copy of what was there. Such a report uses `moderate` and not `report`, for whoever can
 *   work at the desk at that moment: somebody may write faster than `report` lets one person report.
 * What else one person wrote. The desk shows Feed's views `person` and `person_comments` from a case about a signed item: what stands there under the
 *   person's name and what this moderator may see like anyone else. Posts for followers only are in it for a follower alone, and nothing is once one blocked the other.
 *   A comment is missing too while a block stands between this person and whoever wrote the post: then nobody can read it.
 *   A page's post is never in it, for anyone. From an unsigned item there is no way to it: what goes at that moment would name its writer.
 * Allowances. `write_allowances` holds a limit per action. Each use is its own row (person, action, time), so undoing a
 *   thing gives no use back. `assert_can_act` checks the limit and records the use in the caller's transaction, so a
 *   command looks for a replay before it asks. A report does the same itself, because it skips the consent and suspension
 *   checks. An `unchanged` report uses none, and is answered also when the allowance is used up.
 * Switches. `surface_switches` has one row per kind in `REPORTABLE_KINDS` whose tables have landed, written by migrations
 *   and the local script. A new kind lands switched off. `member_profile` lands on, in the change that brings its matrix
 *   rows. That change also makes People's profile save ask `assert_can_act` (action `profile`), except for the same name
 *   with a narrower audience, and makes joining again refuse a suspended actor with `SAFETY_SUSPENDED`. Writing as a
 *   producer page needs that page's switch too: an announcement needs `post` and `producer_page`.
 * Helpers for later migrations, all by actor id: `assert_can_act(actor, action, kind)`, which first asks People's
 *   standing helper, `can_see(viewer or null, kind, item)`, `can_contact(from, to)`, `can_review(actor, kind, item)`,
 *   `can_review_photo(actor, photo)`, `is_evidence(photo)`, `is_party(actor, kind, item)`, `has_muted(viewer, person)`. A
 *   migration that adds a kind replaces them to add it. A kind whose tables have not landed is `SAFETY_NOT_OPEN`.
 *   `has_muted` is never asked about what readers see only under a page's name: that would tell who wrote it.
 *   `assert_can_act` takes no kind for an act that writes nothing reportable, such as a photo upload, a storage map, a
 *   follow or a yes to one (`follow`, `answer_follow`). To `can_see`, null is a visitor whose age the server has already
 *   checked: a signed-in read that finds no actor answers no, and never asks with null. The read of one's own page in
 *   `people/port.ts` does not ask `can_see`, so a person can still open a profile that a moderator hid.
 */
export { actRefusal, availableActions, canContact, canReport, canSee, isUnsigned, reviewRefusal } from "./rules";
export type { ActFacts, Audience, CaseFacts, ContactFacts, ReviewFacts, SeeFacts } from "./rules";

const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Always UTC, always microseconds, as in `people/port.ts`: `YYYY-MM-DD"T"HH24:MI:SS.US"Z"`. */
const at = z.string().datetime({ precision: 6 });
const count = z.number().int().min(0).max(1_000_000_000);
/** A person's words. Line breaks (U+000A) are fine. Other control characters and broken text are refused, here and again in the database. */
const words = z.string().trim().min(1).max(1000)
  .refine((text) => !hasLoneSurrogate(text) && !/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(text));

/** Every kind of item `can_see` will answer for: the singular of its table's name, and what a screen calls it. */
export const ITEM_KINDS = {
  member_profile: "profile", wine_page: "wine page", storage_unit: "storage map", wine_review: "review", wine_price: "price", post: "post",
  comment: "comment", message: "message", producer_page: "producer page", club: "club", club_event: "tasting",
  event_note: "tasting note", listing: "listing", listing_enquiry: "enquiry", lesson: "lesson",
} as const;
export type ItemKind = keyof typeof ITEM_KINDS;
export const itemKindSchema = z.enum(Object.keys(ITEM_KINDS) as [ItemKind, ...ItemKind[]]);
/** Only its owner ever sees a storage map, so there is nobody to report it. A photo is reported through the item that uses it. */
export const reportableKindSchema = itemKindSchema.exclude(["storage_unit"]);
export type ReportableKind = z.infer<typeof reportableKindSchema>;
export const REPORTABLE_KINDS = reportableKindSchema.options;
/** These belong to no one person: `own`, `blocked` and `withdrawn` are false for the thing itself. A block covers what people write or do in it. */
export const SHARED_KINDS = ["wine_page", "producer_page", "club", "club_event", "lesson"] as const satisfies readonly ReportableKind[];
/** `id` is the item's own id. For `member_profile` it is the `memberId`. */
export const reportedItemSchema = z.strictObject({ kind: reportableKindSchema, id });
export type ReportedItem = z.infer<typeof reportedItemSchema>;

/** What a report can say is wrong, and the rule a decision names. The rules themselves are the owner's to write. */
export const REASONS = {
  spam: "Spam or a scam", harassment: "Bullying or harassment", hate: "Hate", threat: "A threat or danger to someone",
  sexual: "Sexual content", minor: "Someone who may be under age", private_details: "Someone's private details",
  impersonation: "Pretending to be someone else", false_wine: "A fake wine or a false claim about one", other: "Something else",
} as const;
export type Reason = keyof typeof REASONS;
export const reasonSchema = z.enum(Object.keys(REASONS) as [Reason, ...Reason[]]);

/**
 * How often one person may do a thing in a rolling hour. The Safety migrations add these five rows; each later
 * migration adds its own actions. `answer_follow` counts only a yes: a no asks nothing. `moderate` is for a moderator's own reports.
 */
export const HOURLY_ALLOWANCES = { follow: 60, answer_follow: 120, profile: 20, report: 20, moderate: 120 } as const;

const decisionSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("dismiss") }),
  z.strictObject({ action: z.literal("hide"), rule: reasonSchema }),
  z.strictObject({ action: z.literal("restore") }),
  z.strictObject({ action: z.literal("warn"), rule: reasonSchema }),
  /** `days` null: until a moderator lifts it. */
  z.strictObject({ action: z.literal("suspend"), rule: reasonSchema, days: z.union([z.literal(1), z.literal(7), z.literal(30)]).nullable() }),
  z.strictObject({ action: z.literal("lift") }),
]);
export type Decision = z.infer<typeof decisionSchema>;
export type DecisionAction = Decision["action"];
export const decisionActionSchema = z.enum(["dismiss", "hide", "restore", "warn", "suspend", "lift"]);
export const CLOSING_ACTIONS = ["dismiss", "hide", "warn", "suspend"] as const satisfies readonly DecisionAction[];
/** What the moderator had seen: every report ever made about the item, every decision on it, and every suspend or lift of its writer in any case. */
const seenSchema = z.strictObject({ reports: count.min(1), decisions: count, suspensions: count });

const personCommand = <K extends string>(kind: K) => z.strictObject({ kind: z.literal(kind), memberId: id });
export const safetyCommandSchema = z.discriminatedUnion("kind", [
  personCommand("block"), personCommand("unblock"), personCommand("mute"), personCommand("unmute"),
  z.strictObject({ kind: z.literal("report"), item: reportedItemSchema, reason: reasonSchema, note: words.nullable() }),
  /** `note` is the moderator's own reason. Only moderators read it; the person concerned is told the action and the rule. */
  z.strictObject({ kind: z.literal("decide"), item: reportedItemSchema, decision: decisionSchema, note: words, seen: seenSchema }),
]).refine((command) => command.kind !== "report" || command.reason !== "other" || command.note !== null);
export type SafetyCommand = z.infer<typeof safetyCommandSchema>;

/** What a screen sends. `accountId` is the account whose page it is: it can only stop the command, never choose whose it is. */
export const safetyRequestSchema = z.strictObject({ version: z.literal(1), accountId: id, operationKey: id, command: safetyCommandSchema });
export type SafetyRequest = z.infer<typeof safetyRequestSchema>;

const answered = { version: z.literal(1), operationKey: id, replayed: z.boolean() };
/** `unchanged`: it was already so. A second report of the same version, or a fourth of the item, is `unchanged` and names the newest one that waits. */
const outcome = z.enum(["done", "unchanged"]);
export const safetyResultSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...answered, kind: z.enum(["block", "unblock", "mute", "unmute"]), memberId: id, outcome }),
  z.strictObject({ ...answered, kind: z.literal("report"), item: reportedItemSchema, reportId: id, outcome }),
  z.strictObject({ ...answered, kind: z.literal("decide"), item: reportedItemSchema, action: decisionActionSchema, decisionId: id }),
]);
export type SafetyResult = z.infer<typeof safetyResultSchema>;

/** Whether an answer proves that this request was carried out. Any other answer leaves the outcome unknown. */
export function matchesSafetyResult({ operationKey, command }: SafetyRequest, result: SafetyResult): boolean {
  if (result.operationKey !== operationKey || result.kind !== command.kind) return false;
  if ("memberId" in command) return "memberId" in result && result.memberId === command.memberId;
  return "item" in result && result.item.kind === command.item.kind && result.item.id === command.item.id
    && (command.kind !== "decide" || (result.kind === "decide" && result.action === command.decision.action));
}

/**
 * 50 rows a page: a person's own lists newest first, a case's reports in the order of their numbers. `next` is opaque: send
 * it back as `after` for the next page.
 */
const pageOf = <T extends z.ZodType>(row: T) => z.strictObject({ rows: z.array(row).max(50), next: z.string().min(1).max(200).nullable() });
const nameSchema = z.strictObject({ memberId: id, handle: z.string().min(1), displayName: z.string().min(1) });
const heldSchema = z.strictObject({ memberId: id, name: nameSchema.omit({ memberId: true }).nullable(), at });
/** Words already stored. A read never refuses them, so one odd row can't close a page or a case. */
const storedWords = z.string();
/**
 * `waiting`: still open. Once decided, the first of these that fits. `acted`: the item is hidden now, or a hide, warn or suspend
 * closed the report and no moderator took that back; a suspension that ran out still counts, and so does a lifted one on an item that
 * `isUnsigned`. `reversed`: a moderator took it back.
 * `not_acted`: dismissed. `decidedAt` is when the report was closed. The report never shows the item or who made it.
 */
const myReportSchema = z.strictObject({
  reportId: id, kind: reportableKindSchema, reason: reasonSchema, note: storedWords.nullable(), at,
  outcome: z.enum(["waiting", "acted", "not_acted", "reversed"]), decidedAt: at.nullable(),
});
const suspensionSchema = z.strictObject({ rule: reasonSchema, at, until: at.nullable() });
/** What was decided about something this person wrote. A dismissed report is never told. */
const noticeSchema = z.strictObject({
  decisionId: id, action: decisionActionSchema.exclude(["dismiss"]), kind: reportableKindSchema, madeAt: at.nullable(),
  rule: reasonSchema.nullable(), until: at.nullable(), at,
});
/** `reasons`, `firstAt` and `lastAt` cover the open reports, or every report when none is open. */
const caseRowSchema = z.strictObject({
  item: reportedItemSchema, itemState: z.enum(["visible", "hidden", "deleted"]), about: nameSchema.nullable(),
  openReports: count, reasons: z.array(z.strictObject({ reason: reasonSchema, count: count.min(1) })), firstAt: at, lastAt: at,
});

/**
 * Every read, by the `view` the route takes. Each is for the signed-in person only.
 * `relation` says what the caller did, never what the other person did, and answers the same for an id that doesn't exist.
 * `desk` and `case` are for moderators. The desk leaves out every case `reviewRefusal` refuses this moderator, without saying so. Open cases
 * come longest-waiting first, decided ones latest decision first. A case does not say who reported it, and shows the reported
 * item only, never the chat or the list around it. `about` wrote it: null for a kind in `SHARED_KINDS`, or once that profile is closed.
 * `writtenAs` is the producer's page that readers see on it in place of that person, by its name now, and null when there is none.
 * Nothing else says so: anybody can write a page's name in their own words, so a copy holds only what was written.
 */
export const SAFETY_VIEWS = {
  standing: z.strictObject({ moderator: z.boolean(), suspension: suspensionSchema.nullable() }),
  relation: z.strictObject({ memberId: id, blocked: z.boolean(), muted: z.boolean() }),
  blocks: pageOf(heldSchema),
  mutes: pageOf(heldSchema),
  reports: pageOf(myReportSchema),
  notices: pageOf(noticeSchema),
  desk: pageOf(caseRowSchema),
  case: z.strictObject({
    ...caseRowSchema.shape, writtenAs: z.strictObject({ pageId: id, name: storedWords }).nullable().default(null), seen: seenSchema, suspensions: z.array(suspensionSchema), actions: z.array(decisionActionSchema),
    /** The newest 20 different versions of the item that were reported, each by its latest report, oldest first. `at` is that report's time. */
    copies: z.array(z.strictObject({ at, text: storedWords, photoIds: z.array(id) })).min(1).max(20),
    reports: pageOf(z.strictObject({ reportId: id, reason: reasonSchema, note: storedWords.nullable(), at, open: z.boolean() })),
    /** The newest 200, oldest first. `by` is the profile that decided: null once it is closed, also when that person joins again. */
    decisions: z.array(z.strictObject({
      decisionId: id, action: decisionActionSchema, rule: reasonSchema.nullable(), until: at.nullable(), note: storedWords, at, by: nameSchema.nullable(),
    })).max(200),
  }),
} as const;
export type SafetyView = keyof typeof SAFETY_VIEWS;
export type SafetyRead<V extends SafetyView> = z.infer<(typeof SAFETY_VIEWS)[V]>;
/** A read as the route answers it, with the signed-in account it was made for. */
export const safetyViewAnswerSchema = <V extends SafetyView>(view: V) =>
  z.strictObject({ version: z.literal(1), accountId: id, view: z.literal(view), body: SAFETY_VIEWS[view] });

/** Every refusal, with the status and the plain message a route answers. The database raises the code. */
export const SAFETY_REFUSALS = {
  SETUP_AUTH_REQUIRED: SETUP_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: { status: 403, message: "This account is turned off, so nothing was changed." },
  [ACCOUNT_CHANGED]: { status: 409, message: "Someone else is signed in on this device now, so nothing was saved." },
  /** In the order People's standing helper gives them. */
  PEOPLE_NOT_JOINED: PEOPLE_REFUSALS.PEOPLE_NOT_JOINED,
  PEOPLE_AGE_NEEDED: PEOPLE_REFUSALS.PEOPLE_AGE_NEEDED,
  PEOPLE_CONSENT_NEEDED: PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED,
  SAFETY_SUSPENDED: { status: 403, message: "Your account is suspended, so you can't do this now. You can still read, export your data and leave." },
  SAFETY_NOT_OPEN: { status: 403, message: "This part of Terroir isn't open yet." },
  SAFETY_SLOW_DOWN: { status: 429, message: "You've done this many times in the last hour. Try again later." },
  SAFETY_REQUEST_INVALID: { status: 400, message: "Something in this request isn't right. Nothing was saved." },
  SAFETY_KEY_CONFLICT: { status: 409, message: "This request was already used for something else. Nothing new was saved." },
  /** One answer for missing, deleted, hidden, private and blocked. */
  SAFETY_NOT_FOUND: { status: 404, message: "We can't find that. It may have been removed." },
  SAFETY_SELF: { status: 400, message: "You can't do this to yourself." },
  SAFETY_NOT_MODERATOR: { status: 403, message: "Only moderators can open this." },
  SAFETY_CASE_CHANGED: { status: 409, message: "This case changed after you opened it. Nothing was saved. Look at it again." },
  SAFETY_ACTION_UNAVAILABLE: { status: 409, message: "That can't be done to this case now. Nothing was saved." },
} as const satisfies Record<string, { status: number; message: string }>;
export type SafetyRefusalCode = keyof typeof SAFETY_REFUSALS;
export function isSafetyRefusal(code: string): code is SafetyRefusalCode {
  return Object.hasOwn(SAFETY_REFUSALS, code);
}

export type SafetyAnswer<T> = { ok: true; value: T } | { ok: false; refusal: SafetyRefusalCode };
export type SafetyQuery =
  | { view: "standing" }
  | { view: "relation"; memberId: string }
  | { view: "blocks" | "mutes" | "reports" | "notices"; after?: string }
  | { view: "desk"; state: "open" | "decided"; after?: string }
  | { view: "case"; item: ReportedItem; after?: string };

/** One signed-in person's way in. The session says who is asking; no method takes an actor. The fake and the adapter both implement it. */
export interface SafetyPort {
  run(request: SafetyRequest): Promise<SafetyAnswer<SafetyResult>>;
  read<Q extends SafetyQuery>(query: Q): Promise<SafetyAnswer<SafetyRead<Q["view"]>>>;
}
