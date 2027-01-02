import { describe, expect, it } from "vitest";
import { z } from "zod";

import { HOURLY_ALLOWANCES } from "@/domains/pilot/safety/port";

import {
  COMMENT_TEXT_MAX, commentSchema, FEED_HOURLY_ALLOWANCES, FEED_REFUSALS, FEED_VIEWS, feedCommandSchema, feedQuerySchema, feedReceiptSchema, feedRequestSchema,
  feedViewAnswerSchema, isFeedRefusal, matchesFeedReceipt, POST_TEXT_MAX, POST_WINES_MAX, postAuthorSchema, POSTS_PAGE, postSchema, ROWS_PAGE,
  SIGNED_OUT_VIEWS,
  type FeedCommand, type FeedReceipt, type FeedRequest, type FeedView,
} from "./port";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AT = "2026-12-26T10:00:00.000000Z";
const wine = (n: number) => ({ wineId: id(n), editionId: null });
const create = { kind: "create_post", asPage: null, audience: "members", text: "A long evening.", wines: [wine(20)], photos: null } as const;
const COMMANDS = [
  create,
  { kind: "change_post", postId: id(1), expectedVersion: 1, text: null, wines: [], shownWines: [wine(20)], photos: { photos: [{ mediaId: id(30), description: null }], shown: [] } },
  { kind: "change_audience", postId: id(1), expectedVersion: 1, audience: "only_me" },
  { kind: "delete_post", postId: id(1) },
  { kind: "add_comment", postId: id(1), replyTo: null, text: "Well said." },
  { kind: "delete_comment", commentId: id(2) },
  { kind: "like", item: { kind: "post", id: id(1) } },
  { kind: "unlike", item: { kind: "comment", id: id(2) } },
  { kind: "follow", target: { kind: "producer_page", id: id(20) } },
  { kind: "unfollow", target: { kind: "producer_page", id: id(21) } },
] as Record<string, unknown>[] as (FeedCommand & Record<string, unknown>)[];
const answered = { version: 1, operationKey: id(9), replayed: false } as const;
const RECEIPTS: FeedReceipt[] = [
  { ...answered, kind: "create_post", postId: id(1), postVersion: 1 },
  { ...answered, kind: "change_post", postId: id(1), postVersion: 2 },
  { ...answered, kind: "change_audience", postId: id(1), postVersion: 2 },
  { ...answered, kind: "delete_post", postId: id(1) },
  { ...answered, kind: "add_comment", postId: id(1), commentId: id(2) },
  { ...answered, kind: "delete_comment", commentId: id(2) },
  { ...answered, kind: "like", item: { kind: "post", id: id(1) } },
  { ...answered, kind: "unlike", item: { kind: "comment", id: id(2) } },
  { ...answered, kind: "follow", target: { kind: "producer_page", id: id(20) } },
  { ...answered, kind: "unfollow", target: { kind: "producer_page", id: id(21) } },
];
const requestFor = (command: FeedCommand): FeedRequest => ({ version: 1, accountId: id(8), operationKey: id(9), command });
const takes = (command: Record<string, unknown>) => feedCommandSchema.safeParse(command).success;

/** Every property name that a schema can carry, however deep. */
function fieldsOf(schema: z.ZodType): Set<string> {
  const names = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== "object") return;
    const { properties } = node as { properties?: Record<string, unknown> };
    for (const name of Object.keys(properties ?? {})) names.add(name);
    Object.values(node).forEach(walk);
  };
  walk(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }));
  return names;
}

describe("feed commands", () => {
  it("has a valid example of every command, and an answer for each", () => {
    const kinds = feedCommandSchema.options.map((option) => option.shape.kind.value).sort();
    expect(COMMANDS.map((command) => command.kind).sort()).toEqual(kinds);
    expect(RECEIPTS.map((receipt) => receipt.kind).sort()).toEqual(kinds);
    for (const command of COMMANDS) expect(feedRequestSchema.safeParse(requestFor(command)).success, command.kind).toBe(true);
    for (const receipt of RECEIPTS) expect(feedReceiptSchema.parse(receipt)).toEqual(receipt);
  });

  it.each(COMMANDS)("refuses $kind with any field missing, or with one it doesn't know", (command) => {
    for (const missing of Object.keys(command)) expect(takes({ ...command, [missing]: undefined }), missing).toBe(false);
    for (const extra of ["accountId", "memberId", "author", "hidden", "at"]) expect(takes({ ...command, [extra]: id(9) }), extra).toBe(false);
  });

  it("never fills in an audience", () => {
    expect(takes({ ...create, audience: undefined })).toBe(false);
    expect(takes({ ...create, audience: null })).toBe(false);
    expect(takes({ ...create, audience: "friends" })).toBe(false);
  });

  it("refuses a producer's post that only its writer would read", () => {
    for (const audience of ["everyone", "members", "followers"]) expect(takes({ ...create, asPage: id(40), audience })).toBe(true);
    expect(takes({ ...create, asPage: id(40), audience: "only_me" })).toBe(false);
  });

  it("takes no photos as shown before on a post that is new", () => {
    const photos = { photos: [], shown: [] as string[] };
    expect(takes({ ...create, photos })).toBe(true);
    expect(takes({ ...create, photos: { ...photos, shown: [id(30)] } })).toBe(false);
    expect(takes({ ...COMMANDS[1], photos: { ...photos, shown: [id(30)] } })).toBe(true);
  });

  it.each([["post", create, POST_TEXT_MAX], ["comment", COMMANDS[4], COMMENT_TEXT_MAX]] as const)("takes a person's words for a %s as text, in measure", (_what, command, most) => {
    const parsed = feedCommandSchema.parse({ ...command, text: "  One.\nTwo <b>glasses</b>.  " });
    expect("text" in parsed && parsed.text).toBe("One.\nTwo <b>glasses</b>.");
    expect(takes({ ...command, text: "a".repeat(most) })).toBe(true);
    for (const text of ["a".repeat(most + 1), "", " \n ", "a\u0000b", "a\tb", "a\rb", "a\u007fb", "a\u0085b", "a\ud800b"]) {
      expect(takes({ ...command, text }), JSON.stringify(text).slice(0, 20)).toBe(false);
    }
  });

  it("takes each wine once, two vintages of one wine as two, and no more than a journey holds", () => {
    expect(takes({ ...create, wines: [wine(20), { ...wine(20), editionId: id(50) }, { ...wine(20), editionId: id(51) }] })).toBe(true);
    expect(takes({ ...create, wines: [wine(20), wine(21), wine(20)] })).toBe(false);
    const wines = Array.from({ length: POST_WINES_MAX + 1 }, (_, n) => wine(100 + n));
    expect([takes({ ...create, wines: wines.slice(1) }), takes({ ...create, wines })]).toEqual([true, false]);
    expect([takes({ ...COMMANDS[1], shownWines: wines.slice(1) }), takes({ ...COMMANDS[1], shownWines: wines })]).toEqual([true, false]);
  });

  it("takes only ids, versions and kinds that there are", () => {
    for (const postId of ["1", id(1).toUpperCase().replace("8", "A"), `${id(1)}0`, null]) expect(takes({ kind: "delete_post", postId }), String(postId)).toBe(false);
    for (const expectedVersion of [0, 1.5, 2 ** 53]) expect(takes({ ...COMMANDS[2], expectedVersion }), String(expectedVersion)).toBe(false);
    for (const item of [{ kind: "photo", id: id(1) }, { kind: "post", id: id(1), by: id(5) }]) expect(takes({ kind: "like", item })).toBe(false);
    for (const target of [{ kind: "member_profile", id: id(1) }, { kind: "wine_page", id: id(1) }, { kind: "producer_page", id: id(1), by: id(5) }]) expect(takes({ kind: "follow", target })).toBe(false);
    expect(feedRequestSchema.safeParse({ ...requestFor(COMMANDS[0]), version: 2 }).success).toBe(false);
  });

  it("asks lane S for exactly these limits", () => {
    expect([POST_TEXT_MAX, COMMENT_TEXT_MAX, POST_WINES_MAX, POSTS_PAGE, ROWS_PAGE]).toEqual([5000, 1000, 12, 20, 50]);
    expect(FEED_HOURLY_ALLOWANCES).toEqual({ post: 30, comment: 120, like: 300 });
  });

  it("belongs to one account and one key", () => {
    for (const missing of ["version", "accountId", "operationKey", "command"]) {
      expect(feedRequestSchema.safeParse({ ...requestFor(COMMANDS[0]), [missing]: undefined }).success, missing).toBe(false);
    }
  });

  it("has its own allowances, none of which Safety already gives", () => {
    expect(Object.keys(HOURLY_ALLOWANCES)).toContain("follow");
    for (const action of Object.keys(FEED_HOURLY_ALLOWANCES)) expect(Object.keys(HOURLY_ALLOWANCES)).not.toContain(action);
  });
});

describe("a receipt", () => {
  it("proves only its own request", () => {
    COMMANDS.forEach((command, index) => RECEIPTS.forEach((receipt, other) =>
      expect(matchesFeedReceipt(requestFor(command), receipt), `${command.kind} and ${receipt.kind}`).toBe(index === other)));
    for (const [index, receipt] of RECEIPTS.entries()) {
      expect(matchesFeedReceipt(requestFor(COMMANDS[index]), { ...receipt, replayed: true })).toBe(true);
      expect(matchesFeedReceipt(requestFor(COMMANDS[index]), { ...receipt, operationKey: id(99) })).toBe(false);
    }
    expect(matchesFeedReceipt(requestFor(COMMANDS[3]), { ...answered, kind: "delete_post", postId: id(98) })).toBe(false);
    expect(matchesFeedReceipt(requestFor(COMMANDS[5]), { ...answered, kind: "delete_comment", commentId: id(98) })).toBe(false);
    for (const item of [{ kind: "comment", id: id(1) }, { kind: "post", id: id(98) }] as const) {
      expect(matchesFeedReceipt(requestFor(COMMANDS[6]), { ...answered, kind: "like", item })).toBe(false);
    }
    expect(matchesFeedReceipt(requestFor(COMMANDS[8]), { ...answered, kind: "follow", target: { kind: "producer_page", id: id(98) } })).toBe(false);
  });

  it.each(["change_post", "change_audience"] as const)("proves a %s only with the version it was for or the next", (kind) => {
    const command = { ...COMMANDS.find((one) => one.kind === kind), expectedVersion: 3 } as FeedCommand;
    const proves = (postVersion: number) => matchesFeedReceipt(requestFor(command), { ...answered, kind, postId: id(1), postVersion });
    expect([2, 3, 4, 5].map(proves)).toEqual([false, true, true, false]);
  });

  it("proves it in whatever order an item or a target names its parts", () => {
    expect(matchesFeedReceipt(requestFor({ kind: "like", item: { id: id(1), kind: "post" } }), RECEIPTS[6])).toBe(true);
    expect(matchesFeedReceipt(requestFor({ kind: "follow", target: { id: id(20), kind: "producer_page" } }), RECEIPTS[8])).toBe(true);
  });

  it("holds nobody's words, wines or photos, so it can't outlive a deleted post", () => {
    expect([...fieldsOf(feedReceiptSchema)].sort()).toEqual(
      ["commentId", "id", "item", "kind", "operationKey", "postId", "postVersion", "replayed", "target", "version"]);
  });
});

describe("what a reader gets", () => {
  const post = {
    postId: id(1), postVersion: null, author: { state: "member", memberId: id(5), handle: "vera_01", displayName: "Vera" }, canChange: false, canDelete: false, audience: "everyone",
    text: null, photos: [], wines: [], postedAt: AT, changedAt: null, likes: { count: 0, mine: false }, comments: 0,
  };

  it("shows a producer's post as the page alone", () => {
    const page = { state: "page", pageId: id(40), name: "Invented Estate" };
    expect(postSchema.safeParse({ ...post, author: page }).success).toBe(true);
    for (const extra of ["memberId", "handle", "writtenBy"]) expect(postAuthorSchema.safeParse({ ...page, [extra]: id(5) }).success, extra).toBe(false);
  });

  it("says nothing about a deleted post or a comment that is gone but its id", () => {
    expect(FEED_VIEWS.post.safeParse({ state: "deleted", postId: id(1) }).success).toBe(true);
    expect(commentSchema.safeParse({ state: "gone", commentId: id(2) }).success).toBe(true);
    for (const extra of ["text", "photos", "author", "audience", "reason", "at"]) {
      expect(FEED_VIEWS.post.safeParse({ state: "deleted", postId: id(1), [extra]: null }).success, extra).toBe(false);
      expect(commentSchema.safeParse({ state: "gone", commentId: id(2), [extra]: null }).success, extra).toBe(false);
    }
  });

  it("never names who liked something, who is muted or blocked, or an account", () => {
    for (const view of Object.keys(FEED_VIEWS) as FeedView[]) {
      const fields = fieldsOf(FEED_VIEWS[view]);
      for (const name of ["accountId", "actorId", "email", "likedBy", "blocked", "muted", "ranking", "score"]) expect(fields.has(name), `${view} ${name}`).toBe(false);
    }
    expect(postSchema.safeParse({ ...post, likes: { count: 1, mine: false, names: [] } }).success).toBe(false);
  });

  it("gives every time in microseconds, so an order by it is never a tie by rounding", () => {
    for (const postedAt of ["2026-12-26T10:00:00Z", "2026-12-26T10:00:00.000Z", "2026-12-26T10:00:00.000000+01:00"]) expect(postSchema.safeParse({ ...post, postedAt }).success, postedAt).toBe(false);
  });

  it("holds a page to its size", () => {
    const rows = Array.from({ length: POSTS_PAGE + 1 }, () => post);
    expect([rows.slice(1), rows].map((page) => FEED_VIEWS.latest.safeParse({ rows: page, next: null }).success)).toEqual([true, false]);
  });

  it("reads back words that a command would refuse today, so one odd row can't close a page", () => {
    expect(postSchema.safeParse({ ...post, text: "a\tb".repeat(POST_TEXT_MAX) }).success).toBe(true);
  });

  it("carries the account an answer was made for, and its view", () => {
    const answer = { version: 1, accountId: null, view: "latest", body: { rows: [post], next: null } };
    expect(feedViewAnswerSchema("latest").safeParse(answer).success).toBe(true);
    expect(feedViewAnswerSchema("person").safeParse(answer).success).toBe(false);
    expect(feedViewAnswerSchema("latest").safeParse({ ...answer, accountId: undefined }).success).toBe(false);
  });

  const reads = (more: object) => postSchema.safeParse({ ...post, ...more }).success;
  it("gives the version to whoever can change the post, and to nobody else", () => {
    expect(reads({ canChange: true, canDelete: true, postVersion: 2 })).toBe(true);
    expect(reads({ canChange: false, canDelete: true, postVersion: null })).toBe(true);
    for (const more of [{ canChange: false, canDelete: false, postVersion: 2 }, { canChange: true, canDelete: true, postVersion: null }, { canChange: true, canDelete: false, postVersion: 2 }]) {
      expect(reads(more), JSON.stringify(more)).toBe(false);
    }
  });

  it("has no producer's post that only its writer reads", () => {
    const author = { state: "page", pageId: id(40), name: "Test estate" };
    expect([reads({ author, audience: "everyone" }), reads({ author, audience: "only_me" })]).toEqual([true, false]);
  });

  it("gives a visitor only what is open to everyone, and nothing that needs an account", () => {
    const says = (view: FeedView, accountId: string | null, body: unknown) => feedViewAnswerSchema(view).safeParse({ version: 1, accountId, view, body }).success;
    for (const audience of ["everyone", "members", "followers", "only_me"]) {
      const one = { ...post, audience };
      for (const accountId of [null, id(8)]) {
        const fits = accountId !== null || audience === "everyone";
        expect(says("latest", accountId, { rows: [{ ...post, audience: "everyone" }, one], next: null }), `latest ${audience}`).toBe(fits);
        expect(says("post", accountId, { state: "shown", post: one }), `post ${audience}`).toBe(fits);
      }
    }
    for (const view of ["following", "person_comments", "follows", "records"] as const) expect([says(view, null, { rows: [], next: null }), says(view, id(8), { rows: [], next: null })], view).toEqual([false, true]);
    for (const accountId of [null, id(8)]) expect(says("latest", accountId, { rows: [{ ...post, audience: "everyone", likes: { count: 1, mine: true } }], next: null })).toBe(accountId !== null);
    expect(says("comments", null, { rows: [], next: null })).toBe(true);
    expect(says("post", null, { state: "deleted", postId: id(1) })).toBe(true);
  });
});

describe("feed queries", () => {
  const QUERIES: Record<FeedView, Record<string, string>> = {
    latest: {}, following: {}, person: { id: id(5) }, producer: { id: id(40) }, wine: { id: id(20) }, post: { id: id(1) }, comments: { id: id(1) }, person_comments: { id: id(5) },
    follow: { kind: "producer_page", id: id(20) }, follows: {}, records: {},
  };
  const reads = (query: Record<string, unknown>) => feedQuerySchema.safeParse(query).success;

  it("answers every view, and no other", () => {
    expect(Object.keys(QUERIES).sort()).toEqual(Object.keys(FEED_VIEWS).sort());
    for (const [view, rest] of Object.entries(QUERIES)) {
      expect(reads({ view, ...rest }), view).toBe(true);
      for (const missing of Object.keys(rest)) expect(reads({ view, ...rest, [missing]: undefined }), `${view} ${missing}`).toBe(false);
      for (const extra of ["accountId", "memberId", "sort"]) expect(reads({ view, ...rest, [extra]: id(5) }), `${view} ${extra}`).toBe(false);
    }
    expect(reads({ view: "popular" })).toBe(false);
  });

  it("keeps the views of one person from a visitor", () => {
    expect(Object.keys(FEED_VIEWS).filter((view) => !(SIGNED_OUT_VIEWS as readonly string[]).includes(view))).toEqual(["following", "person_comments", "follow", "follows", "records"]);
  });

  it("takes years as an address holds them, in order and within what a vintage can be", () => {
    expect(feedQuerySchema.parse({ view: "latest", fromYear: "1989", toYear: "1989" })).toEqual({ view: "latest", fromYear: 1989, toYear: 1989 });
    for (const years of [{ fromYear: "1990", toYear: "1989" }, { fromYear: "0" }, { toYear: "9999" }, { fromYear: "1989.5" }, { fromYear: "old" }, { toYear: "" }]) {
      expect(reads({ view: "latest", ...years }), JSON.stringify(years)).toBe(false);
    }
  });
});

describe("feed refusals", () => {
  it("has a status and one plain message for each, that says when nothing was saved", () => {
    for (const [code, { status, message }] of Object.entries(FEED_REFUSALS)) {
      expect(isFeedRefusal(code)).toBe(true);
      expect(status, code).toBeGreaterThanOrEqual(400);
      expect(status, code).toBeLessThan(500);
      expect(message, code).toMatch(/^[A-Z].*\.$/);
    }
    // The other codes of this lane say what is saved or not. This one is for reads too, and the last says what still works.
    const silent = ["FEED_NOT_FOUND", "FEED_AUDIENCE_FIXED", "FEED_REQUEST_INVALID"];
    for (const code of ["MEDIA_NOT_FOUND", ...Object.keys(FEED_REFUSALS).filter((name) => name.startsWith("FEED_"))] as (keyof typeof FEED_REFUSALS)[]) {
      expect(/Nothing (new )?was saved\./.test(FEED_REFUSALS[code].message), code).toBe(!silent.includes(code));
    }
    expect(FEED_REFUSALS.FEED_NOT_FOUND.status).toBe(404);
    for (const code of ["toString", "constructor", "FEED_BLOCKED", ""]) expect(isFeedRefusal(code), code).toBe(false);
  });
});
