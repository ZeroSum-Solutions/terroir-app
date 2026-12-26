import { describe, expect, it } from "vitest";
import { z } from "zod";

import { AUDIENCES, PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import {
  isCounted, isOnlyNarrower, isReviewRefusal, matchesReviewResult, ownReviewSchema, REVIEW_NOTE_MAX, REVIEW_REFUSALS, REVIEW_VIEWS, reviewCommandSchema,
  reviewQuerySchema, reviewRequestSchema, reviewResultSchema, reviewSchema, reviewWords, roughDateSchema, STATEMENT_SOURCES, statementSchema, totalOf,
  totalSchema, type CountFacts, type ReviewCommand,
} from "./port";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AT = "2026-12-26T12:00:00.000001Z";
const wine = { wineId: id(1), editionId: id(2), producer: "Clos Exemple", name: "Les Terrasses", vintage: 2019, style: "red" } as const;
const save = { kind: "save", wineId: id(1), editionId: id(2), base: null, halfStars: 9, note: "Dark fruit.", audience: "members" } as const;
const statement = {
  kind: "add_statement", wineId: id(1), editionId: null, source: "invented", link: null, confidence: "medium", rating: { value: "92", ratings: null },
  saidOn: "1961", words: null,
} as const;
const remove = { kind: "delete", reviewId: id(3) } as const;
const withdraw = { kind: "withdraw_statement", statementId: id(4) } as const;
const accepts = (command: unknown) => reviewCommandSchema.safeParse(command).success;

describe("what a person sends", () => {
  it("takes the four commands and refuses any with a field missing or added", () => {
    for (const command of [save, remove, statement, withdraw]) {
      expect(accepts(command), command.kind).toBe(true);
      for (const field of Object.keys(command)) expect(accepts({ ...command, [field]: undefined }), `${command.kind} without ${field}`).toBe(false);
      for (const extra of ["memberId", "actorId", "byProducer", "counted", "wineName"]) expect(accepts({ ...command, [extra]: id(9) }), extra).toBe(false);
    }
    const request = { version: 1, accountId: id(5), operationKey: id(6), command: save };
    expect([request, { ...request, actorId: id(7) }].map((sent) => reviewRequestSchema.safeParse(sent).success)).toEqual([true, false]);
  });

  it("rates in half stars from one to five", () => {
    const taken = [1, 2, 3, 9, 10, 11, 4.5, "9", null].filter((halfStars) => accepts({ ...save, halfStars }));
    expect(taken).toEqual([2, 3, 9, 10]);
  });

  it("keeps line breaks in a note, takes none at all, and refuses a blank, broken or too long one", () => {
    expect(reviewCommandSchema.parse({ ...save, note: "  One.\nTwo. " })).toMatchObject({ note: "One.\nTwo." });
    expect([null, "x".repeat(REVIEW_NOTE_MAX)].every((note) => accepts({ ...save, note }))).toBe(true);
    for (const note of ["", " \n ", "a\u0000b", "a\tb", "a\u009bb", "a\ud83cb", "x".repeat(REVIEW_NOTE_MAX + 1)]) expect(accepts({ ...save, note })).toBe(false);
  });

  it("asks for one of the four audiences each time, and preselects none", () => {
    for (const audience of AUDIENCES) expect(accepts({ ...save, audience })).toBe(true);
    for (const audience of [undefined, null, "", "friends"]) expect(accepts({ ...save, audience })).toBe(false);
  });

  it("takes a statement with words, a rating on the source's own scale, or both", () => {
    const rated = (source: string, value: string) => accepts({ ...statement, source, rating: { value, ratings: 1200 } });
    expect([rated("xwines", "4.127"), rated("xwines", "92"), rated("invented", "92"), rated("invented", "101"), rated("invented", "9e1")]).toEqual([true, false, true, false, false]);
    expect(accepts({ ...statement, words: "Still young." })).toBe(true);
    expect(accepts({ ...statement, rating: null, words: "Still young." })).toBe(true);
    expect(accepts({ ...statement, rating: null })).toBe(false);
    expect(accepts({ ...statement, source: "a famous critic" })).toBe(false);
    for (const { name, licence, scale } of Object.values(STATEMENT_SOURCES)) expect([name, licence].every(Boolean) && scale.min < scale.max).toBe(true);
  });

  it("takes nine digits at most, which is what the database reads", () => {
    const version = (n: number) => accepts({ ...save, base: { reviewId: id(3), version: n } });
    const ratings = (n: number) => accepts({ ...statement, rating: { value: "92", ratings: n } });
    for (const takes of [version, ratings]) expect([0, 1, 999_999_999, 1_000_000_000].filter(takes)).toEqual([1, 999_999_999]);
  });

  it("links only to a public https address", () => {
    const links = ["https://a.example/wine?id=1", "http://a.example", "javascript:alert(1)", "https://localhost/x", "https://a.example@b.example/", ""];
    expect(links.filter((link) => accepts({ ...statement, link }))).toEqual([links[0]]);
  });

  it("knows a date as far as it is known, and no impossible one", () => {
    const dates = ["1961", "1961-05", "1961-05-12", "2024-02-29", "2023-02-29", "1961-13", "1961-5", "61", "1961-05-12T00:00:00Z", ""];
    expect(dates.filter((date) => roughDateSchema.safeParse(date).success)).toEqual(dates.slice(0, 4));
  });

  it("reads one wine, one person, one's own or the statements, and names no reader", () => {
    const takes = (query: object) => reviewQuerySchema.safeParse(query).success;
    for (const query of [
      { view: "wine", wine: id(1) }, { view: "wine", wine: id(1), edition: id(2), after: "mark" }, { view: "person", member: id(5) }, { view: "mine" },
      { view: "mine", review: id(3) }, { view: "statements", wine: id(1) },
    ]) expect([takes(query), takes({ ...query, accountId: id(5) })]).toEqual([true, false]);
    for (const query of [{}, { view: "wine" }, { view: "wine", wine: "../x" }, { view: "person" }, { view: "mine", member: id(5) }]) expect(takes(query)).toBe(false);
  });
});

describe("sums", () => {
  const by = (...stars: number[]) => stars.map((halfStars, person) => ({ memberId: id(person), halfStars, saidAt: AT }));

  it("shows no average for four reviews, and the right one from five", () => {
    expect(totalOf([])).toEqual({ count: 0, averageTenths: null });
    expect(totalOf(by(10, 10, 10, 10))).toEqual({ count: 4, averageTenths: null });
    // 5 + 4.5 + 4 + 3 + 1 = 17.5 stars from five people: 3.5.
    expect(totalOf(by(10, 9, 8, 6, 2))).toEqual({ count: 5, averageTenths: 35 });
    // 22.5 from six is 3.75, and 21.5 from six is 3.583.
    expect([totalOf(by(10, 9, 8, 8, 6, 4)), totalOf(by(10, 9, 8, 8, 6, 2))].map((total) => total.averageTenths)).toEqual([38, 36]);
    expect([totalOf(by(2, 2, 2, 2, 2)), totalOf(by(10, 10, 10, 10, 10))].map((total) => total.averageTenths)).toEqual([10, 50]);
  });

  it("agrees with a sum in decimals for every pair of count and total", () => {
    for (let people = 5; people <= 12; people += 1) for (let sum = 2 * people; sum <= 10 * people; sum += 1) {
      const stars = Array.from({ length: people }, (_, i) => Math.floor(sum / people) + (i < sum % people ? 1 : 0));
      // A half rounds up. The tiny extra covers sums such as 3.45, which a decimal number holds a little too low.
      expect(totalOf(by(...stars)).averageTenths, `${sum} from ${people}`).toBe(Math.round((sum / 2 / people) * 10 + 1e-9));
    }
  });

  it("gives a person one voice for the wine, which is what they said last, however many vintages they wrote about", () => {
    const alone = Array.from({ length: 30 }, (_, i) => ({ memberId: id(9), halfStars: 2, saidAt: `2026-12-${String(i + 1).padStart(2, "0")}T12:00:00.000000Z` }));
    expect(totalOf(alone)).toEqual({ count: 1, averageTenths: null });
    // Five people with 5 stars and one with 1 star are 26 stars from six, not 55 from 35.
    expect(totalOf([...by(10, 10, 10, 10, 10), ...alone])).toEqual({ count: 6, averageTenths: 43 });
    const changed = { memberId: id(9), halfStars: 10, saidAt: "2026-12-31T12:00:00.000000Z" };
    expect([[changed, ...alone], [...alone, changed]].map((theirs) => totalOf([...by(10, 10, 10, 10, 10), ...theirs]).averageTenths)).toEqual([50, 50]);
  });

  it("has an average exactly from five people on", () => {
    const totals = [{ count: 4, averageTenths: 40 }, { count: 5, averageTenths: null }, { count: 4, averageTenths: null }, { count: 5, averageTenths: 40 }];
    expect(totals.map((total) => totalSchema.safeParse(total).success)).toEqual([false, false, true, true]);
  });

  it("counts only what every member could open, once per person, and never a producer's own", () => {
    const facts: CountFacts = { audience: "members", current: true, gone: false, byProducer: false, writerStands: true };
    expect(AUDIENCES.filter((audience) => isCounted({ ...facts, audience }))).toEqual(["everyone", "members"]);
    for (const change of [{ current: false }, { gone: true }, { byProducer: true }, { writerStands: false }]) expect(isCounted({ ...facts, ...change })).toBe(false);
  });

  it("calls a change narrower only when nothing else changed", () => {
    const said = { halfStars: 8, note: "Good.", audience: "members" } as const;
    expect(AUDIENCES.filter((audience) => isOnlyNarrower(said, { ...said, audience }))).toEqual(["followers", "only_me"]);
    expect(isOnlyNarrower(said, { ...said, audience: "only_me", halfStars: 2 }) || isOnlyNarrower(said, { ...said, audience: "only_me", note: null })).toBe(false);
  });

  it("puts a review into words for a report, with the wine it is about", () => {
    expect(reviewWords(wine, { halfStars: 9, note: "Good.\nBuy." })).toBe("Clos Exemple, Les Terrasses, 2019\n4.5 of 5 stars\nGood.\nBuy.");
    expect(reviewWords({ ...wine, editionId: null, vintage: null }, { halfStars: 4, note: null })).toBe("Clos Exemple, Les Terrasses\n2 of 5 stars");
  });
});

describe("what comes back", () => {
  const request = (command: ReviewCommand) => ({ version: 1 as const, accountId: id(5), operationKey: id(6), command });
  const answered = { version: 1, operationKey: id(6), replayed: false };

  it("proves only the request it answers", () => {
    const saved = reviewResultSchema.parse({ ...answered, kind: "save", outcome: "done", reviewId: id(3), reviewVersion: 2 });
    const deleted = reviewResultSchema.parse({ ...answered, kind: "delete", outcome: "done", reviewId: id(3) });
    const gone = reviewResultSchema.parse({ ...answered, kind: "withdraw_statement", outcome: "unchanged", statementId: id(4) });
    expect([request(save), request({ ...save, base: { reviewId: id(3), version: 1 } })].map((sent) => matchesReviewResult(sent, saved))).toEqual([true, true]);
    expect(matchesReviewResult(request({ ...save, base: { reviewId: id(8), version: 1 } }), saved)).toBe(false);
    expect(matchesReviewResult({ ...request(save), operationKey: id(7) }, saved)).toBe(false);
    expect([matchesReviewResult(request(remove), deleted), matchesReviewResult(request({ ...remove, reviewId: id(8) }), deleted)]).toEqual([true, false]);
    expect([matchesReviewResult(request(withdraw), gone), matchesReviewResult(request({ ...withdraw, statementId: id(8) }), gone)]).toEqual([true, false]);
    expect(matchesReviewResult(request(remove), saved)).toBe(false);
  });

  it("keeps no words in the answer to a command, so that a delete leaves none behind", () => {
    const fields = JSON.stringify(z.toJSONSchema(reviewResultSchema));
    expect(fields).toContain("reviewVersion");
    expect(fields).not.toMatch(/note|words|halfStars|audience/);
  });

  const review = {
    reviewId: id(3), wine, writer: { state: "member", memberId: id(5), handle: "vera_01", displayName: "Vera" }, isMine: false, halfStars: 9, note: null,
    writtenAt: AT, editedAt: null, byProducer: false, counted: true, audience: null,
  };
  const own = { isMine: true, audience: "members" };
  it("has no field for the audience of somebody else's review, how often it was saved, or the producer's name", () => {
    const parse = (change: object) => reviewSchema.safeParse({ ...review, ...change }).success;
    expect(parse({}) && parse({ note: "An odd\u0000 old one", editedAt: AT })).toBe(true);
    for (const extra of [{ audience: "followers" }, { version: 3 }, { producerPageId: id(8) }, { hidden: false }]) expect(parse(extra)).toBe(false);
    expect([parse(own), parse({ ...own, audience: null })]).toEqual([true, false]);
    expect([parse({ byProducer: true }), parse({ byProducer: true, counted: false })]).toEqual([false, true]);
    for (const audience of ["followers", "only_me"]) expect([parse({ ...own, audience }), parse({ ...own, audience, counted: false })]).toEqual([false, true]);
    expect([parse({ writer: { state: "former" } }), parse({ writer: { state: "former" }, counted: false })]).toEqual([false, true]);
  });

  it("shows nothing of one's own hidden review but that it is hidden", () => {
    const parse = (own: object) => ownReviewSchema.safeParse(own).success;
    expect(parse({ state: "hidden", reviewId: id(3) })).toBe(true);
    expect(parse({ state: "hidden", reviewId: id(3), note: "Rude." })).toBe(false);
    const shown = { state: "shown", reviewId: id(3), version: 1, halfStars: 9, note: null, audience: "members", writtenAt: AT, savedAt: AT, byProducer: false, counted: true };
    expect([shown, { ...shown, audience: "only_me" }, { ...shown, byProducer: true }, { ...shown, audience: "only_me", counted: false }].map(parse)).toEqual([true, false, false, true]);
  });

  it("gives a visitor nothing of their own, and a vintage's total only for a vintage", () => {
    const total = { count: 1, averageTenths: null };
    const page = { version: 1, view: "wine", wine, accountId: null, totals: { wine: total, vintage: total }, mine: null, rows: [review], next: null };
    const parse = (change: object) => REVIEW_VIEWS.wine.safeParse({ ...page, ...change }).success;
    expect(parse({})).toBe(true);
    for (const change of [{ mine: { state: "hidden", reviewId: id(3) } }, { rows: [{ ...review, ...own }] }]) expect([parse(change), parse({ ...change, accountId: id(9) })]).toEqual([false, true]);
    const whole = { ...wine, editionId: null, vintage: null };
    expect([parse({ wine: whole }), parse({ wine: whole, totals: { wine: total, vintage: null } })]).toEqual([false, true]);
  });

  it("shows a statement with its source, and never who added it", () => {
    const shown = { statementId: id(4), wine, source: "xwines", link: null, confidence: "medium", rating: { value: "4.1", ratings: 312 }, saidOn: null, words: null, addedAt: AT };
    expect([shown, { ...shown, addedBy: id(5) }].map((row) => statementSchema.safeParse(row).success)).toEqual([true, false]);
  });

  it("says each refusal in plain sentences, and never hints at a block", () => {
    for (const [code, { status, message }] of Object.entries(REVIEW_REFUSALS)) {
      expect(message, code).toMatch(/^[A-Z][^_]+\.$/);
      expect(message.toLowerCase(), code).not.toMatch(/block|actor|scope/);
      expect(status >= 400 && status < 500, code).toBe(true);
    }
    expect([isReviewRefusal("REVIEW_STALE"), isReviewRefusal("toString"), isReviewRefusal(Object.keys(PEOPLE_REFUSALS)[3])]).toEqual([true, false, false]);
  });
});
