import { describe, expect, it } from "vitest";

import { SHARED_KINDS } from "@/domains/pilot/safety/port";
import { CATALOGS, confidenceSchema, MEMBER_ORIGIN } from "@/domains/pilot/wines/naming";

import {
  inStory, isNewEntry, joinWatches, matchesStoryResult, startOf, STORY_REFUSALS, STORY_TEXT_MAX, STORY_VIEWS, storyDateSchema, storyEntrySchema,
  storyOrder, storyQuerySchema, storyRequestSchema, storyViewAnswerSchema, type StoryCommand, type StoryEntry,
} from "./port";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (day: string, micros = 0) => `2026-12-${day}T12:00:00.${String(micros).padStart(6, "0")}Z`;
const common = (n: number, date: string | null = at("20")) => ({ id: uuid(n), date, arrivedAt: at("20"), isNew: false, vintages: [], own: null });
const vera = { state: "member", memberId: uuid(50), handle: "vera_01", displayName: "Vera" } as const;
const page = { state: "page", pageId: uuid(60), name: "Invented Estate" } as const;
const journal = { state: "outside", source: "invented_journal", link: "https://journal.invalid/1998", confidence: "medium" } as const;

const statement = { ...common(1, "1998"), kind: "wine_statement", source: journal, text: "Closed and firm.", cut: false, rating: null } as const;
const review = { ...common(2), kind: "wine_review", source: vera, halfStars: 9, text: null, cut: false, editedAt: null, byProducer: false } as const;
const post = { ...common(3), kind: "post", source: page, text: "Harvest is in.", cut: false, photo: null } as const;
const tasting = {
  ...common(4, at("30")), kind: "club_event", source: { state: "club", clubId: uuid(61), name: "Invented Club" }, title: "Six vintages",
  time: { startsAt: at("30"), startsLocal: "2026-12-31T01:00", timeZone: "Pacific/Auckland", endsAt: "2026-12-30T14:30:00.000000Z", endsLocal: "2026-12-31T03:30" },
} as const;
const lesson = { ...common(5), kind: "lesson", source: { state: "terroir" }, title: "Tannin", summary: "Why a young wine can feel dry." } as const;
const accepts = (entry: unknown) => storyEntrySchema.safeParse(entry).success;

describe("entries", () => {
  it("takes each of the five kinds, and nothing private", () => {
    for (const entry of [statement, review, post, tasting, lesson]) expect(storyEntrySchema.parse(entry)).toEqual(entry);
    for (const kind of ["bottle", "listing", "comment", "message", "event_note"]) expect(accepts({ ...post, kind })).toBe(false);
  });

  it("refuses an entry without its date, its source or the time it arrived", () => {
    for (const entry of [statement, review, post, tasting, lesson]) {
      for (const key of ["date", "source", "arrivedAt", "kind"]) expect(accepts({ ...entry, [key]: undefined })).toBe(false);
      expect(accepts({ ...entry, source: { state: "bottle" } })).toBe(false);
    }
    expect(accepts({ ...post, source: journal })).toBe(false);
    expect(accepts({ ...statement, source: vera })).toBe(false);
  });

  it("refuses a field that would tell more than a reader may know", () => {
    expect(accepts({ ...post, source: { ...page, writtenBy: uuid(50) } })).toBe(false);
    expect(accepts({ ...tasting, address: "1 Invented Street" })).toBe(false);
    expect(accepts({ ...tasting, guests: 12 })).toBe(false);
    expect(accepts({ ...tasting, time: { ...tasting.time, address: "1 Invented Street" } })).toBe(false);
    expect(accepts({ ...tasting, state: "cancelled" })).toBe(false);
    expect(accepts({ ...review, audience: "followers" })).toBe(false);
    for (const entry of [statement, tasting, lesson]) expect(accepts({ ...entry, own: "everyone" })).toBe(false);
  });

  it("puts a tasting at its own start, by the clock and the zone that Clubs gives", () => {
    for (const date of [at("29"), "2026-12-30", null]) expect(accepts({ ...tasting, date })).toBe(false);
    for (const change of [{ endsAt: undefined }, { endsLocal: undefined }, { startsLocal: "2026-12-31" }, { timeZone: "UTC+13" }]) expect(accepts({ ...tasting, time: { ...tasting.time, ...change } })).toBe(false);
  });

  it("names a vintage as Wines does", () => {
    const names = (vintage: unknown, editionId: unknown = uuid(8)) => accepts({ ...post, vintages: [{ editionId, vintage }] });
    for (const vintage of [1998, "non_vintage"]) expect(names(vintage)).toBe(true);
    for (const vintage of [98, "1998", null]) expect(names(vintage)).toBe(false);
    for (const editionId of ["1998", null]) expect(names(1998, editionId)).toBe(false);
  });

  it("links only to an https address", () => {
    for (const link of ["http://journal.invalid", "javascript:alert(1)", "//journal.invalid", ""]) expect(accepts({ ...statement, source: { ...journal, link } })).toBe(false);
    expect(accepts({ ...statement, source: { ...journal, link: null } })).toBe(true);
  });

  it("takes every origin that Wines gives a page, checked or not", () => {
    for (const { name, url } of [...Object.values(CATALOGS), MEMBER_ORIGIN]) {
      for (const confidence of confidenceSchema.options) expect(accepts({ ...statement, source: { state: "outside", source: name, link: url, confidence } })).toBe(true);
    }
  });

  it("makes nobody's own only what its maker may report", () => {
    expect(SHARED_KINDS).toEqual(expect.arrayContaining([tasting.kind, lesson.kind]));
    for (const kind of [review.kind, post.kind]) expect(SHARED_KINDS).not.toContain(kind);
  });

  it("takes a statement with words, a rating or both, and a review from one to five stars", () => {
    expect([{ text: null, rating: 91 }, { rating: 91 }, { text: null }].map((change) => accepts({ ...statement, ...change }))).toEqual([true, true, false]);
    for (const [halfStars, fits] of [[2, true], [7, true], [10, true], [1, false], [4.5, false], [11, false]] as const) expect(accepts({ ...review, halfStars })).toBe(fits);
  });

  it("keeps a date as exact as it is known, and an unknown one unknown", () => {
    for (const date of [at("20"), "1998-03-12", "1998-03", "1998", null]) expect(storyDateSchema.parse(date)).toBe(date);
    for (const date of ["1998-13", "1998-02-30", "98", "around 1998", "", "2026-12-20T12:00:00Z", undefined]) expect(storyDateSchema.safeParse(date).success).toBe(false);
  });

  it("shows the start of a long text without breaking a character", () => {
    expect(startOf("short")).toEqual({ text: "short", cut: false });
    const { text, cut } = startOf("🍷".repeat(STORY_TEXT_MAX + 1));
    expect([[...text].length, cut, text.endsWith("🍷")]).toEqual([STORY_TEXT_MAX, true, true]);
    expect(accepts({ ...post, text, cut })).toBe(true);
    expect(accepts({ ...post, text: `${text}🍷`, cut })).toBe(false);
    expect(accepts({ ...post, text: null, cut })).toBe(false);
  });
});

describe("order", () => {
  const placed = (date: string | null, arrivedAt = at("20"), id = uuid(1), kind: StoryEntry["kind"] = "post") => ({ date, arrivedAt, id, kind });
  const shuffled = <T>(rows: T[]) => rows.map((_, i) => rows[(i * 7 + 3) % rows.length]);

  it("goes from new to old, puts a partial date after what it holds, and an unknown one last", () => {
    const dates = ["2027-01-10T18:00:00.000000Z", "1998-03-12T09:00:00.000000Z", "1998-03-12", "1998-03", "1998-01-01", "1998", "1997-12-31", "1997", null];
    expect(shuffled(dates).map((date) => placed(date)).sort(storyOrder).map(({ date }) => date)).toEqual(dates);
  });

  it("settles every tie, so that no two entries share a place", () => {
    const rows = [
      placed(null, at("21")), placed(null, at("20", 2)), placed(null, at("20", 1), uuid(2)), placed(null, at("20", 1), uuid(1), "wine_review"), placed(null, at("20", 1), uuid(1), "post"),
    ];
    expect(shuffled(rows).sort(storyOrder)).toEqual([rows[0], rows[1], rows[3], rows[2], rows[4]]);
    for (const one of rows) for (const other of rows) expect(storyOrder(one, other) === 0).toBe(one === other);
    for (const one of rows) for (const other of rows) expect(storyOrder(one, other) + storyOrder(other, one)).toBe(0);
  });
});

describe("what belongs and what is new", () => {
  it("needs all three: the reader sees it, didn't mute its author, and it shows this wine", () => {
    const facts = { sees: true, muted: false, namesWine: true };
    expect(inStory(facts)).toBe(true);
    for (const change of [{ sees: false }, { muted: true }, { namesWine: false }]) expect(inStory({ ...facts, ...change })).toBe(false);
  });

  it("goes by arrival and never by date, and leaves out the reader's own and everything without a watch", () => {
    const entry = { arrivedAt: at("20", 5), own: null };
    expect([null, at("20", 4), at("20", 5), at("21")].map((mark) => isNewEntry(entry, mark))).toEqual([false, true, false, false]);
    expect(isNewEntry({ ...entry, own: "everyone" }, at("19"))).toBe(false);
  });

  it("keeps the earlier of both marks when two watches become one", () => {
    const [one, other] = [{ since: at("01"), seenUntil: at("09") }, { since: at("02"), seenUntil: at("05") }];
    expect(joinWatches(one, other)).toEqual({ since: at("01"), seenUntil: at("05") });
    expect(joinWatches(other, one)).toEqual(joinWatches(one, other));
  });
});

describe("reads", () => {
  const watch = { since: at("01"), seenUntil: at("10"), readTo: at("20"), newCount: 1 };
  const story = { wineId: uuid(9), editionId: null, watch, rows: [{ ...review, isNew: true }], next: null };
  const reads = (body: unknown) => STORY_VIEWS.story.safeParse(body).success;

  it("refuses rows that are out of order or repeated", () => {
    expect(reads(story)).toBe(true);
    expect(reads({ ...story, watch: null, rows: [tasting, post, statement] })).toBe(true);
    expect(reads({ ...story, watch: null, rows: [post, tasting] })).toBe(false);
    expect(reads({ ...story, watch: null, rows: [post, post] })).toBe(false);
  });

  it("refuses a mark on what can't be new", () => {
    expect(reads({ ...story, watch: null })).toBe(false);
    expect(reads({ ...story, watch: { ...watch, seenUntil: at("20"), newCount: 0 } })).toBe(false);
    expect(reads({ ...story, rows: [{ ...review, isNew: true, own: "members" }] })).toBe(false);
    expect(reads({ ...story, watch: { ...watch, readTo: at("09") } })).toBe(false);
    expect(reads({ ...story, watch: { ...watch, readTo: at("10") } })).toBe(false);
  });

  it("asks by ids, and names the account a read was made for, if any", () => {
    for (const query of [{ view: "watched" }, { view: "story", wineId: uuid(9) }, { view: "story", wineId: uuid(9), editionId: uuid(8), only: "new", after: "x" }]) {
      expect(storyQuerySchema.safeParse(query).success).toBe(true);
    }
    for (const query of [{ view: "story" }, { view: "story", wineId: "barolo" }, { view: "story", wineId: uuid(9), editionId: "1998" }, { view: "watched", accountId: uuid(1) }, { view: "story", wineId: uuid(9), only: "all" }]) {
      expect(storyQuerySchema.safeParse(query).success).toBe(false);
    }
    for (const accountId of [null, uuid(1)]) expect(storyViewAnswerSchema("story").safeParse({ version: 1, accountId, view: "story", body: story }).success).toBe(true);
    expect(storyViewAnswerSchema("watched").safeParse({ version: 1, accountId: uuid(1), view: "story", body: story }).success).toBe(false);
  });
});

describe("commands and refusals", () => {
  const request = (command: StoryCommand) => ({ version: 1 as const, accountId: uuid(1), operationKey: uuid(2), command });
  const watch = { kind: "watch", wineId: uuid(9) } as const;

  it("takes three commands, and no word on who is acting", () => {
    for (const command of [watch, { ...watch, kind: "unwatch" }, { kind: "mark_read", wineId: uuid(9), readTo: at("20") }]) {
      expect(storyRequestSchema.safeParse({ ...request(watch), command }).success).toBe(true);
    }
    expect(storyRequestSchema.safeParse({ ...request(watch), memberId: uuid(3) }).success).toBe(false);
    expect(storyRequestSchema.safeParse({ ...request(watch), command: { kind: "mark_read", wineId: uuid(9) } }).success).toBe(false);
    for (const command of [{ ...watch, wineId: "barolo" }, { kind: "unwatch", wineId: "barolo" }, { kind: "mark_read", wineId: "barolo", readTo: at("20") }]) {
      expect(storyRequestSchema.safeParse({ ...request(watch), command }).success).toBe(false);
    }
  });

  it("proves only the request it answers", () => {
    const result = { version: 1, operationKey: uuid(2), replayed: false, kind: "watch", wineId: uuid(9), outcome: "done" } as const;
    expect(matchesStoryResult(request(watch), result)).toBe(true);
    for (const change of [{ operationKey: uuid(3) }, { kind: "unwatch" as const }, { wineId: uuid(8) }]) expect(matchesStoryResult(request(watch), { ...result, ...change })).toBe(false);
  });

  it("says each refusal in plain sentences, and never why a wine can't be found", () => {
    for (const { status, message } of Object.values(STORY_REFUSALS)) {
      expect(status).toBeGreaterThanOrEqual(400);
      expect(status).toBeLessThan(500);
      expect(message).toMatch(/^[A-Z].*\.$/);
    }
    expect(STORY_REFUSALS.STORY_NOT_FOUND.message).not.toMatch(/hidden|block|private/i);
  });
});
