import { describe, expect, it } from "vitest";

import { FakeReviews } from "./fake";
import { REVIEWS_HOURLY_ALLOWANCES, REVIEWS_VIEWS, type ReviewsCommand, type ReviewsQuery, type ReviewsRead, type ReviewsView } from "./port";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [hill, slope, h18, hNv, s18] = [60, 61, 70, 71, 72].map(uuid);
const accountOf = (n: number) => uuid(n), memberOf = (n: number) => uuid(100 + n);

/** Members 1 to 8, two pages with a 2018 each, and a clock that a test moves. */
function world() {
  const time = { now: Date.parse("2026-12-26T12:00:00Z") };
  const fake = new FakeReviews(() => time.now);
  for (let n = 1; n <= 8; n += 1) fake.join({ accountId: accountOf(n), memberId: memberOf(n), handle: `person_${n}`, displayName: `Person ${n}` });
  fake.addWine(hill, "Example Estate", "Hill", { [h18]: 2018, [hNv]: "non_vintage" });
  fake.addWine(slope, "Example Estate", "Slope", { [s18]: 2018 });
  let keys = 5000;
  const send = async (n: number, command: ReviewsCommand, operationKey = uuid(++keys)) => {
    const answer = await fake.as(accountOf(n)).run({ version: 1, accountId: accountOf(n), operationKey, command });
    return answer.ok ? answer.value : answer.refusal;
  };
  const idOf = (sent: Awaited<ReturnType<typeof send>>) => (typeof sent === "string" ? sent : "reviewId" in sent ? sent.reviewId : sent.priceId);
  const review = async (n: number, halfStars: number, more: Partial<Extract<ReviewsCommand, { kind: "write_review" }>> = {}) =>
    idOf(await send(n, { kind: "write_review", wineId: hill, editionId: null, halfStars, text: null, audience: "everyone", ...more }));
  const price = async (n: number, amountMinor: string, more: Partial<Extract<ReviewsCommand, { kind: "add_price" }>> = {}) =>
    idOf(await send(n, { kind: "add_price", wineId: hill, editionId: null, price: { amountMinor, currency: "EUR" }, shop: "Example Cellars", seenOn: "2026-12-20", ...more }));
  /** Every answer is one that the port allows. */
  async function read<Q extends ReviewsQuery>(n: number | null, query: Q): Promise<ReviewsRead<Q["view"]>> {
    const answer = await fake.as(n === null ? null : accountOf(n)).read(query);
    if (!answer.ok) throw new Error(answer.refusal);
    return REVIEWS_VIEWS[query.view as ReviewsView].parse(answer.value) as ReviewsRead<Q["view"]>;
  }
  return { fake, time, send, review, price, read };
}

describe("one's own review", () => {
  it("is one for each vintage, and a change keeps the version before for its writer", async () => {
    const { review, read, send } = world();
    const first = await review(1, 8, { text: "Cherry." });
    expect(await review(1, 8, { text: "Cherry." })).toBe(first);
    expect(await review(1, 6, { editionId: h18 })).not.toBe(first);
    expect(await review(1, 9, { text: "Darker.", audience: "members" })).toBe(first);
    const { mine, rows } = await read(1, { view: "reviews", wineId: hill });
    expect(mine).toMatchObject({ halfStars: 9, audience: "members", hidden: false, earlier: [{ halfStars: 8, text: "Cherry." }] });
    expect(rows.map(({ halfStars, vintage, own }) => [halfStars, vintage, own])).toEqual([[6, 2018, "everyone"], [9, null, "members"]]);
    expect(await read(2, { view: "reviews", wineId: hill })).toMatchObject({ mine: null, rows: [{ own: null }, { own: null }] });
    expect(await send(2, { kind: "delete_review", reviewId: first })).toBe("REVIEWS_NOT_FOUND");
    expect(await send(1, { kind: "delete_review", reviewId: first })).toMatchObject({ outcome: "done" });
    expect(await send(1, { kind: "delete_review", reviewId: first })).toMatchObject({ outcome: "unchanged" });
    expect((await read(1, { view: "reviews", wineId: hill })).mine).toBeNull();
  });

  it("is the newer one after two pages became one, and deleting it brings no older one back", async () => {
    const { fake, review, read, send } = world();
    await review(1, 4, { wineId: slope, editionId: s18 });
    const newer = await review(1, 10, { editionId: h18 });
    fake.merge(slope, hill);
    fake.merge(s18, h18);
    expect(await read(null, { view: "reviews", wineId: slope, editionId: s18 })).toMatchObject({ wineId: hill, editionId: h18, rating: { count: 1 }, rows: [{ reviewId: newer }] });
    await send(1, { kind: "delete_review", reviewId: newer });
    expect(await read(1, { view: "reviews", wineId: hill })).toMatchObject({ rating: { count: 0 }, rows: [] });
  });

  it("answers the same key once, and refuses it for something else", async () => {
    const { send } = world();
    const command = { kind: "write_review", wineId: hill, editionId: null, halfStars: 8, text: null, audience: "everyone" } as const;
    const first = await send(1, command, uuid(1));
    expect(await send(1, command, uuid(1))).toEqual({ ...first as object, replayed: true });
    expect(await send(1, { ...command, halfStars: 9 }, uuid(1))).toBe("REVIEWS_KEY_CONFLICT");
  });

  it("stops at the hourly allowance and at a switch, but can always be taken back", async () => {
    const { fake, time, review, send } = world();
    const first = await review(1, 2);
    for (let n = 1; n < REVIEWS_HOURLY_ALLOWANCES.review; n += 1) await review(1, 2 + (n % 9));
    expect(await review(1, 10)).toBe("SAFETY_SLOW_DOWN");
    time.now += 3_600_001;
    expect(await review(1, 10)).toBe(first);
    fake.switches.review = false;
    expect(await review(1, 9)).toBe("SAFETY_NOT_OPEN");
    fake.people[0].ageConfirmed = false;
    expect(await send(1, { kind: "delete_review", reviewId: first })).toMatchObject({ outcome: "done" });
  });
});

describe("the rating and the list", () => {
  it("shows an average from five people, and leaves out the producer's own", async () => {
    const { fake, review, read } = world();
    for (const [n, stars] of [[1, 10], [2, 9], [3, 9], [4, 8]]) await review(n, stars);
    expect((await read(null, { view: "reviews", wineId: hill })).rating).toEqual({ count: 4, average: null });
    await review(5, 7);
    fake.staff.add(`${memberOf(6)} Example Estate`);
    await review(6, 10);
    const { rating, rows } = await read(null, { view: "reviews", wineId: hill });
    expect(rating).toEqual({ count: 5, average: 4.3 });
    expect(rows[0]).toMatchObject({ byProducer: true, author: { handle: "person_6" } });
  });

  it("is the same rating for whom somebody blocked, and a mute only thins out the list", async () => {
    const { fake, review, read } = world();
    await review(1, 8);
    fake.blocks.add(`${accountOf(1)} ${accountOf(2)}`);
    fake.mutes.add(`${accountOf(3)} ${accountOf(1)}`);
    for (const n of [2, 3]) expect(await read(n, { view: "reviews", wineId: hill })).toMatchObject({ rating: { count: 1 }, rows: [] });
    expect((await read(4, { view: "reviews", wineId: hill })).rows).toHaveLength(1);
  });

  it("comes in pages, each review once", async () => {
    const { fake, time, review, read } = world();
    for (let n = 0; n < 45; n += 1) {
      fake.addWine(uuid(200 + n), "Example Estate", `Wine ${n}`);
      time.now += n % 3 ? 0 : 3_600_001;
      await review(1, 8, { wineId: uuid(200 + n) });
    }
    const seen: string[] = [];
    for (let after: string | null | undefined; after !== null;) {
      const { rows, next } = await read(2, { view: "person", memberId: memberOf(1), ...(after ? { after } : {}) });
      seen.push(...rows.map(({ reviewId }) => reviewId));
      after = next;
    }
    expect(new Set(seen).size).toBe(45);
    expect(seen).toHaveLength(45);
    await expect(read(2, { view: "person", memberId: memberOf(1), after: "x" })).rejects.toThrow("REVIEWS_REQUEST_INVALID");
  });

  it("goes with a profile that closes, and a page that is hidden", async () => {
    const { fake, review, price, read } = world();
    await review(1, 8, { text: "Cherry." });
    await price(1, "4200");
    fake.close(accountOf(1));
    expect(await read(2, { view: "reviews", wineId: hill })).toMatchObject({ rating: { count: 0 }, rows: [] });
    expect((await read(2, { view: "prices", wineId: hill })).rows).toEqual([]);
    await expect(read(2, { view: "person", memberId: memberOf(1) })).rejects.toThrow("REVIEWS_NOT_FOUND");
    fake.addWine(slope, "Example Estate", "Slope").hidden = true;
    await expect(read(2, { view: "reviews", wineId: slope })).rejects.toThrow("REVIEWS_WINE_NOT_FOUND");
  });
});

describe("prices", () => {
  it("have a range for each vintage and currency from the last two years, and never a name", async () => {
    const { price, read } = world();
    await price(1, "4200", { editionId: h18 });
    await price(2, "3950", { editionId: h18 });
    await price(2, "5000", { editionId: h18, price: { amountMinor: "5000", currency: "USD" } });
    await price(2, "2000", { editionId: hNv });
    await price(3, "900");
    await price(3, "100", { seenOn: "2024-12-25" });
    const { ranges, rows } = await read(1, { view: "prices", wineId: hill });
    expect(ranges.map(({ vintage, currency, low, high, count }) => [vintage, currency, low, high, count])).toEqual([
      [2018, "EUR", "3950", "4200", 2], [2018, "USD", "5000", "5000", 1], ["non_vintage", "EUR", "2000", "2000", 1], [null, "EUR", "900", "900", 1],
    ]);
    expect(rows).toHaveLength(6);
    expect(rows.filter(({ own }) => own).map(({ price: { amountMinor } }) => amountMinor)).toEqual(["4200"]);
    expect(JSON.stringify(rows)).not.toContain(memberOf(2));
    expect(await read(null, { view: "totals", wineIds: [slope, uuid(999), hill] })).toEqual({ rows: [
      { wineId: slope, rating: { count: 0, average: null }, prices: [] },
      { wineId: hill, rating: { count: 0, average: null }, prices: [{ currency: "EUR", low: "900", high: "4200", count: 4 }, { currency: "USD", low: "5000", high: "5000", count: 1 }] },
    ] });
  });

  it("are no older than a day that has begun somewhere, and only their writer takes one back", async () => {
    const { price, send } = world();
    expect(await price(1, "10", { seenOn: "2026-12-28" })).toBe("REVIEWS_REQUEST_INVALID");
    const tomorrow = await price(1, "10", { seenOn: "2026-12-27" });
    expect(await send(2, { kind: "delete_price", priceId: tomorrow })).toBe("REVIEWS_NOT_FOUND");
    expect(await send(1, { kind: "delete_price", priceId: tomorrow })).toMatchObject({ outcome: "done" });
    expect(await send(1, { kind: "delete_price", priceId: tomorrow })).toMatchObject({ outcome: "unchanged" });
  });
});

describe("the copy of one's own data", () => {
  it("holds every review with its earlier versions behind it and every price, newest first, and nobody else's", async () => {
    const { fake, review, price, read, send } = world();
    await review(2, 10, { text: "Not theirs." });
    await price(2, "9900");
    const first = await review(1, 8, { text: "Cherry.", audience: "only_me" });
    const bought = await price(1, "4200", { editionId: h18 });
    const second = await review(1, 4, { wineId: slope, editionId: s18 });
    await review(1, 9, { text: null, audience: "members" });
    await review(1, 10, { text: "Darker.", audience: "only_me" });
    const seen = await price(1, "5000", { wineId: slope });
    await send(1, { kind: "delete_price", priceId: await price(1, "10") });
    fake.hidden.add(first);
    fake.hidden.add(bought);
    fake.addWine(slope, "Example Estate", "Slope").hidden = true;
    const { rows, next } = await read(1, { view: "records" });
    const moment = expect.stringMatching(/^2026-12-26T12:00:00\.\d{6}Z$/);
    const hillWine = { wineId: hill, producer: "Example Estate", name: "Hill", style: null };
    expect([rows, next]).toEqual([[
      { kind: "price", priceId: seen, wineId: slope, editionId: null, wine: null, hidden: false, price: { amountMinor: "5000", currency: "EUR" }, shop: "Example Cellars", seenOn: "2026-12-20", addedAt: moment },
      { kind: "review", reviewId: second, wineId: slope, editionId: s18, wine: null, hidden: false, halfStars: 4, text: null, audience: "everyone", writtenAt: moment, changedAt: null, current: true },
      { kind: "price", priceId: bought, wineId: hill, editionId: h18, wine: { ...hillWine, editionId: h18, vintage: 2018 }, hidden: true, price: { amountMinor: "4200", currency: "EUR" }, shop: "Example Cellars", seenOn: "2026-12-20", addedAt: moment },
      { kind: "review", reviewId: first, wineId: hill, editionId: null, wine: { ...hillWine, editionId: null, vintage: null }, hidden: true, halfStars: 10, text: "Darker.", audience: "only_me", writtenAt: moment, changedAt: moment, current: true },
      { kind: "earlier_version", reviewId: first, halfStars: 9, text: null, at: moment },
      { kind: "earlier_version", reviewId: first, halfStars: 8, text: "Cherry.", at: moment },
    ], null]);
    const [, , , now, middle, oldest] = rows as [unknown, unknown, unknown, { writtenAt: string; changedAt: string }, { at: string }, { at: string }];
    expect(oldest.at).toBe(now.writtenAt);
    expect(oldest.at < middle.at && middle.at < now.changedAt).toBe(true);
  });

  it("keeps the ids as they were written after a merge, and holds the review that the merge set aside", async () => {
    const { fake, review, read, send } = world();
    const older = await review(1, 4, { wineId: slope, editionId: s18 }), newer = await review(1, 10, { editionId: h18 });
    fake.merge(slope, hill);
    fake.merge(s18, h18);
    const now = { wineId: hill, editionId: h18, name: "Hill" };
    expect((await read(1, { view: "records" })).rows).toMatchObject([
      { reviewId: newer, wineId: hill, editionId: h18, wine: now, current: true }, { reviewId: older, wineId: slope, editionId: s18, wine: now, current: false },
    ]);
    await send(1, { kind: "delete_review", reviewId: newer });
    expect((await read(1, { view: "records" })).rows).toEqual([]);
  });

  it("says that the one changed last is current, whichever was written first", async () => {
    const { fake, review, read } = world();
    const first = await review(1, 4, { wineId: slope, editionId: s18 }), second = await review(1, 10, { editionId: h18 });
    await review(1, 5, { wineId: slope, editionId: s18 });
    fake.merge(slope, hill);
    fake.merge(s18, h18);
    expect((await read(1, { view: "records" })).rows).toMatchObject([
      { reviewId: second, current: false }, { reviewId: first, current: true, halfStars: 5 }, { kind: "earlier_version", reviewId: first, halfStars: 4 },
    ]);
  });

  it("comes in pages without a gap or a repeat, also when a review is changed in between", async () => {
    const { fake, time, review, price, read } = world();
    const changedOften = await review(1, 2, { text: "Version 1" });
    for (let n = 2; n <= 45; n += 1) {
      if (n % 20 === 0) time.now += 3_600_001;
      await review(1, 2 + (n % 2), { text: `Version ${n}` });
    }
    const paid = await price(1, "4200"), lines: string[] = [];
    for (let after: string | null | undefined; after !== null;) {
      const { rows, next } = await read(1, { view: "records", ...(after ? { after } : {}) });
      lines.push(...rows.map((row) => (row.kind === "price" ? row.priceId : String(row.text))));
      if (after === undefined) await review(1, 10, { text: "Version 46" });
      after = next;
    }
    expect(lines).toEqual([paid, ...Array.from({ length: 45 }, (_, n) => `Version ${45 - n}`)]);
    expect((await read(1, { view: "records" })).rows[1]).toMatchObject({ kind: "review", reviewId: changedOften, text: "Version 46" });
    for (const after of ["x", `2026-12-20 ${paid}`, `2026-12-26T12:00:00.000001Z ${changedOften}`]) await expect(read(1, { view: "records", after }), after).rejects.toThrow("REVIEWS_REQUEST_INVALID");
    const { next } = await read(1, { view: "records" });
    await expect(read(1, { view: "person", memberId: memberOf(1), after: next! })).rejects.toThrow("REVIEWS_REQUEST_INVALID");
    fake.close(accountOf(1));
    await expect(read(1, { view: "records" })).rejects.toThrow("PEOPLE_NOT_JOINED");
  });

  it("is refused to a visitor, and to no member for age, consent, a suspension or a switch", async () => {
    const { fake, review, read } = world();
    await review(1, 8);
    Object.assign(fake.people[0], { ageConfirmed: false, consent: "withdrawn", suspended: true });
    fake.switches.review = false;
    expect((await read(1, { view: "records" })).rows).toHaveLength(1);
    await expect(read(1, { view: "reviews", wineId: hill })).rejects.toThrow("PEOPLE_AGE_NEEDED");
    await expect(read(null, { view: "records" })).rejects.toThrow("SETUP_AUTH_REQUIRED");
    fake.people[0].disabled = true;
    await expect(read(1, { view: "records" })).rejects.toThrow("SETUP_ACTOR_DISABLED");
  });
});

it("asks a visitor to sign in, and names what stands in a member's way", async () => {
  const { fake, review, send, read } = world();
  const command = { kind: "delete_review", reviewId: uuid(1) } as const;
  expect(await fake.as(null).run({ version: 1, accountId: accountOf(1), operationKey: uuid(1), command })).toEqual({ ok: false, refusal: "SETUP_AUTH_REQUIRED" });
  expect(await fake.as(accountOf(2)).run({ version: 1, accountId: accountOf(1), operationKey: uuid(1), command })).toEqual({ ok: false, refusal: "ACCOUNT_CHANGED" });
  expect(await send(9, command)).toBe("PEOPLE_NOT_JOINED");
  fake.people[1].disabled = true;
  await expect(read(2, { view: "reviews", wineId: hill })).rejects.toThrow("SETUP_ACTOR_DISABLED");
  expect(await review(1, 8, { editionId: s18 })).toBe("REVIEWS_WINE_NOT_FOUND");
});
