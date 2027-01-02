import { describe, expect, it } from "vitest";

import { isReviewsRefusal, matchesReviewsResult, reviewsCommandSchema, reviewsQuerySchema, reviewsViewAnswerSchema, type ReviewsCommand, type ReviewsRequest, type ReviewsResult } from "./port";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [account, wineId, editionId, key, other] = [1, 2, 3, 4, 5].map(uuid);
const review = { kind: "write_review", wineId, editionId, halfStars: 9, text: "Cherry.", audience: "everyone" } as const;
const price = { kind: "add_price", wineId, editionId: null, price: { amountMinor: "4200", currency: "EUR" }, shop: "Example Cellars", seenOn: "2026-12-20" } as const;
const takes = (command: unknown) => reviewsCommandSchema.safeParse(command).success;

describe("a command", () => {
  it("takes whole stars and halves from one to five", () => {
    expect([2, 3, 10].every((halfStars) => takes({ ...review, halfStars }))).toBe(true);
    expect([0, 1, 11, 4.5, "9", null].some((halfStars) => takes({ ...review, halfStars }))).toBe(false);
  });

  it("takes words that can be stored, trimmed, or none", () => {
    expect(reviewsCommandSchema.parse({ ...review, text: "  Two\nlines " })).toMatchObject({ text: "Two\nlines" });
    expect(takes({ ...review, text: null })).toBe(true);
    for (const text of ["", "  ", "a\tb", "a\u0000", "\ud800", "x".repeat(2001), undefined]) expect(takes({ ...review, text })).toBe(false);
  });

  it("takes a price above zero in a known currency, from a named place, on a day from 2000 on", () => {
    expect(reviewsCommandSchema.parse({ ...price, shop: " Example \n Cellars " })).toEqual(price);
    for (const change of [{ price: { amountMinor: "0", currency: "EUR" } }, { price: { amountMinor: "4.2", currency: "EUR" } }, { price: { amountMinor: "42", currency: "XYZ" } },
      { shop: " " }, { shop: "..." }, { shop: "x".repeat(121) }, { seenOn: "1999-12-31" }, { seenOn: "2026-02-30" }, { seenOn: "2026-12-20T00:00:00Z" }, { own: true }]) expect(takes({ ...price, ...change })).toBe(false);
  });
});

it("knows an answer to another request", () => {
  const ask = (command: ReviewsCommand): ReviewsRequest => ({ version: 1, accountId: account, operationKey: key, command });
  const said = { version: 1, operationKey: key, replayed: false, outcome: "done" } as const;
  const wrote: ReviewsResult = { ...said, kind: "write_review", reviewId: other }, took: ReviewsResult = { ...said, kind: "delete_price", priceId: other };
  expect(matchesReviewsResult(ask(review), wrote)).toBe(true);
  expect(matchesReviewsResult(ask(review), { ...wrote, operationKey: other })).toBe(false);
  expect(matchesReviewsResult(ask(price), wrote)).toBe(false);
  expect(matchesReviewsResult(ask({ kind: "delete_review", reviewId: account }), { ...wrote, kind: "delete_review" })).toBe(false);
  expect(matchesReviewsResult(ask({ kind: "delete_price", priceId: other }), took)).toBe(true);
  expect(matchesReviewsResult(ask({ kind: "delete_price", priceId: account }), took)).toBe(false);
});

it("asks totals for one to twenty different wines, also as an address holds them", () => {
  const ids = Array.from({ length: 21 }, (_, index) => uuid(100 + index));
  const query = (wineIds: unknown) => reviewsQuerySchema.safeParse({ view: "totals", wineIds });
  expect(query(ids.slice(0, 20).join(",")).data).toEqual({ view: "totals", wineIds: ids.slice(0, 20) });
  expect(query(ids.slice(0, 2)).success).toBe(true);
  for (const wrong of ["", [], ids, `${wineId},${wineId}`, `${wineId},`, undefined]) expect(query(wrong).success).toBe(false);
});

it("gives somebody's records to that member alone, a page at a time", () => {
  const at = "2026-12-26T12:00:00.000001Z", wine = { wineId, editionId, producer: "Example Estate", name: "Hill", vintage: 2018, style: "red" };
  const written = { kind: "review", reviewId: other, wineId, editionId, wine, hidden: false, halfStars: 9, text: null, audience: "only_me", writtenAt: at, changedAt: null, current: true };
  const before = { kind: "earlier_version", reviewId: other, halfStars: 8, text: "Cherry.", at };
  const paid = { kind: "price", priceId: other, wineId, editionId: null, wine: null, hidden: true, price: price.price, shop: price.shop, seenOn: price.seenOn, addedAt: at };
  const says = (rows: unknown[], accountId: string | null = account) =>
    reviewsViewAnswerSchema("records").safeParse({ version: 1, accountId, view: "records", body: { rows, next: null } }).success;
  expect([says([written, before, paid]), says([])]).toEqual([true, true]);
  expect([says([written], null), says([], null), says(Array(21).fill(before))]).toEqual([false, false, false]);
  for (const row of [written, before, paid]) {
    for (const field of Object.keys(row)) expect(says([{ ...row, [field]: undefined }]), `${row.kind} without ${field}`).toBe(false);
    expect(says([{ ...row, memberId: account }])).toBe(false);
  }
  const asks = (query: object) => reviewsQuerySchema.safeParse({ view: "records", ...query }).success;
  expect([asks({}), asks({ after: "mark" }), asks({ memberId: account }), asks({ after: "" })]).toEqual([true, true, false, false]);
});

it("knows its refusals by name", () => {
  expect(isReviewsRefusal("REVIEWS_WINE_NOT_FOUND")).toBe(true);
  expect(isReviewsRefusal("toString")).toBe(false);
});
