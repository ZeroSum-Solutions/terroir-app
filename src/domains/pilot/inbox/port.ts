import { z } from "zod";

import { PEOPLE_REFUSALS, personSchema } from "@/domains/pilot/people/port";
import { SETUP_REFUSALS } from "@/domains/setup/onboarding-contract";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import { NOTICE_KINDS } from "./rules";

/**
 * Inbox port, lane L10: the notices. It is also the request to lane S, for the migration that comes before the first lane that
 * gives a notice. `./rules` holds the table of notices. The next change adds the chats between two people to this file, and
 * asks for no table yet.
 * What the database must hold and do beyond the types here:
 *
 * NOTICES. A notice says who did what to which thing, and never holds a word anybody wrote, a club's or a page's name included.
 * notify(p_to uuid, p_by uuid, p_kind text, p_about uuid, p_opens uuid) returns void, internal. A lane's function calls it in
 *   its own transaction. `p_to` and `p_by` are member ids. `p_by` is the person behind it, also where the reader is not told
 *   who that is, and null only where NOTICE_KINDS says `nobody`. `p_about` is the thing itself and `p_opens` the page a tap
 *   opens, of the two kinds given there. A follow has neither. It does nothing when the two are the same person, when either
 *   has blocked the other, when `p_to` has muted `p_by`, or when the profile of `p_to` is closed. It never refuses for those,
 *   so the caller's command goes on. Ids that don't fit the kind are a fault and not a refusal, and the table checks the same,
 *   because one such row would make the whole list unreadable.
 * One row for each (to, by, kind, about), for good, where null equals null. Given again it is one notice still, and `again` in
 *   NOTICE_KINDS says if it takes the new time, and so is new again: `never`, so liking twice tells somebody once; `hourly`,
 *   when its time is an hour old, for what waits for an answer; `always`, for a tasting that moves twice.
 * forget_notice(p_to uuid, p_by uuid, p_kind text, p_about uuid) returns void, internal: what a person took back leaves the
 *   list. A row that the reader had seen, by their mark, stays for `notify` to bring back with its time. One that they had not
 *   seen is deleted, so that giving it again is new and they do hear of it. A thing that is gone needs no call: `can_see` says
 *   no to it.
 * The list asks again on every read, and leaves out a notice while `can_see` says no to its `about`, or the profile of `by` is
 *   closed. Where `by` is named, also while either has blocked the other, the reader has muted `by`, or `by` can't be named
 *   (`personSchema` is not `member`). Not for the others: a mute would tell who it was. Nothing says that one is left out. So
 *   the lane that gives a notice sees to it that its reader passes `can_see` for as long as it matters: somebody with an open
 *   invitation to a private club, or both sides of a listing that is sold.
 * Order. `notify`, `forget_notice`, `mark_notices_seen` and the closing of a profile take one lock on the notices of that
 *   member id, as the last of their locks, and only then look at the profile and the time. A function that gives or forgets
 *   notices of several people goes in the order of their member ids, also a yes to a follow, which does one of each. So nothing
 *   arrives behind a mark, or after the profile has closed. Closing deletes them.
 * Follows. People's functions land before this, so this migration replaces them to give the notices. A follow that needs no yes
 *   gives `followed`, also when it was a request before and the profile has opened since. One that has to wait gives
 *   `follow_asked`. A follow that changes nothing gives nothing. The answer yes gives `follow_accepted` to the one who asked.
 *   `follow_asked` is forgotten once the request is answered or ended in any way, and the other two when the follow ends, by a
 *   block too. When a profile closes nothing is forgotten one by one: notices to it are deleted, and those by it are left out
 *   as it is.
 * To `authenticated`: read_my_notices, mark_notices_seen.
 */
export { NOTICE_KINDS } from "./rules";

const one = z.literal(1);
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Always UTC, always microseconds, as in `people/port.ts`: `YYYY-MM-DD"T"HH24:MI:SS.US"Z"`. */
const moment = z.iso.datetime({ precision: 6 });
const cursor = z.string().min(1).max(200);

export const INBOX_PAGE = 50;

/* ---------------------------------------------------------------- Commands: the body of POST /api/pilot/inbox */

export const inboxCommandSchema = z.discriminatedUnion("kind", [
  /**
   * Notices up to this time are not new any more: the `at` of the newest one on the page. A time still to come counts as now.
   * The mark only moves forward, and `unchanged` says that it was there already. It asks for a joined member and no more: not for
   * age, consent or standing.
   */
  z.strictObject({ kind: z.literal("notices_seen"), until: moment }),
]);
export type InboxCommand = z.infer<typeof inboxCommandSchema>;

/**
 * `accountId` is the account the page shows. It can only stop the command (ACCOUNT_CHANGED), never choose whose it is. The
 * answer carries the `operationKey` back. No key is kept, because doing this command twice changes nothing, so `replayed` is
 * always false.
 */
export const inboxRequestSchema = z.strictObject({ version: one, accountId: uuid, operationKey: uuid, command: inboxCommandSchema });
export type InboxRequest = z.infer<typeof inboxRequestSchema>;

const answered = { version: one, operationKey: uuid, replayed: z.boolean() };
const outcome = z.enum(["done", "unchanged"]);
export const inboxResultSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...answered, kind: z.literal("notices_seen"), outcome }),
]);
export type InboxResult = z.infer<typeof inboxResultSchema>;

/** Whether an answer proves that this request was carried out. */
export function matchesInboxResult({ operationKey, command }: InboxRequest, result: InboxResult): boolean {
  return result.operationKey === operationKey && result.kind === command.kind;
}

/* ---------------------------------------------------------------- Reads: the query of GET /api/pilot/inbox */

/** `after` is a cursor that an answer gave. It says nothing to a page. */
export const inboxQuerySchema = z.discriminatedUnion("view", [
  z.strictObject({ view: z.literal("notices"), after: cursor.optional() }),
]);
export type InboxQuery = z.infer<typeof inboxQuerySchema>;

const page = { version: one, accountId: uuid };
const next = cursor.nullable();
const read = <V extends InboxQuery["view"], T extends z.ZodRawShape>(view: V, body: T) => z.strictObject({ ...page, view: z.literal(view), ...body });

export type NoticeKind = keyof typeof NOTICE_KINDS;
export const noticeKindSchema = z.enum(Object.keys(NOTICE_KINDS) as [NoticeKind, ...NoticeKind[]]);
const noticeSchema = z.strictObject({
  noticeId: uuid, kind: noticeKindSchema, by: personSchema.nullable(), aboutId: uuid.nullable(), opensId: uuid.nullable(), at: moment, isNew: z.boolean(),
}).refine(({ kind, by, aboutId, opensId }) => {
  const rule = NOTICE_KINDS[kind];
  return (rule.by === "named" ? by?.state === "member" : by === null) && (rule.about === null) === (aboutId === null) && (rule.opens === null) === (opensId === null);
});
export type Notice = z.infer<typeof noticeSchema>;

/**
 * Every answer to a read, by its view. It needs a joined member with a current age answer (PEOPLE_NOT_JOINED,
 * PEOPLE_AGE_NEEDED); consent and suspension are not asked. A page has `INBOX_PAGE` rows. A notice that gets a new time while
 * somebody pages goes to the top, so it can be missing from a later page, and is on the first one when asked again.
 */
export const INBOX_VIEWS = {
  /** Newest first. `isNew`: after the reader's mark. */
  notices: read("notices", { rows: z.array(noticeSchema).max(INBOX_PAGE), next }),
} as const;
export type InboxView = keyof typeof INBOX_VIEWS;
export type InboxRead<V extends InboxView> = z.infer<(typeof INBOX_VIEWS)[V]>;

/* ---------------------------------------------------------------- Refusals */

/**
 * Every refusal, with the status and the plain message a route answers. The database raises the code. For a read, the route
 * leaves out words about saving or changing.
 */
export const INBOX_REFUSALS = {
  SETUP_AUTH_REQUIRED: SETUP_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: { status: 403, message: "This account is turned off." },
  [ACCOUNT_CHANGED]: { status: 409, message: "Someone else is signed in on this device now." },
  PEOPLE_NOT_JOINED: PEOPLE_REFUSALS.PEOPLE_NOT_JOINED,
  PEOPLE_AGE_NEEDED: PEOPLE_REFUSALS.PEOPLE_AGE_NEEDED,
  INBOX_REQUEST_INVALID: { status: 400, message: "Something in this request isn't right. Nothing was changed." },
} as const satisfies Record<string, { status: number; message: string }>;
export type InboxRefusalCode = keyof typeof INBOX_REFUSALS;
export function isInboxRefusal(code: string): code is InboxRefusalCode {
  return Object.hasOwn(INBOX_REFUSALS, code);
}

/* ---------------------------------------------------------------- What the fake and the real adapter both provide */

export type InboxAnswer<T> = { ok: true; value: T } | { ok: false; refusal: InboxRefusalCode };

/** One signed-in person's way in. The session says who is asking; no method takes an actor. A fault that is not a refusal is thrown. */
export interface InboxPort {
  run(request: InboxRequest): Promise<InboxAnswer<InboxResult>>;
  read<V extends InboxView>(query: Extract<InboxQuery, { view: V }>): Promise<InboxAnswer<InboxRead<V>>>;
}
