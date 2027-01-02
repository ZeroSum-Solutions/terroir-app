import { z } from "zod";

import { attachedPhotosSchema, MEDIA_REFUSALS, shownPhotosSchema } from "@/domains/pilot/media/port";
import { pageMarkSchema } from "@/domains/pilot/page-mark";
import { audienceSchema, memberIdSchema, PEOPLE_REFUSALS, personSchema } from "@/domains/pilot/people/port";
import { hasLoneSurrogate } from "@/domains/pilot/receiving/text-rules";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { editionIdSchema, namedWineSchema, pickedWineSchema, VINTAGE_MAX, VINTAGE_MIN, wineIdSchema } from "@/domains/pilot/wines/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

/**
 * Feed port, lane L9: posts, comments, likes, and following producers. It is also the request to lane S for the
 * migrations `posts` and `comments_reactions`. The schemas say what goes in and comes out. What the database must do beyond
 * them stands beside the schema it belongs to. The functions are listed at the end, and `./rules` holds the decisions.
 *
 * WHO SEES A POST. Its audience, one of the four words of `people/port.ts`, and Safety's `can_see`: nobody but the author sees
 *   it through a block, or while consent is withdrawn. While the author's account is turned off nobody does. A post never has a
 *   default audience, so a composer asks each time and marks no answer before the person does.
 * WHO SEES A COMMENT. Whoever sees the post, minus those whom a block separates from the person who wrote the comment. A block
 *   between that person and the post's author closes it to every reader. A post that was deleted keeps its audience for this,
 *   also when that was because the author's profile closed and whatever became of the account. For `followers` that then leaves
 *   nobody, because follows end with the profile. Withdrawn consent still closes it.
 * ONE ANSWER. Missing, deleted, hidden, private and blocked are the same: FEED_NOT_FOUND, or left out of a list. A list never
 *   says that it left something out. Changing or deleting what isn't one's own is FEED_NOT_FOUND too. It comes before every
 *   refusal that depends on the post, because that would show that it is there: FEED_POST_CHANGED, FEED_POST_EMPTY and
 *   FEED_AUDIENCE_FIXED, and in `change_audience` also FEED_REQUEST_INVALID for a page's post.
 * MUTES. A list with posts or comments by several people leaves out whoever the reader muted. A list of what one person wrote and a
 *   post that is opened by its id don't.
 * ORDER. Newest first by the time of posting, then by id. No other ranking, and nothing says that there is one. An edit moves
 *   nothing. Comments run the other way, oldest first.
 * A PRODUCER'S POST. `follow` of a page is SAFETY_NOT_OPEN until its migration. Readers see the page's name and nobody's. So
 *   nothing about the person who wrote it changes what they see: no block, mute, withdrawn consent, turned-off account or closed
 *   profile. `followers` are those of the page and, for `can_see`, whoever is on the team that runs it now. The post belongs to the
 *   page and stays when its writer leaves; its photos go by Media's rules for their owner. `mayChange` in `producers/port.ts` says
 *   who may change it, which is its writer while they are on that team, and who may delete it, which is a manager too. `own` means
 *   the first here, so it ends when the writer leaves. `records` still lists it for them, and Safety still knows them as its author:
 *   they can't report it. `create_post` and `change_post` ask `assert_page_act(actor, page, 'announce')`, then `assert_can_act`.
 *   `change_audience` and deleting ask only `page_role` and `mayChange`, and deleting a colleague's post also whether the person is
 *   suspended: SAFETY_SUSPENDED, or FEED_NOT_FOUND where they can't read the post. What these refuse with a code that isn't below is
 *   FEED_NOT_FOUND. The post never becomes `only_me`: FEED_REQUEST_INVALID. A page that a moderator hid takes its posts along for
 *   everybody but its team, and a team that lost the page over a false claim takes them along for everybody.
 * FOLLOWING A WINE is watching it, in `story/port.ts`: who watches what, and how much of its story is new. Here it is only read.
 * WHOSE IT IS. Posts, comments, likes and follows hold the member id. When a profile closes, by any path, everything here that
 *   belongs to it, except what was written for a page, is deleted in the same transaction. It is as if its owner had
 *   done it one by one: with the profile gone, nobody could take it down. So "Former member" never stands beside a post or a comment.
 */
export { audienceChange, canReportComment, canSeeComment, type CommentFacts } from "./rules";

const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Always UTC, always microseconds, as in `people/port.ts`. */
const at = z.iso.datetime({ precision: 6 });
const count = z.number().int().min(0).max(1_000_000_000);
const version = z.literal(1);
const postVersion = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const postIdSchema = id;
export const commentIdSchema = id;

export const POST_TEXT_MAX = 5000;
export const COMMENT_TEXT_MAX = 1000;
export const POST_WINES_MAX = 12;
/** A person's words, shown as text and never as HTML. Line breaks (U+000A) stay. The database asks `words_ok` of `member_reports`. */
const words = (most: number) => z.string().trim().min(1).max(most)
  .refine((text) => !hasLoneSurrogate(text) && !/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(text));

/** What can be liked, commented on or reported here, named as `can_see` names it. */
export const feedItemSchema = z.strictObject({ kind: z.enum(["post", "comment"]), id });
export type FeedItem = z.infer<typeof feedItemSchema>;
/** What can be followed here. A person is followed through `people/port.ts`, and a wine is watched through `story/port.ts`. */
export const followTargetSchema = z.strictObject({ kind: z.literal("producer_page"), id });
export type FollowTarget = z.infer<typeof followTargetSchema>;

/* ---------------------------------------------------------------- What a person sends */

/**
 * The wines of a post, in the person's own order: a journey runs from the first to the last. Two vintages of one wine are two
 * wines. The whole list is sent each time, and a wine for which `wine_now` answers nothing is FEED_WINE_NOT_FOUND. What an
 * answer shows comes from `name_wine`, each wine once when two of them were merged since.
 * Each row of `post_items` keeps when the post first named that wine. One that stays keeps its time. One that comes back later
 * starts again. Whether two are the same is asked of `wine_ids` and `wine_edition_ids`, never of a stored id alone.
 */
const postWinesSchema = z.array(pickedWineSchema).max(POST_WINES_MAX)
  .refine((wines) => new Set(wines.map(({ wineId, editionId }) => `${wineId} ${editionId}`)).size === wines.length);
/**
 * What the post's answer named when the person opened it, as `shown` in `media/port.ts`. A wine on the post that is in neither
 * list stays, after the listed ones: a moderator had hidden its page, so the person never saw it. Listed and staying are at most
 * POST_WINES_MAX, and the last of those that stay go first.
 */
const shownWinesSchema = z.array(pickedWineSchema).max(POST_WINES_MAX);

/* ---------------------------------------------------------------- Commands: the body of POST /api/pilot/feed */

const content = { text: words(POST_TEXT_MAX).nullable(), wines: postWinesSchema };

/**
 * Each write that adds or changes something asks `assert_can_act(actor, action, kind)`, with the action and the kind named
 * here. Taking something back never does: no rate, age, consent or suspension refuses it. The one exception is
 * a suspended manager who deletes a colleague's post on a page.
 */
export const feedCommandSchema = z.discriminatedUnion("kind", [
  /**
   * Action `post`, kind `post`. It needs words, a photo or a wine: without any it is FEED_POST_EMPTY. `photos` goes to
   * `attach_media`. A new post showed nothing yet, so its `shown` is empty.
   */
  z.strictObject({ kind: z.literal("create_post"), asPage: id.nullable(), audience: audienceSchema, ...content, photos: attachedPhotosSchema.nullable() })
    .refine(({ asPage, audience, photos }) => (asPage === null || audience !== "only_me") && (photos === null || photos.shown.length === 0)),
  /**
   * Action `post`, kind `post`. The new words and wines as a whole. `photos` null leaves the photos as they are. FEED_POST_EMPTY as
   * above, by what the person listed and the photos they can see.
   */
  z.strictObject({
    kind: z.literal("change_post"), postId: id, expectedVersion: postVersion, ...content, shownWines: shownWinesSchema, photos: attachedPhotosSchema.nullable(),
  }),
  /**
   * Only to a smaller audience, which is taking something back. A larger one is always FEED_AUDIENCE_FIXED: whoever commented wrote
   * for the readers they were told about, and an answer that depended on it would tell the author of a comment they can't see.
   * The same audience is no write: once `expectedVersion` fits, it changes nothing and gives that version.
   */
  z.strictObject({ kind: z.literal("change_audience"), postId: id, expectedVersion: postVersion, audience: audienceSchema }),
  /**
   * The words, the wines, the photos (`detach_media`) and the likes go. The row stays with only its author, its audience and its
   * time (and its page and team, if it has them), so that the comments below it still hang from something. Works on a post that a
   * moderator hid too. What a report copied before is Safety's and stays by its rules, for the desk alone.
   */
  z.strictObject({ kind: z.literal("delete_post"), postId: id }),
  /**
   * Action `comment`, kind `comment`. `replyTo` is any comment on the same post that the person can see. A post
   * never gets more readers, so nobody's words reach any that they weren't told about. A comment can't be changed.
   */
  z.strictObject({ kind: z.literal("add_comment"), postId: id, replyTo: id.nullable(), text: words(COMMENT_TEXT_MAX) }),
  /** One's own, also below a post that one can't open any more. The words and the likes go. The row stays with only its writer, its post and its time. */
  z.strictObject({ kind: z.literal("delete_comment"), commentId: id }),
  /** Action `like`, no kind: it writes nothing that can be reported. The person has to see the item. A second one changes nothing. */
  z.strictObject({ kind: z.literal("like"), item: feedItemSchema }),
  /** It goes by the person's own row alone: the answer is the same for any id, real or not. */
  z.strictObject({ kind: z.literal("unlike"), item: feedItemSchema }),
  /**
   * Action `follow`, no kind: the allowance that `member_follows` made. A target that can't be opened is FEED_NOT_FOUND. A second one
   * changes nothing.
   */
  z.strictObject({ kind: z.literal("follow"), target: followTargetSchema }),
  /** It goes by the person's own row alone, hidden page or not. The answer is the same for any id, real or not. */
  z.strictObject({ kind: z.literal("unfollow"), target: followTargetSchema }),
]);
export type FeedCommand = z.infer<typeof feedCommandSchema>;
/** The rows that the two migrations add to `write_allowances`. */
export const FEED_HOURLY_ALLOWANCES = { post: 30, comment: 120, like: 300 } as const;

/** `accountId` is the account whose page it is: it can only stop the command (ACCOUNT_CHANGED), never choose whose it is. */
export const feedRequestSchema = z.strictObject({ version, accountId: id, operationKey: id, command: feedCommandSchema });
export type FeedRequest = z.infer<typeof feedRequestSchema>;

const answered = { version, operationKey: id, replayed: z.boolean() };
/**
 * The same key with the same command gives the first answer again with `replayed: true`, before `assert_can_act` or the item is
 * asked. With another command it is FEED_KEY_CONFLICT. No answer holds anybody's words, so a stored one can't outlive a deleted post.
 */
export const feedReceiptSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...answered, kind: z.enum(["create_post", "change_post", "change_audience"]), postId: id, postVersion }),
  z.strictObject({ ...answered, kind: z.literal("delete_post"), postId: id }),
  z.strictObject({ ...answered, kind: z.literal("add_comment"), postId: id, commentId: id }),
  z.strictObject({ ...answered, kind: z.literal("delete_comment"), commentId: id }),
  z.strictObject({ ...answered, kind: z.enum(["like", "unlike"]), item: feedItemSchema }),
  z.strictObject({ ...answered, kind: z.enum(["follow", "unfollow"]), target: followTargetSchema }),
]);
export type FeedReceipt = z.infer<typeof feedReceiptSchema>;

/** Whether an answer proves that this request was carried out. Any other answer leaves the outcome unknown: keep the request and retry. */
export function matchesFeedReceipt({ operationKey, command }: FeedRequest, receipt: FeedReceipt): boolean {
  if (receipt.operationKey !== operationKey || receipt.kind !== command.kind) return false;
  if (receipt.kind === "create_post" && receipt.postVersion !== 1) return false;
  // A change gives the version it was made for, when there was nothing to change, or the next one.
  if ("expectedVersion" in command && "postVersion" in receipt && ![0, 1].includes(receipt.postVersion - command.expectedVersion)) return false;
  return (["postId", "commentId", "item", "target"] as const).every((name) => {
    const [asked, got] = [Reflect.get(command, name), Reflect.get(receipt, name)];
    return asked === undefined || asked === got || (asked.id !== undefined && asked.id === got?.id && asked.kind === got.kind);
  });
}

/* ---------------------------------------------------------------- What a reader gets */

/** A person as `people/port.ts` names them, or a producer's page. No answer here says who wrote for a page. Its team learns that from `producers/port.ts`. */
export const postAuthorSchema = z.union([personSchema, z.strictObject({ state: z.literal("page"), pageId: id, name: z.string().min(1) })]);
export type PostAuthor = z.infer<typeof postAuthorSchema>;
/** One like for each person. The number is the same for every reader, whoever blocked, muted or left whom, and never comes with names. */
const likesSchema = z.strictObject({ count, mine: z.boolean() });
/** Words already stored. A read never refuses them, so one odd row can't close a page. */
const storedWords = z.string();

export const postSchema = z.strictObject({
  postId: id, author: postAuthorSchema,
  /**
   * It is the reader's `own`. This doesn't ask `assert_can_act`: a suspended author still gets true and the version, because they
   * can choose fewer readers. They get no report button.
   */
  canChange: z.boolean(),
  /** The same, and for a page's post also its managers while they aren't suspended. */
  canDelete: z.boolean(),
  /** For `expectedVersion`. Null for everyone else: it would tell them that the audience was changed. */
  postVersion: postVersion.nullable(),
  /** Told to every reader, so whoever comments knows who will read it. */
  audience: audienceSchema,
  /** All three can be empty at once, when the photos were deleted since. */
  text: storedWords.nullable(), photos: shownPhotosSchema, wines: z.array(namedWineSchema),
  postedAt: at,
  /** The latest change of words, photos or wines. A change of audience is not one. */
  changedAt: at.nullable(),
  likes: likesSchema,
  /** How many comments this reader would find below it. The ones that are gone don't count. */
  comments: count,
}).refine((post) => (post.postVersion !== null) === post.canChange && (post.canDelete || !post.canChange) && (post.author.state !== "page" || post.audience !== "only_me"));
export type Post = z.infer<typeof postSchema>;

export const commentSchema = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("shown"), commentId: id, author: personSchema, isMine: z.boolean(), text: storedWords, replyTo: id.nullable(), at, likes: likesSchema,
  }),
  /**
   * In the place of a comment this reader can't see, whatever the reason, and only when a comment that they do see answers it. Nothing
   * says why, or whose it was. So its id is a stand-in, made one way from the real one and always the same, also in the `replyTo` and
   * `next` of this view. No command and no report knows it: a report that is acted on would tell who wrote the comment.
   */
  z.strictObject({ state: z.literal("gone"), commentId: id }),
]);
export type Comment = z.infer<typeof commentSchema>;

/* ---------------------------------------------------------------- Reads: the query of GET /api/pilot/feed */

export const POSTS_PAGE = 20;
export const ROWS_PAGE = 50;
/** `next` is opaque: send it back as `after` for the next page. A row that came or went in between moves no other row. If its own went, it can be FEED_REQUEST_INVALID: start at the top. */
const after = pageMarkSchema.optional();
const pageOf = <T extends z.ZodType>(row: T, most: number) => z.strictObject({ rows: z.array(row).max(most), next: z.string().min(1).max(200).nullable() });
const postsSchema = pageOf(postSchema, POSTS_PAGE);
/** An address holds a year as text. */
const year = z.coerce.number().pipe(z.number().int().min(VINTAGE_MIN).max(VINTAGE_MAX)).optional();

/** No list finds a post by a wine whose page is hidden, not by its vintage either. The post itself stays in the other lists. */
export const feedQuerySchema = z.discriminatedUnion("view", [
  /** Every post the reader may see. With years: those with a wine of a vintage from the one to the other, both included. */
  z.strictObject({ view: z.literal("latest"), fromYear: year, toYear: year, after })
    .refine(({ fromYear, toYear }) => fromYear === undefined || toYear === undefined || fromYear <= toYear),
  /** Posts by people and producers the reader follows, or with a wine they watch. Not their own. */
  z.strictObject({ view: z.literal("following"), after }),
  /** One person's posts, one producer's, and those with one wine. An id that nobody has answers like one with nothing to see. */
  /** Never a post for a page, not for its writer either. Each post asks `can_see`, and nothing asks whether the profile is open. */
  z.strictObject({ view: z.literal("person"), id: memberIdSchema, after }),
  z.strictObject({ view: z.literal("producer"), id, after }),
  /** Also finds a post that named a page which was since merged into this one. With `editionId`: only that vintage. */
  z.strictObject({ view: z.literal("wine"), id: wineIdSchema, editionId: editionIdSchema.optional(), after }),
  z.strictObject({ view: z.literal("post"), id: postIdSchema }),
  z.strictObject({ view: z.literal("comments"), id: postIdSchema, after }),
  /** One person's comments that `can_see` opens, below deleted posts too, newest first. Without an age answer it is PEOPLE_AGE_NEEDED, as everywhere. Then whoever `moderator_refusal` stops gets FEED_NOT_FOUND. */
  z.strictObject({ view: z.literal("person_comments"), id: memberIdSchema, after }),
  /** The reader's own: whether they follow one thing, everything they follow here, and every post, comment, like and follow of theirs that they didn't delete. */
  z.strictObject({ view: z.literal("follow"), ...followTargetSchema.shape }),
  z.strictObject({ view: z.literal("follows"), after }),
  z.strictObject({ view: z.literal("records"), after }),
]);
export type FeedQuery = z.infer<typeof feedQuerySchema>;
export type FeedView = FeedQuery["view"];
/** For `openConsumerReader`. But `post` and `person` can be the reader's own, so they are for `readOwnFirst`. The other five are for `openAccountReader`. */
export const SIGNED_OUT_VIEWS = ["latest", "person", "producer", "wine", "post", "comments"] as const satisfies readonly FeedView[];

/** Hidden ones are in it too: they are still the person's own words. Wines and targets are the stored ids, merged and hidden ones too. Newest first. */
const recordSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("post"), postId: id, asPage: id.nullable(), audience: audienceSchema, text: storedWords.nullable(),
    photos: z.array(z.strictObject({ mediaId: id, description: storedWords.nullable() })), wines: z.array(pickedWineSchema), at, changedAt: at.nullable(), hidden: z.boolean(),
  }),
  z.strictObject({ kind: z.literal("comment"), commentId: id, postId: id, replyTo: id.nullable(), text: storedWords, at, hidden: z.boolean() }),
  z.strictObject({ kind: z.literal("like"), item: feedItemSchema, at }),
  /** The wines that they watch too, because nothing else copies those. */
  z.strictObject({ kind: z.literal("follow"), target: z.strictObject({ kind: z.enum(["wine_page", "producer_page"]), id }), at }),
]);

export const FEED_VIEWS = {
  latest: postsSchema, following: postsSchema, person: postsSchema, producer: postsSchema, wine: postsSchema,
  post: z.discriminatedUnion("state", [
    z.strictObject({ state: z.literal("shown"), post: postSchema }),
    /** Only while a comment is left that this reader would find below it, so none by somebody they muted. Otherwise it is FEED_NOT_FOUND. */
    z.strictObject({ state: z.literal("deleted"), postId: id }),
  ]),
  comments: pageOf(commentSchema, ROWS_PAGE),
  person_comments: pageOf(z.strictObject({ commentId: id, postId: id, text: storedWords, at }), ROWS_PAGE),
  follow: z.strictObject({ target: followTargetSchema, iFollow: z.boolean() }),
  /** A page that nobody can open now is left out. Nobody sees what somebody else follows. */
  follows: pageOf(z.strictObject({ kind: z.literal("producer_page"), pageId: id, name: z.string().min(1), since: at }), ROWS_PAGE),
  records: pageOf(recordSchema, ROWS_PAGE),
} as const satisfies Record<FeedView, z.ZodType>;
export type FeedRead<V extends FeedView> = z.infer<(typeof FEED_VIEWS)[V]>;
/** Whether a visitor may get this: no view that needs an account, no post that isn't open to everyone, and nothing that is the reader's own. */
const forVisitor = (view: FeedView, body: unknown): boolean => {
  type Row = { audience?: string; canChange?: boolean; canDelete?: boolean; isMine?: boolean; likes?: { mine: boolean } };
  const { rows = [], post } = body as { rows?: Row[]; post?: Post }, all: Row[] = post ? [...rows, post] : rows;
  return (SIGNED_OUT_VIEWS as readonly FeedView[]).includes(view) && all.every(({ audience = "everyone", canChange, canDelete, isMine, likes }) => audience === "everyone" && !canChange && !canDelete && !isMine && !likes?.mine);
};
/** A read as the route answers it, with the signed-in account it was made for. Null for a visitor. */
export const feedViewAnswerSchema = <V extends FeedView>(view: V) =>
  z.strictObject({ version, accountId: id.nullable(), view: z.literal(view), body: FEED_VIEWS[view] })
    .refine((answer) => answer.accountId !== null || forVisitor(view, (answer as { body: unknown }).body));

/* ---------------------------------------------------------------- Refusals */

/** Every refusal, with the status and the plain message a route answers. The database raises the code as its message. */
export const FEED_REFUSALS = {
  SETUP_AUTH_REQUIRED: SAFETY_REFUSALS.SETUP_AUTH_REQUIRED,
  /** These two don't say "nothing was saved": an earlier try with the same key may have been. */
  SETUP_ACTOR_DISABLED: { status: 403, message: "This account is turned off." },
  [ACCOUNT_CHANGED]: { status: 409, message: "Someone else is signed in on this device now." },
  /** From `assert_can_act`, in its order. A read gives the first two. */
  PEOPLE_NOT_JOINED: PEOPLE_REFUSALS.PEOPLE_NOT_JOINED,
  PEOPLE_AGE_NEEDED: PEOPLE_REFUSALS.PEOPLE_AGE_NEEDED,
  PEOPLE_CONSENT_NEEDED: PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED,
  SAFETY_SUSPENDED: SAFETY_REFUSALS.SAFETY_SUSPENDED,
  SAFETY_NOT_OPEN: SAFETY_REFUSALS.SAFETY_NOT_OPEN,
  SAFETY_SLOW_DOWN: SAFETY_REFUSALS.SAFETY_SLOW_DOWN,
  /** From `attach_media`. */
  MEDIA_NOT_FOUND: { status: 409, message: "One of these photos isn't available any more. Take it out and try again. Nothing was saved." },
  MEDIA_ITEM_FULL: MEDIA_REFUSALS.MEDIA_ITEM_FULL,
  /** Also for a read, so it says nothing about saving. */
  FEED_REQUEST_INVALID: { status: 400, message: "Something in this request isn't right." },
  FEED_KEY_CONFLICT: { status: 409, message: "This request was already used for something else. Nothing new was saved." },
  /** One answer for missing, deleted, hidden, private and blocked. */
  FEED_NOT_FOUND: { status: 404, message: "We can't find that. It may have been removed." },
  FEED_WINE_NOT_FOUND: { status: 409, message: "One of these wines can't be found any more. Take it out or choose it again. Nothing was saved." },
  FEED_POST_EMPTY: { status: 422, message: "Add some words, a photo or a wine first. Nothing was saved." },
  FEED_POST_CHANGED: { status: 409, message: "This post changed after you opened it. Nothing was saved. Look at it again." },
  FEED_AUDIENCE_FIXED: { status: 409, message: "A post can't be opened to more people later. You can choose fewer, or write a new one." },
} as const satisfies Record<string, { status: number; message: string }>;
export type FeedRefusalCode = keyof typeof FEED_REFUSALS;
export function isFeedRefusal(code: string): code is FeedRefusalCode {
  return Object.hasOwn(FEED_REFUSALS, code);
}

export type FeedAnswer<T> = { ok: true; value: T } | { ok: false; refusal: FeedRefusalCode };
/**
 * Made for one reader, signed in or a visitor whose age the server has checked: no method takes an actor. A fault that is not
 * a refusal is thrown. The fake and the real adapter both implement it.
 */
export interface FeedPort {
  run(request: FeedRequest): Promise<FeedAnswer<FeedReceipt>>;
  read<Q extends FeedQuery>(query: Q): Promise<FeedAnswer<FeedRead<Q["view"]>>>;
}

/* ---------------------------------------------------------------- The functions of the migrations */

/**
 * To `authenticated`. The person is read from the verified token. A command takes the operation key and then what its schema
 * above holds, and answers `feedReceiptSchema`. A read answers `feedViewAnswerSchema` of its view.
 *   In `posts`: create_post, change_post, change_audience, delete_post, follow_page, unfollow_page;
 *     read_feed (the five lists of posts), read_post, read_followed_pages (`follow` and `follows`), read_feed_records.
 *   In `comments_reactions`: add_comment, delete_comment, like_item, unlike_item; read_comments, read_person_comments. Until then `likes` and
 *     `comments` are 0 and a deleted post is FEED_NOT_FOUND.
 *   Every read asks for a joined reader. All but `follow`, `follows` and `records` ask for a current age answer too, unless the
 *   post is the reader's own, or `person` names the reader. `comments` always asks: they are other people's words. Its body also has
 *   `postId`, and the one of `person_comments` has `memberId`. The route checks it and takes it out.
 * To `service_role` alone, for a visitor after Platform's age check: public_feed (`latest`, `person`, `producer`, `wine`) and
 *   public_post in `posts`, public_comments in `comments_reactions`. They pass null as the reader and find only what is open to
 *   everyone.
 *
 * IN STEPS. The database takes this over in parts, and the head of each migration says which. Until its own is there, a command, a
 *   view or a part of one is SAFETY_NOT_OPEN, also for a visitor: years, and for a page's post its photos, `followers` and
 *   `change_audience`. Nothing is left out in silence, so a page's post with photos is refused, not saved without them. `canChange`
 *   is false for a post that nobody can change yet. What was written before there are notices gives none.
 * LIKES have a step of their own. One row holds the person, the item and the time. Others only ever get the count: every
 *   answer with a post or a comment gives `likes` in place of the 0 that it gives now, also to a visitor, with `mine` false. An index by
 *   item finds them, so a page of posts costs the same however many likes there are elsewhere. `like` is the same whether the row is
 *   new or was there, and so is `unlike`. One's own may be liked, and a page's post by its team. Both count, and neither gives a notice.
 *   Deleting an item takes its likes along, and a profile that closes takes those it gave. What a moderator hides keeps them.
 *   `read_feed_records` gets a row for each that the person gave.
 *
 * SAFETY learns two kinds, both switched off until their matrix rows are green. `can_see`, `could_open`, `item_facts` and
 *   `is_party` take `post` and then `comment`, by `./rules`. `item_facts` gives a post's words, then a line for each wine as an
 *   answer names it, because a report can be about a false wine; and `item_photos_for_report`. Of a comment, its words. `review_refusal` asks for a report by somebody else also when the block stands
 *   between the moderator and the post's author: their own report of a comment below that post doesn't open its case to them. Not
 *   below a page's post: no block closes that, and a refusal would tell who wrote for the page. The case of a page's post
 *   names the page in `writtenAs`, also while the page is hidden, and the copy of its words doesn't: anybody can type such a line. Somebody who reported one
 *   never hears that a suspension was lifted (`report_outcome`): two reports that turn at one moment would name its writer.
 * NOTICES. `posts` also makes the table `notices` with `notify` and `forget_notice`, as `inbox/port.ts` asks: that port is on main
 *   first. What `comments_reactions` holds is the first to call them. A comment gives `post_commented` to the post's author and
 *   `comment_replied` to the author of the comment it answers, and only the second when they are the same person. A like gives
 *   `post_liked` or `comment_liked`, and `unlike` forgets it. What is deleted needs no call, and neither does a profile that closes:
 *   Inbox's list asks each time whether `can_see` opens the item and whether the person can be named. Nobody gets one about what
 *   they did themselves, or about a comment or a liked item that `can_see` closes to them: it would tell somebody who was shut out
 *   that the post is still there. The person who wrote a producer's post gets none. A command calls `notify` last of all, in order
 *   of member id.
 * LOCKS. Whoever may not act on an item waits for nobody's row, or the wait would tell that it is there. So a comment or a like
 *   asks whether the person can see the item before it waits, and again once it holds the locks. Changing or deleting asks only
 *   whose the item is, and `unlike` only for the person's own row. After the account lock, a comment or a like takes `lock_pair` with the post's author and, when it answers or likes a comment,
 *   with that comment's author: each person once, never oneself, in order of member id. So none lands after a block. Then a command
 *   on a post, or on anything below it, takes `lock_item('post', …)`, and one on a comment `lock_item('comment', …)`. Only then does
 *   it read the state, so none lands on a post that is deleted or narrowed at that moment. A profile that closes takes no
 *   item lock, because `lock_pair` holds its row. It deletes in whole statements. Whatever changes both takes likes before notices,
 *   `unlike` too, and rows of one table in order of id. A page's post is the exception. Whoever reports it, or comments, likes or reports
 *   below it, waits for nothing of its writer: no pair, no account, no profile. A wait would tell who it is. One is left: a report waits while
 *   that account is being removed for good. Writing, changing and deleting it
 *   take `lock_item('producer_page', …)` after the post's own, if there is one, and ask for the role again, so nobody acts for a team they just left.
 */
