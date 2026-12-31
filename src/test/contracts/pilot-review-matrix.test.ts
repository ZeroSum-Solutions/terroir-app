// Who reads a review and a price, and who writes, once in SQL and once in the fake of the port. The rows are those that
// supabase/tests/0222_wine_reviews.sql holds the database to, so a rule that changes on one side only fails here or there.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { FakeReviews, type FakePerson } from "@/domains/pilot/reviews/fake";
import { REVIEWS_HOURLY_ALLOWANCES, type ReviewsCommand } from "@/domains/pilot/reviews/port";

const id = (n: number) => `f2220000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const WRITER = 1, READER = 2, WINE = 3;
/** `account` null is a visitor. Without `joins` the account has not joined. */
const READERS: Record<string, { account: number | null; joins?: Partial<FakePerson> }> = {
  writer: { account: WRITER, joins: {} }, follower: { account: READER, joins: {} }, member: { account: READER, joins: {} }, blocked: { account: READER, joins: {} },
  no_consent: { account: READER, joins: { consent: "withdrawn" } }, suspended: { account: READER, joins: { suspended: true } }, old_age: { account: READER, joins: { ageConfirmed: false } },
  not_joined: { account: READER }, visitor: { account: null },
};
const STATES = ["everyone", "members", "followers", "only_me", "hidden", "withdrawn"] as const;

const suite = readFileSync("supabase/tests/0222_wine_reviews.sql", "utf8");
const rows = [...suite.slice(suite.indexOf("-- matrix\n"), suite.indexOf("-- end of matrix")).matchAll(/\('(\w+)','(\w+)','(\w+)','(\w+)','(\w+)'\)/g)].map(([, ...row]) => row);

it("has one row for each reader in each state", () => {
  const all = Object.keys(READERS).flatMap((reader) => STATES.map((state) => `${reader}, ${state}`));
  expect(rows.map(([reader, state]) => `${reader}, ${state}`).sort()).toEqual(all.sort());
});

it.each(rows)("%s, %s: the fake says the same as the database", async (reader, state, reviews, prices, writes) => {
  const fake = new FakeReviews(), { account, joins } = READERS[reader];
  const writer = fake.join({ accountId: id(WRITER), memberId: id(11), handle: "writer", displayName: "Writer" });
  if (joins && account === READER) fake.join({ accountId: id(READER), memberId: id(12), handle: "reader", displayName: "Reader", ...joins });
  if (reader === "follower") fake.follows.add(`${id(12)} ${id(11)}`);
  if (reader === "blocked") fake.blocks.add(`${id(WRITER)} ${id(READER)}`);
  fake.addWine(id(WINE), "Clos Exemple", "Cuvée");
  const run = (accountId: number | null, n: number, command: ReviewsCommand) =>
    fake.as(accountId === null ? null : id(accountId)).run({ version: 1, accountId: id(accountId ?? READER), operationKey: id(90 + n), command });
  const audience = state === "hidden" || state === "withdrawn" ? "everyone" : (state as (typeof STATES)[0]);
  const review = await run(WRITER, 1, { kind: "write_review", wineId: id(WINE), editionId: null, halfStars: 8, text: null, audience });
  const price = await run(WRITER, 2, { kind: "add_price", wineId: id(WINE), editionId: null, price: { amountMinor: "800", currency: "EUR" }, shop: "Example Cellars", seenOn: "2026-01-02" });
  if (!review.ok || !price.ok || !("reviewId" in review.value) || !("priceId" in price.value)) throw new Error("nothing was written");
  if (state === "hidden") fake.hidden.add(review.value.reviewId).add(price.value.priceId);
  if (state === "withdrawn") writer.consent = "withdrawn";
  // As the route asks: an account that has not joined reads as a visitor.
  const port = fake.as(account === null || !joins ? null : id(account));
  for (const [view, want] of [["reviews", reviews], ["prices", prices]] as const) {
    const read = await port.read({ view, wineId: id(WINE) });
    expect(read.ok ? String(read.value.rows.length) : read.refusal).toBe(want);
  }
  const written = await run(account, 3, { kind: "write_review", wineId: id(WINE), editionId: null, halfStars: 3, text: null, audience: "everyone" });
  expect(written.ok ? written.value.outcome : written.refusal).toBe(writes);
});

it("states the allowances that the migration sets", () => {
  const migration = readFileSync("supabase/migrations/0222_wine_reviews.sql", "utf8");
  const [, list] = /write_allowances\(action,hourly\) values(.*);/.exec(migration)!;
  expect(Object.fromEntries([...list.matchAll(/\('(\w+)',(\d+)\)/g)].map(([, action, hourly]) => [action, Number(hourly)]))).toEqual(REVIEWS_HOURLY_ALLOWANCES);
});
