import { z } from "zod";

import { pageMarkSchema } from "@/domains/pilot/page-mark";
import { NAME_FORBIDDEN } from "@/domains/pilot/people/port";
import { hasLoneSurrogate } from "@/domains/pilot/receiving/text-rules";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

/**
 * Learn port, lane L14: short lessons, and which ones a person has finished. It is also the request to lane S for the
 * `lessons` migration, which comes after the ones for Safety, wine pages and producer pages. The schemas say what goes in and
 * comes out. What the database must hold and do beyond them:
 *
 * Lessons. `lessons` holds who a lesson is by, when it was first published, and whether it was removed, when and by which member
 *   id. `lesson_versions` holds each version from 1 up: its content with its wines, its change note, its time and the member id
 *   that published it. So the Story lane can tell since when a lesson names a wine. Each publish adds one version. None is ever
 *   changed after that, except that `remove` wipes them all. Readers get the newest. There are no drafts here: the page keeps
 *   those until publishing. A version is published with at least one source, so the last one can't be taken away. Dropping a
 *   source, or the address of one that is gone, is a new version like any other change.
 * Authors. A lesson is by Terroir or by a producer page, never by a person, and that never changes. A moderator writes for
 *   Terroir and may change every lesson of Terroir's. For a page the producers lane has the rules: its `assert_page_act(actor,
 *   page, 'teach')` wants a place on the team that runs the page now, a page that isn't hidden, and last the switch of
 *   `producer_page`. While that is off, the answer here is SAFETY_NOT_OPEN too. Its other refusals are LEARN_NOT_AUTHOR. The row
 *   keeps the team that published the lesson. Any manager of that team may change it, and so may the writer who published version
 *   1, under that very member id, while the team still runs the page (`mayChange` of the producers' port). A later team never
 *   may. The lessons in `authoring` go by the role and `mayChange` alone, and so does `remove` but for a suspension (see
 *   Writing). So both work while the page is hidden too. The page's history gets `lesson_written`, `lesson_changed` or
 *   `lesson_deleted` in the same transaction, by `note_page_act` with the lesson's id, and nothing for an `unchanged`. No
 *   answer here says which person wrote, changed or removed a lesson.
 * Readers. A lesson is for everyone, so nobody's block, follow or consent changes who sees it: it is one of Safety's
 *   `SHARED_KINDS`. `can_see` says no when it was removed, when a moderator hid it, and when it is by a page and the producers'
 *   `page_shows(page, team)` says no for the team that published it: the page is hidden, or that team's claim was false, whoever
 *   runs the page now. All of these, and an id that never existed, are LEARN_NOT_FOUND. `page_name` names a page.
 * Wines. A lesson names wine pages, each with an edition when it is about one vintage. Saving passes each to `wine_now` of the
 *   wines lane, stores what that answers and drops the doubles. No answer means that the page or the vintage isn't there or is
 *   hidden: LEARN_WINE_NOT_FOUND. Every read follows later merges and drops the doubles that they make, with `wine_ids` and
 *   `wine_edition_ids` to find the lessons of a wine and `name_wine` to name one. A wine that `name_wine` doesn't name is left
 *   out. The author can't see that one, so `revise` keeps it: after the wines it was sent come those of the newest version that
 *   `wine_now` doesn't answer for, as they were stored and up to the limit. This goes by the moment of saving. So a wine that
 *   came back while the form was open goes. One that was hidden meanwhile is LEARN_WINE_NOT_FOUND while the form still sends it,
 *   and stays once the form leaves it out.
 * Progress. `lesson_progress` holds one row per member id and lesson: the version finished and when. Nobody else sees it, no
 *   count is shown, and a trigger deletes it when the profile closes. A new version leaves a lesson finished: the page says that
 *   it changed since (`progressOf`). Finishing the newer one moves the row up and gives it a new time. The same version again, or
 *   an older one, changes nothing. `finish` needs a member with a current age answer who can see the lesson, and nothing else,
 *   because it shares nothing: consent, suspension, a switch and an allowance are not asked. A visitor's progress is kept
 *   nowhere: the page offers to sign in.
 * Writing. `publish` and `revise` ask `assert_can_act(actor, 'write_lesson', 'lesson')`. `remove` asks no switch, age, consent or
 *   allowance. A suspension refuses it for a lesson of Terroir's, because a suspended moderator may not moderate, and for a page's
 *   lesson whose version 1 a colleague published. The member who published version 1 can still take it back. The producers lane
 *   has the same rule for posts. It wipes the content and the note of every version, for good. The rest of the rows stays.
 * Order of checks. The account, a joined profile, the operation key. Then LEARN_NOT_AUTHOR, for any id, real or not, and before
 *   any wait, so that whoever may not write waits for nothing and can't tell from a wait that a lesson exists. For a page's
 *   lesson `revise` and `remove` ask `page_role` and `mayChange` here. Then the locks (`lock_item`): for `publish`, `revise` and
 *   `remove` the page, when it is for one, and then for `revise` and `remove` the lesson, as a report and a decision lock it.
 *   `finish` takes neither. Then the same once more, because the role may have changed meanwhile, and only then `assert_page_act`
 *   for `publish` and `revise`, so that the page's switch tells nobody else whose lesson an id is. Then `assert_can_act`, once
 *   and after all that waits, so that a suspension which came meanwhile counts too. For `finish` and `remove` the lines above
 *   take its place. Then LEARN_NOT_FOUND, but never for `remove`, which is `done` for a hidden lesson and `unchanged` for a
 *   removed one; LEARN_REQUEST_INVALID, for a `finish` of a version that was never published; LEARN_LESSON_CHANGED;
 *   LEARN_SOURCE_NEEDED; LEARN_WINE_NOT_FOUND.
 * Safety. The migration adds the switch `lesson`, off, the allowance below, and the kind to these helpers. `item_facts` is
 *   shared, by whoever published the newest version, and deleted once it was removed. Its words are all that a reader gets: the
 *   author, title, summary, sections, sources, the wines by name and every note that `changes` shows. It has no photos.
 *   `could_open` answers what `can_see` does. `is_party` is yes for whoever published any version, and for a page's lesson also
 *   for whoever the producers lane calls a party to that page. Being a moderator is not being a party to Terroir's lessons, or
 *   nobody could judge one.
 */

const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Always UTC, always microseconds, as in `people/port.ts`. */
const at = z.iso.datetime({ precision: 6 });
const versionNumber = z.number().int().min(1).max(1_000_000);

export const LESSON_LIMITS = {
  title: 100, summary: 200, heading: 80, text: 2000, note: 300, sourceTitle: 200, sourceBy: 120, url: 500, sections: 8, sources: 12, wines: 12,
} as const;
/** The row this migration adds to `write_allowances`. Each `publish` and `revise` that isn't refused uses one, an `unchanged` one too. */
export const LESSON_HOURLY_ALLOWANCE = { write_lesson: 20 } as const;

/* ---------------------------------------------------------------- What a lesson holds */

/** One line with a letter or a digit in it, and nothing that hides or turns its words round. Trimmed here; the database refuses it untrimmed. */
const line = (max: number) => z.string().trim().min(1).max(max)
  .refine((text) => /[\p{L}\p{Nd}]/u.test(text) && !NAME_FORBIDDEN.test(text) && !hasLoneSurrogate(text));
/** Plain words, shown as text and never as HTML or Markdown. Line breaks (U+000A) are fine, other control characters are not. */
const words = (max: number) => z.string().trim().min(1).max(max)
  .refine((text) => /[\p{L}\p{Nd}]/u.test(text) && !hasLoneSurrogate(text) && !/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(text));
/** https, a host with a dot in small ASCII letters that is no IP address, no name, password or port, then printable ASCII. The database uses the same pattern. */
export const SOURCE_URL = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*([/?#][!-~]*)?$/;
const storedUrl = z.string().max(LESSON_LIMITS.url).regex(SOURCE_URL);
const typedUrl = z.string().trim().max(LESSON_LIMITS.url).transform((text) => (URL.canParse(text) ? new URL(text).href : text)).pipe(storedUrl);

/** `by` is who wrote or published it. `url` is null for a book, and for a page that is gone. */
export const lessonSourceSchema = z.strictObject({ title: line(LESSON_LIMITS.sourceTitle), by: line(LESSON_LIMITS.sourceBy), url: typedUrl.nullable() });
export type LessonSource = z.infer<typeof lessonSourceSchema>;
/* Until `wines/port.ts` is on `main`: its `pickedWineSchema` and `namedWineSchema`, field for field. They become imports then. */
/** `editionId` null: about the wine, whatever the vintage. */
export const lessonWineSchema = z.strictObject({ wineId: id, editionId: id.nullable() });
export type LessonWine = z.infer<typeof lessonWineSchema>;
const namedWineSchema = z.strictObject({
  ...lessonWineSchema.shape, producer: z.string().min(1), name: z.string().min(1),
  vintage: z.union([z.number().int().min(1800).max(2200), z.literal("non_vintage")]).nullable(),
  style: z.enum(["red", "white", "rose", "sparkling", "dessert", "fortified"]).nullable(),
});
export type NamedWine = z.infer<typeof namedWineSchema>;
const distinct = (wines: readonly LessonWine[]) => new Set(wines.map(({ wineId, editionId }) => `${wineId} ${editionId}`)).size === wines.length;

/** An empty `sources` is LEARN_SOURCE_NEEDED and not a malformed request, so the page can say what is missing. */
export const lessonContentSchema = z.strictObject({
  title: line(LESSON_LIMITS.title), summary: line(LESSON_LIMITS.summary),
  sections: z.array(z.strictObject({ heading: line(LESSON_LIMITS.heading), text: words(LESSON_LIMITS.text) })).min(1).max(LESSON_LIMITS.sections),
  sources: z.array(lessonSourceSchema).max(LESSON_LIMITS.sources), wines: z.array(lessonWineSchema).max(LESSON_LIMITS.wines).refine(distinct),
});
export type LessonContent = z.infer<typeof lessonContentSchema>;
/** What changed, in one line, for people who finished an earlier version. */
export const lessonNoteSchema = line(LESSON_LIMITS.note);

/* ---------------------------------------------------------------- Commands: the body of POST /api/pilot/learn */

const writeAsSchema = z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("terroir") }), z.strictObject({ kind: z.literal("producer"), pageId: id })]);
export type WriteAs = z.infer<typeof writeAsSchema>;

export const learnCommandSchema = z.discriminatedUnion("kind", [
  /** `version` is the one the person read. One that was never published is LEARN_REQUEST_INVALID. */
  z.strictObject({ kind: z.literal("finish"), lessonId: id, version: versionNumber }),
  /** Goes by the person's own row alone, so it also works for a lesson that is gone, and answers the same for any id. */
  z.strictObject({ kind: z.literal("unfinish"), lessonId: id }),
  z.strictObject({ kind: z.literal("publish"), author: writeAsSchema, content: lessonContentSchema }),
  /** The whole new content. The same content again, with the wines as readers get them now, is `unchanged` and adds no version. */
  z.strictObject({ kind: z.literal("revise"), lessonId: id, expectedVersion: versionNumber, note: lessonNoteSchema, content: lessonContentSchema }),
  /** A second one is `unchanged`. A lesson that a moderator hid can be removed too. */
  z.strictObject({ kind: z.literal("remove"), lessonId: id }),
]);
export type LearnCommand = z.infer<typeof learnCommandSchema>;

/**
 * What a screen sends. `accountId` is the account the page shows: it can only stop the command (ACCOUNT_CHANGED). The same key with
 * the same command gives the first answer again with `replayed: true`. The same key with another command is LEARN_KEY_CONFLICT.
 */
export const learnRequestSchema = z.strictObject({ version: z.literal(1), accountId: id, operationKey: id, command: learnCommandSchema });
export type LearnRequest = z.infer<typeof learnRequestSchema>;

const versionAtSchema = z.strictObject({ version: versionNumber, at });
const answered = { version: z.literal(1), operationKey: id, replayed: z.boolean(), lessonId: id, outcome: z.enum(["done", "unchanged"]) };
export const learnResultSchema = z.discriminatedUnion("kind", [
  /** `finished` is what is kept now. It can name a newer version than the command did, and then nothing changed. */
  z.strictObject({ ...answered, kind: z.literal("finish"), finished: versionAtSchema }),
  z.strictObject({ ...answered, kind: z.literal("unfinish") }),
  /** The version that readers get now, and since when. */
  z.strictObject({ ...answered, kind: z.literal("publish"), published: versionAtSchema }),
  z.strictObject({ ...answered, kind: z.literal("revise"), published: versionAtSchema }),
  z.strictObject({ ...answered, kind: z.literal("remove") }),
]);
export type LearnResult = z.infer<typeof learnResultSchema>;

/** Whether an answer proves that this request was carried out. Any other answer leaves the outcome unknown: keep the request and send it again. */
export function matchesLearnResult({ operationKey, command }: LearnRequest, result: LearnResult): boolean {
  return result.operationKey === operationKey && result.kind === command.kind && (command.kind === "publish" || result.lessonId === command.lessonId);
}

/* ---------------------------------------------------------------- Reads: the query of GET /api/pilot/learn */

const after = pageMarkSchema.optional();
export const learnQuerySchema = z.discriminatedUnion("view", [
  /**
   * Every lesson, or those that name one wine. With an edition: those about the wine whatever the vintage, and about that one.
   * A merged page answers for the page it went into. A wine or a vintage that is hidden or not there has no lessons, and nothing says why.
   */
  z.strictObject({ view: z.literal("lessons"), wineId: id.optional(), editionId: id.optional(), after })
    .refine(({ wineId, editionId }) => editionId === undefined || wineId !== undefined),
  z.strictObject({ view: z.literal("lesson"), id }),
  z.strictObject({ view: z.literal("finished"), after }),
  z.strictObject({ view: z.literal("authoring"), after }),
]);
export type LearnQuery = z.infer<typeof learnQuerySchema>;

/**
 * Newest first, then by lesson id, 50 a page. `next` is opaque: send it back as `after`. So a page repeats and loses nothing. Only in
 * `finished` can a row move: a lesson finished again meanwhile goes to the top, which is a fresh first page.
 */
const pageOf = <T extends z.ZodType>(row: T) => z.strictObject({ rows: z.array(row).max(50), next: z.string().min(1).max(200).nullable() });
/** Words already stored. A read never refuses them, so one odd row can't close a page. An address is checked again, because it becomes a link. */
const stored = z.string();
/** Who a lesson is by, for every reader. A screen always labels a producer's. */
export const lessonAuthorSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("terroir") }), z.strictObject({ kind: z.literal("producer"), pageId: id, name: z.string().min(1) }),
]);
export type LessonAuthor = z.infer<typeof lessonAuthorSchema>;
/** `publishedAt` is version 1's time and orders the lists. `version` is the newest, out since `changedAt`. */
const published = { lessonId: id, author: lessonAuthorSchema, version: versionNumber, publishedAt: at, changedAt: at };
/** `finished` is the reader's own, and null for a visitor. */
const lessonRowSchema = z.strictObject({ ...published, title: stored, summary: stored, finished: versionAtSchema.nullable() });
export type LessonRow = z.infer<typeof lessonRowSchema>;

/**
 * Every read, by the `view` the route takes. `lessons` and `lesson` are open to visitors after the age check. `finished` and
 * `authoring` are the member's own, and need no age answer.
 */
export const LEARN_VIEWS = {
  lessons: pageOf(lessonRowSchema),
  lesson: z.strictObject({
    ...published, title: stored, summary: stored,
    sections: z.array(z.strictObject({ heading: stored, text: stored })).min(1),
    sources: z.array(z.strictObject({ title: stored, by: stored, url: storedUrl.nullable() })).min(1),
    /** Under the ids that stand now. */
    wines: z.array(namedWineSchema).max(LESSON_LIMITS.wines),
    /** The newest 20 change notes, newest first. Version 1 has none. */
    changes: z.array(z.strictObject({ version: versionNumber.min(2), at, note: stored })).max(20),
    /** Null for a visitor and for an account that has not joined: they can't finish a lesson. `canChange` goes by right alone, as `authoring` does. */
    mine: z.strictObject({ finished: versionAtSchema.nullable(), canChange: z.boolean() }).nullable(),
  }),
  /** Latest finished first. `lesson` is null once nobody can open it any more. */
  finished: pageOf(z.strictObject({ lessonId: id, finished: versionAtSchema, lesson: z.strictObject({ author: lessonAuthorSchema, title: stored, version: versionNumber }).nullable() })),
  /**
   * `authors` is for whom this person may write: Terroir for a moderator, and each page that gives them a role and isn't hidden.
   * The rows are the lessons they may change or remove, without the removed ones. Neither: this person writes no lessons. No
   * switch, age, consent or suspension is asked here: publishing asks, and removing asks about a suspension. `title` is null
   * while a moderator hides the lesson itself. While a moderator hides its page, the page isn't in `authors`, and the titles and
   * the page's name stay here, taken from the page and not from `page_name`, because only its own team gets these rows: nobody
   * should have to guess which lesson they remove. Either way it can only be removed then.
   */
  authoring: pageOf(z.strictObject({ ...published, title: stored.nullable() })).extend({ authors: z.array(lessonAuthorSchema) }),
} as const;
export type LearnView = keyof typeof LEARN_VIEWS;
export type LearnRead<V extends LearnView> = z.infer<(typeof LEARN_VIEWS)[V]>;
/** A read as the route answers it, with the signed-in account it was made for: null for a visitor. An account that has not joined is named too. */
export const learnViewAnswerSchema = <V extends LearnView>(view: V) =>
  z.strictObject({ version: z.literal(1), accountId: id.nullable(), view: z.literal(view), body: LEARN_VIEWS[view] });

/** What a screen says about a lesson. `changed` still counts as finished: there is a newer version than the one this person read. */
export function progressOf(version: number, finished: { version: number } | null): "open" | "finished" | "changed" {
  if (finished === null) return "open";
  return finished.version < version ? "changed" : "finished";
}

/* ---------------------------------------------------------------- Refusals */

const {
  SETUP_AUTH_REQUIRED, SETUP_ACTOR_DISABLED, PEOPLE_NOT_JOINED, PEOPLE_AGE_NEEDED, PEOPLE_CONSENT_NEEDED, SAFETY_SUSPENDED, SAFETY_NOT_OPEN, SAFETY_SLOW_DOWN,
} = SAFETY_REFUSALS;
/** Every refusal, with the status and the plain message a route answers. The database raises the code as its message. */
export const LEARN_REFUSALS = {
  SETUP_AUTH_REQUIRED, SETUP_ACTOR_DISABLED, [ACCOUNT_CHANGED]: SAFETY_REFUSALS[ACCOUNT_CHANGED],
  PEOPLE_NOT_JOINED, PEOPLE_AGE_NEEDED, PEOPLE_CONSENT_NEEDED, SAFETY_SUSPENDED, SAFETY_NOT_OPEN, SAFETY_SLOW_DOWN,
  LEARN_REQUEST_INVALID: { status: 400, message: "Something in this request isn't right. Nothing was saved." },
  LEARN_KEY_CONFLICT: { status: 409, message: "This request was already used for something else. Nothing new was saved." },
  LEARN_NOT_FOUND: { status: 404, message: "We can't find that lesson. It may have been removed." },
  LEARN_NOT_AUTHOR: { status: 403, message: "You can't write or change this lesson. Nothing was saved." },
  LEARN_LESSON_CHANGED: { status: 409, message: "This lesson changed after you opened it. Nothing was saved. Look at it again." },
  LEARN_SOURCE_NEEDED: { status: 422, message: "Add at least one source. Nothing was published." },
  LEARN_WINE_NOT_FOUND: { status: 422, message: "We can't find one of these wines any more. Take it off or choose it again. Nothing was published." },
} as const satisfies Record<string, { status: number; message: string }>;
export type LearnRefusalCode = keyof typeof LEARN_REFUSALS;
export function isLearnRefusal(code: string): code is LearnRefusalCode {
  return Object.hasOwn(LEARN_REFUSALS, code);
}

/* ---------------------------------------------------------------- What the fake and the real adapter both provide */

export type LearnAnswer<T> = { ok: true; value: T } | { ok: false; refusal: LearnRefusalCode };
/** Made for one reader, signed in or a visitor: no method takes an actor. A fault that is not a refusal is thrown. */
export interface LearnPort {
  run(request: LearnRequest): Promise<LearnAnswer<LearnResult>>;
  read<Q extends LearnQuery>(query: Q): Promise<LearnAnswer<LearnRead<Q["view"]>>>;
}

/**
 * The functions. A command or a query is its JSON as above, without `version`, `accountId` and `operationKey`.
 *   To `authenticated`, who is read from the verified token: `save_lesson_progress(p_operation_key uuid, p_command jsonb)` for `finish`
 *   and `unfinish`; `write_lesson(p_operation_key uuid, p_command jsonb)` for the other three; `read_lessons(p_query jsonb)` for
 *   `lessons` and `lesson`, which first raises PEOPLE_NOT_JOINED or PEOPLE_AGE_NEEDED; `read_my_lessons(p_query jsonb)` for
 *   `finished` and `authoring`, which raises only the first.
 *   To `service_role` alone: `public_lessons(p_query jsonb)` for `lessons` and `lesson`, for a visitor, and for an account that has not
 *   joined or is turned off, after Platform's age check.
 *   Each read answers `learnViewAnswerSchema`. `public_lessons` leaves `accountId` null, and the route puts in the account that is signed in.
 */
