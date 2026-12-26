import { beforeEach, describe, expect, it } from "vitest";

import type { NamedWine, PickedWine } from "@/domains/pilot/wines/port";
import { createFakeReviews, type FakeMember, type FakeReviews, type FakeReviewsOptions } from "./fake";
import {
  matchesReviewResult, REVIEW_HOURLY_ALLOWANCE, REVIEW_PAGE, REVIEW_VIEWS, reviewResultSchema, type ReviewCommand, type ReviewQuery, type ReviewRead, type ReviewResult,
} from "./port";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Accounts, and the member id of each one's profile. */
const [ana, bo, cy, dee, eli, fay, mod] = [1, 2, 3, 4, 5, 6, 7].map(id);
const member = (account: string) => id(100 + Number(account.slice(-3)));
/** Two pages with a 2019 each. The first test about merges makes them one. */
const [page, other, v2019, v2020, other2019] = [201, 202, 211, 212, 213].map(id);

let people: FakeMember[], options: FakeReviewsOptions & { merged: boolean; hiddenPages: Set<string> }, fake: FakeReviews, time: number, keys: number;

function wineNow({ wineId, editionId }: PickedWine): NamedWine | null {
  const at = options.merged && wineId === other ? page : wineId;
  const edition = options.merged && editionId === other2019 ? v2019 : editionId;
  const vintages: Record<string, Record<string, number>> = { [page]: { [v2019]: 2019, [v2020]: 2020 }, [other]: { [other2019]: 2019 } };
  const vintage = edition === null ? null : vintages[at]?.[edition];
  if (!(at in vintages) || vintage === undefined) return null;
  return { wineId: at, editionId: edition, producer: "Clos Exemple", name: at === page ? "Les Terrasses" : "Terrasses", vintage, style: "red" };
}

beforeEach(() => {
  time = Date.parse("2026-12-26T12:00:00Z");
  keys = 10_000;
  people = [ana, bo, cy, dee, eli, fay, mod].map((accountId, i) => ({
    accountId, memberId: member(accountId), handle: `person_${i}`, displayName: `Person ${i}`, moderator: accountId === mod,
  }));
  options = { members: people, wine: wineNow, wineHidden: (wineId) => options.hiddenPages.has(wineId), now: () => time, merged: false, hiddenPages: new Set() };
  fake = createFakeReviews(options);
});

const who = (account: string) => people.find((person) => person.accountId === account && !person.closed)!;
/** Sends a command and checks that the answer fits the port and proves the request. A string is a refusal. */
async function send(accountId: string | null, command: ReviewCommand, operationKey = id(++keys)): Promise<ReviewResult | string> {
  const sent = { version: 1 as const, accountId: accountId ?? ana, operationKey, command };
  const answer = await fake.as(accountId).run(sent);
  if (!answer.ok) return answer.refusal;
  expect(matchesReviewResult(sent, reviewResultSchema.parse(answer.value))).toBe(true);
  return answer.value;
}
async function read<Q extends ReviewQuery>(accountId: string | null, query: Q): Promise<ReviewRead<Q["view"]>> {
  const answer = await fake.as(accountId).read(query);
  if (!answer.ok) throw new Error(answer.refusal);
  expect(REVIEW_VIEWS[query.view].parse(answer.value)).toEqual(answer.value);
  return answer.value;
}
const refusalOf = (accountId: string | null, query: ReviewQuery) => read(accountId, query).then(() => null, (error: Error) => error.message);
type Save = Extract<ReviewCommand, { kind: "save" }>;
const said = (change: Partial<Save> = {}): Save => ({ kind: "save", wineId: page, editionId: v2019, base: null, halfStars: 8, note: "Dark fruit.", audience: "members", ...change });
/** Saves a review and gives its id. */
async function write(accountId: string, change: Partial<Save> = {}): Promise<string> {
  const saved = await send(accountId, said(change));
  if (typeof saved === "string" || saved.kind !== "save") throw new Error(String(saved));
  return saved.reviewId;
}
const unchecked = {
  kind: "add_statement", wineId: page, editionId: v2019, source: "invented", link: null, confidence: "low", rating: null, saidOn: null, words: "Closed at first.",
} as const;
const wine = { view: "wine", wine: page } as const;
const vintage = { ...wine, edition: v2019 } as const;
const seen = async (accountId: string | null, query: ReviewQuery = vintage) => ((await read(accountId, query)).rows as { reviewId: string }[]).map((row) => row.reviewId);

describe("writing", () => {
  it("keeps one review per vintage, and counts no vintage as one of its own", async () => {
    const first = await write(ana);
    expect(await send(ana, said({ halfStars: 2 }))).toBe("REVIEW_STALE");
    const none = await write(ana, { editionId: null });
    expect(await seen(ana, wine)).toEqual([none, first]);
    expect((await read(ana, wine)).mine).toMatchObject({ reviewId: none });
    expect((await read(ana, vintage)).mine).toMatchObject({ reviewId: first, version: 1, audience: "members" });
    expect((await read(ana, { ...wine, edition: v2020 })).mine).toBeNull();
  });

  it("gives the stars, the note and the time back, to its writer and in the list", async () => {
    const reviewId = await write(ana);
    const before = await read(ana, vintage);
    expect([before.mine, before.rows[0]]).toMatchObject([{ halfStars: 8, note: "Dark fruit." }, { halfStars: 8, note: "Dark fruit." }]);
    time += 60_000;
    await send(ana, said({ base: { reviewId, version: 1 }, note: null }));
    const after = await read(ana, vintage);
    expect([after.mine, after.rows[0]]).toMatchObject([{ halfStars: 8, note: null }, { halfStars: 8, note: null }]);
    const savedAt = ({ mine }: typeof before) => (mine?.state === "shown" ? mine.savedAt : "");
    expect([savedAt(before) > "", savedAt(after) > savedAt(before)]).toEqual([true, true]);
    const [{ writtenAt }] = before.rows;
    expect([after.mine, after.rows[0]]).toMatchObject([{ writtenAt }, { writtenAt, editedAt: savedAt(after) }]);
  });

  it("keeps the older versions for the writer alone, and moves nothing in the list", async () => {
    const first = await write(ana), later = await write(bo);
    time += 60_000;
    const change = said({ base: { reviewId: first, version: 1 }, halfStars: 4, note: "Changed my mind.", audience: "everyone" });
    expect(await send(ana, change)).toMatchObject({ outcome: "done", reviewVersion: 2 });
    const { rows } = await read(cy, vintage);
    expect(rows.map((row) => [row.reviewId, row.halfStars, row.editedAt !== null])).toEqual([[later, 8, false], [first, 4, true]]);
    expect((await read(ana, { view: "mine", review: first })).rows.map((row) => [row.version, row.halfStars, row.note, row.audience, row.state])).toEqual([
      [2, 4, "Changed my mind.", "everyone", "current"], [1, 8, "Dark fruit.", "members", "earlier"],
    ]);
    expect(await refusalOf(bo, { view: "mine", review: first })).toBe("REVIEW_NOT_FOUND");
  });

  it("hands out the version that the form needs, and doesn't call a new audience a change of the review", async () => {
    const reviewId = await write(ana, { audience: "everyone" });
    await send(ana, said({ base: { reviewId, version: 1 }, audience: "members" }));
    expect((await read(bo, vintage)).rows).toMatchObject([{ editedAt: null, audience: null }]);
    const { mine } = await read(ana, vintage);
    const base = mine?.state === "shown" ? { reviewId, version: mine.version } : null;
    expect(await send(ana, said({ base, halfStars: 4 }))).toMatchObject({ outcome: "done", reviewVersion: 3 });
  });

  it("refuses a form that was opened on something older, and one for another vintage's review", async () => {
    const reviewId = await write(ana);
    await send(ana, said({ base: { reviewId, version: 1 }, halfStars: 4 }));
    for (const change of [{ base: { reviewId, version: 1 } }, { base: { reviewId: id(999), version: 2 } }, { editionId: v2020, base: { reviewId, version: 2 } }]) {
      expect(await send(ana, said(change))).toBe("REVIEW_STALE");
    }
    await send(ana, { kind: "delete", reviewId });
    expect(await send(ana, said({ base: { reviewId, version: 2 } }))).toBe("REVIEW_STALE");
    const hers = await write(ana);
    expect(hers).not.toBe(reviewId);
    expect(await send(bo, said({ base: { reviewId: hers, version: 1 }, halfStars: 2, note: "Not mine." }))).toBe("REVIEW_STALE");
    expect((await read(cy, vintage)).rows).toMatchObject([{ reviewId: hers, halfStars: 8, note: "Dark fruit." }]);
  });

  it("gives a repeated request its first answer, also after a delete, and refuses the key for anything else", async () => {
    const key = id(1), first = await send(ana, said(), key);
    await send(ana, { kind: "delete", reviewId: (first as { reviewId: string }).reviewId });
    expect(await send(ana, said(), key)).toEqual({ ...(first as ReviewResult), replayed: true });
    expect(await send(ana, said({ halfStars: 2 }), key)).toBe("REVIEW_KEY_CONFLICT");
    expect(await send(bo, said(), key)).toMatchObject({ replayed: false });
    expect(await seen(ana)).toHaveLength(1);
  });

  it("does so for every command, and takes no key for a second kind", async () => {
    const twice = async (account: string, command: ReviewCommand) => {
      const key = id(++keys), first = await send(account, command, key) as ReviewResult;
      expect(await send(account, command, key)).toEqual({ ...first, replayed: true });
      return { key, first };
    };
    const saved = await twice(ana, said()), reviewId = (saved.first as { reviewId: string }).reviewId;
    expect(await send(ana, { kind: "delete", reviewId }, saved.key)).toBe("REVIEW_KEY_CONFLICT");
    expect((await twice(ana, { kind: "delete", reviewId })).first).toMatchObject({ outcome: "done" });
    const added = await twice(mod, unchecked);
    const { rows } = await read(null, { view: "statements", wine: page });
    expect(rows.map((row) => row.statementId)).toEqual([(added.first as { statementId: string }).statementId]);
    expect((await twice(mod, { kind: "withdraw_statement", statementId: rows[0].statementId })).first).toMatchObject({ outcome: "done" });
  });

  it("asks everything of a new or changed review, and nothing of one that only shows less", async () => {
    const reviewId = await write(ana, { audience: "everyone" });
    const cases: [Partial<FakeMember>, string][] = [
      [{ ageMissing: true }, "PEOPLE_AGE_NEEDED"], [{ consent: "outdated" }, "PEOPLE_CONSENT_NEEDED"], [{ consent: "withdrawn" }, "PEOPLE_CONSENT_NEEDED"], [{ suspended: true }, "SAFETY_SUSPENDED"],
    ];
    for (const [change, refusal] of cases) {
      const before = { ...who(ana) };
      Object.assign(who(ana), change);
      expect(await send(ana, said({ editionId: null }))).toBe(refusal);
      expect(await send(ana, said({ base: { reviewId, version: 1 }, halfStars: 2, audience: "only_me" }))).toBe(refusal);
      expect(await send(ana, said({ base: { reviewId, version: 1 }, audience: "everyone" }))).toMatchObject({ outcome: "unchanged", reviewVersion: 1 });
      Object.assign(who(ana), { ageMissing: false, consent: "given", suspended: false }, before);
    }
    fake.switchedOn = false;
    expect(await send(ana, said({ editionId: null }))).toBe("SAFETY_NOT_OPEN");
    who(ana).suspended = true;
    expect(await send(ana, said({ base: { reviewId, version: 1 }, audience: "only_me" }))).toMatchObject({ outcome: "done", reviewVersion: 2 });
    expect(await seen(bo)).toEqual([]);
    expect(await send(ana, said({ base: { reviewId, version: 2 }, audience: "members" }))).toBe("SAFETY_SUSPENDED");
  });

  it("stops at the hourly allowance, and starts again an hour later", async () => {
    let reviewId = "";
    for (let version = 0; version < REVIEW_HOURLY_ALLOWANCE.review; version += 1) {
      reviewId = await write(ana, { base: version === 0 ? null : { reviewId, version }, halfStars: 2 + (version % 2) });
    }
    const next = said({ base: { reviewId, version: REVIEW_HOURLY_ALLOWANCE.review }, halfStars: 9 });
    expect(await send(ana, next)).toBe("SAFETY_SLOW_DOWN");
    expect(await send(bo, said())).toMatchObject({ outcome: "done" });
    time += 3_600_000;
    expect(await send(ana, next)).toMatchObject({ outcome: "done" });
  });

  it("refuses a visitor, another account's page, an account that is off or hasn't joined, and a wine that isn't there", async () => {
    expect(await send(null, said())).toBe("SETUP_AUTH_REQUIRED");
    expect(await fake.as(bo).run({ version: 1, accountId: ana, operationKey: id(1), command: said() })).toEqual({ ok: false, refusal: "ACCOUNT_CHANGED" });
    expect(await send(id(99), said())).toBe("PEOPLE_NOT_JOINED");
    who(ana).turnedOff = true;
    expect(await send(ana, said())).toBe("SETUP_ACTOR_DISABLED");
    for (const change of [{ wineId: id(999) }, { editionId: other2019 }]) expect(await send(bo, said(change))).toBe("WINES_NOT_FOUND");
    options.hiddenPages.add(page);
    expect(await send(bo, said())).toBe("WINES_NOT_FOUND");
  });
});

it("gives no reviews and no statements of a page that a moderator hid, that isn't there, or of a vintage of another wine", async () => {
  await write(ana, { audience: "everyone" });
  await send(mod, unchecked);
  const refusals = async (at: { wine: string; edition?: string }) => {
    const answers: (string | null)[] = [];
    for (const reader of [null, ana]) for (const view of ["wine", "statements"] as const) answers.push(await refusalOf(reader, { view, ...at }));
    return answers;
  };
  const notFound = Array(4).fill("WINES_NOT_FOUND"), there = { wine: page, edition: v2019 };
  for (const at of [{ wine: id(999) }, { wine: page, edition: id(999) }, { wine: page, edition: other2019 }]) expect(await refusals(at)).toEqual(notFound);
  expect(await refusals(there)).toEqual(Array(4).fill(null));
  options.hiddenPages.add(page);
  for (const at of [{ wine: page }, there]) expect(await refusals(at)).toEqual(notFound);
});

it("tells an account that never joined that it has no reviews, and not that it must join", async () => {
  const reviewId = await write(ana), never = id(99);
  expect(await seen(never, { view: "mine" })).toEqual([]);
  expect([await refusalOf(never, { view: "mine", review: reviewId }), await send(never, { kind: "delete", reviewId })]).toEqual(["REVIEW_NOT_FOUND", "REVIEW_NOT_FOUND"]);
});

describe("deleting", () => {
  it("takes every version away, for the writer too, and only for the writer", async () => {
    const reviewId = await write(ana);
    await send(ana, said({ base: { reviewId, version: 1 }, note: "Changed my mind." }));
    expect(await send(bo, { kind: "delete", reviewId })).toBe("REVIEW_NOT_FOUND");
    expect(await send(ana, { kind: "delete", reviewId })).toMatchObject({ outcome: "done" });
    expect([await seen(ana), await seen(ana, { view: "mine" }), (await read(ana, vintage)).mine]).toEqual([[], [], null]);
    expect(await send(ana, { kind: "delete", reviewId })).toMatchObject({ outcome: "unchanged" });
  });

  it("is never refused for age, consent, suspension, a hidden review or a closed profile", async () => {
    const reviewId = await write(ana);
    Object.assign(who(ana), { ageMissing: true, consent: "withdrawn", suspended: true, closed: true });
    options.hidden = () => true;
    options.hiddenPages.add(page);
    fake.switchedOn = false;
    expect(await send(ana, { kind: "delete", reviewId })).toMatchObject({ outcome: "done" });
  });
});

describe("who sees a review", () => {
  it("goes by its audience", async () => {
    options.follows = (viewer, writer) => viewer === bo && writer === ana;
    const ids: string[] = [];
    for (const [audience, slot] of [["everyone", { editionId: v2019 }], ["members", { editionId: v2020 }], ["followers", { editionId: null }], ["only_me", { wineId: other, editionId: null }]] as const) {
      ids.push(await write(ana, { audience, ...slot }));
    }
    const all = async (reader: string | null) => [...await seen(reader, wine), ...await seen(reader, { view: "wine", wine: other })].sort();
    expect(await all(null)).toEqual([ids[0]]);
    expect(await all(id(99))).toEqual([ids[0]]); // signed in, not joined
    expect(await all(cy)).toEqual([ids[0], ids[1]].sort());
    expect(await all(bo)).toEqual([ids[0], ids[1], ids[2]].sort());
    expect(await all(ana)).toEqual([...ids].sort());
    const own = (await read(ana, wine)).rows;
    expect(own.map((row) => [row.reviewId, row.audience])).toEqual([[ids[2], "followers"], [ids[1], "members"], [ids[0], "everyone"]]);
  });

  it("closes both to each other after a block, takes a muted writer off the wine, and changes no number", async () => {
    const mine = await write(ana), theirs = await write(bo), third = await write(cy);
    options.blocked = (one, two) => [one, two].sort().join() === [ana, bo].sort().join();
    expect([await seen(ana), await seen(bo), await seen(cy)]).toEqual([[third, mine], [third, theirs], [third, theirs, mine]]);
    options.muted = (viewer, writer) => viewer === ana && writer === cy;
    expect(await seen(ana)).toEqual([mine]);
    expect(await seen(ana, { view: "person", member: member(cy) })).toEqual([third]);
    for (const reader of [ana, bo, cy, null]) expect((await read(reader, vintage)).totals).toEqual({ wine: { count: 3, averageTenths: null }, vintage: { count: 3, averageTenths: null } });
  });

  it("hides what a moderator hid from its writer too, who can only delete it", async () => {
    const reviewId = await write(ana);
    options.hidden = (hidden) => hidden === reviewId;
    expect([await seen(ana), await seen(bo), (await read(ana, vintage)).mine, (await read(bo, vintage)).totals.wine.count]).toEqual([[], [], { state: "hidden", reviewId }, 0]);
    expect(await send(ana, said({ base: { reviewId, version: 1 }, audience: "only_me" }))).toBe("REVIEW_HIDDEN");
    expect((await read(ana, { view: "mine" })).rows).toMatchObject([{ note: "Dark fruit.", hidden: true }]);
  });

  it("shows nothing of a writer who withdrew consent until they agree again", async () => {
    const reviewId = await write(ana, { audience: "everyone" });
    who(ana).consent = "withdrawn";
    expect([await seen(null), await seen(bo), await seen(ana), (await read(bo, vintage)).totals.wine.count]).toEqual([[], [], [reviewId], 0]);
    who(ana).consent = "given";
    expect(await seen(null)).toEqual([reviewId]);
  });

  it("keeps a suspended writer's reviews, and those of one who has not agreed to the newest rules yet", async () => {
    const reviewId = await write(ana, { audience: "everyone" });
    for (const change of [{ suspended: true }, { suspended: false, consent: "outdated" as const }]) {
      Object.assign(who(ana), change);
      expect([await seen(null), (await read(null, vintage)).totals.wine.count]).toEqual([[reviewId], 1]);
    }
  });

  it("shows no name that a moderator hid, and calls a writer whose account is off a former member", async () => {
    await write(ana, { audience: "everyone" });
    who(ana).nameHidden = true;
    expect((await read(null, vintage)).rows[0].writer).toEqual({ state: "hidden", memberId: member(ana) });
    who(ana).turnedOff = true;
    const { rows, totals } = await read(null, vintage);
    expect([rows[0].writer.state, rows[0].counted, totals.wine.count]).toEqual(["former", false, 0]);
  });

  it("names a former member as that, counts them no more, and lets the same person delete it after joining again", async () => {
    const reviewId = await write(ana, { audience: "everyone" });
    who(ana).closed = true;
    people.push({ accountId: ana, memberId: id(900), handle: "ana_again", displayName: "Ana" });
    const again = await write(ana, { audience: "everyone" });
    const { rows, totals } = await read(bo, vintage);
    expect(rows.map((row) => [row.reviewId, row.writer.state, row.counted])).toEqual([[again, "member", true], [reviewId, "former", false]]);
    expect([totals.wine.count, JSON.stringify(rows[1]).includes(member(ana))]).toEqual([1, false]);
    expect(await refusalOf(bo, { view: "person", member: member(ana) })).toBe("REVIEW_NOT_FOUND");
    expect(await send(ana, { kind: "delete", reviewId })).toMatchObject({ outcome: "done" });
    expect(await seen(bo)).toEqual([again]);
  });

  it("keeps shut after a closed profile what was shut before: consent taken back, a block, and what was for followers", async () => {
    await write(ana, { audience: "everyone" });
    options.blocked = (one, other) => [one, other].sort().join() === [ana, bo].sort().join();
    who(ana).closed = true;
    expect([(await seen(bo)).length, (await seen(cy)).length]).toEqual([0, 1]);
    options.blocked = undefined;
    options.follows = (viewer, writer) => viewer === bo && writer === cy;
    await write(cy, { audience: "followers" });
    expect(await seen(bo)).toHaveLength(2);
    who(cy).closed = true;
    people.push({ accountId: cy, memberId: id(900), handle: "cy_again", displayName: "Cy" });
    expect(await seen(bo)).toHaveLength(1);
    people[0].consent = "withdrawn";
    expect([await seen(null), await seen(bo)]).toEqual([[], []]);
  });

  it("leaves the review of an earlier profile alone when the one of the later profile is deleted", async () => {
    const reviewId = await write(ana, { audience: "everyone" });
    who(ana).closed = true;
    people.push({ accountId: ana, memberId: id(900), handle: "ana_again", displayName: "Ana" });
    await send(ana, { kind: "delete", reviewId: await write(ana, { audience: "everyone" }) });
    expect((await read(bo, vintage)).rows).toMatchObject([{ reviewId, note: "Dark fruit.", writer: { state: "former" } }]);
  });

  it("ties an earlier profile to a later one for nobody but the person", async () => {
    const hers = await write(ana, { audience: "only_me" }), open = await write(ana, { audience: "everyone", editionId: v2020 });
    who(ana).closed = true;
    expect(await send(ana, said({ editionId: null }))).toBe("PEOPLE_NOT_JOINED");
    expect(await seen(ana, { view: "mine" })).toEqual([open, hers]);
    people.push({ accountId: ana, memberId: id(900), handle: "ana_again", displayName: "Ana" });
    options.onWineTeam = (memberId) => memberId === id(900);
    expect(await seen(bo, { view: "person", member: id(900) })).toEqual([]);
    expect((await read(bo, wine)).rows).toMatchObject([{ reviewId: open, writer: { state: "former" }, byProducer: false }]);
    expect((await read(ana, { view: "mine" })).rows).toMatchObject([{ reviewId: open, former: true }, { reviewId: hers, former: true }]);
    expect(await read(ana, vintage)).toMatchObject({ mine: null, rows: [{ reviewId: hers, isMine: true, audience: "only_me" }] });
  });

  it("asks a member for the age answer, but not for their own list, and reads as a visitor for an account that is off", async () => {
    const reviewId = await write(ana);
    who(ana).ageMissing = true;
    for (const query of [vintage, { view: "statements", wine: page }, { view: "person", member: member(bo) }] as const) expect(await refusalOf(ana, query)).toBe("PEOPLE_AGE_NEEDED");
    expect([await seen(ana, { view: "person", member: member(ana) }), await seen(ana, { view: "mine" })]).toEqual([[reviewId], [reviewId]]);
    Object.assign(who(ana), { ageMissing: false, turnedOff: true });
    expect(await read(ana, vintage)).toMatchObject({ accountId: null, mine: null, rows: [] });
    expect([await refusalOf(ana, { view: "mine" }), await refusalOf(null, { view: "mine" })]).toEqual(["SETUP_ACTOR_DISABLED", "SETUP_AUTH_REQUIRED"]);
  });

  it("lists a person's reviews only for whoever may open that profile", async () => {
    const reviewId = await write(ana, { audience: "everyone" });
    options.opensProfile = (viewer) => viewer === bo;
    expect([await seen(bo, { view: "person", member: member(ana) }), await seen(ana, { view: "person", member: member(ana) })]).toEqual([[reviewId], [reviewId]]);
    for (const reader of [cy, null]) expect(await refusalOf(reader, { view: "person", member: member(ana) })).toBe("REVIEW_NOT_FOUND");
    for (const change of [{ nameHidden: true }, { consent: "withdrawn" as const }, { turnedOff: true }]) {
      Object.assign(who(ana), change);
      expect(await refusalOf(bo, { view: "person", member: member(ana) })).toBe("REVIEW_NOT_FOUND");
      if (!("turnedOff" in change)) expect(await seen(ana, { view: "person", member: member(ana) })).toEqual([reviewId]);
      Object.assign(who(ana), { nameHidden: false, consent: "given", turnedOff: false });
    }
    options.blocked = () => true;
    expect(await refusalOf(bo, { view: "person", member: member(ana) })).toBe("REVIEW_NOT_FOUND");
    options.blocked = undefined;
    options.hiddenPages.add(page);
    expect(await seen(bo, { view: "person", member: member(ana) })).toEqual([]);
    expect((await read(ana, { view: "mine" })).rows).toMatchObject([{ reviewId, wine: null }]);
  });
});

describe("totals", () => {
  it("match a hand calculation, for a vintage and for the wine", async () => {
    // 2019: 5, 4.5, 4 and 3 stars. 2020: 1 star. 17.5 stars from five people are 3.5.
    for (const [person, halfStars] of [[ana, 10], [bo, 9], [cy, 8], [dee, 6]] as const) await write(person, { halfStars });
    await write(eli, { halfStars: 2, editionId: v2020 });
    expect((await read(null, vintage)).totals).toEqual({ wine: { count: 5, averageTenths: 35 }, vintage: { count: 4, averageTenths: null } });
    // One of the five says something new without a vintage: 4 stars where the 5 stood. 16.5 from five people is 3.3.
    await write(ana, { halfStars: 8, editionId: null });
    expect((await read(null, wine)).totals).toEqual({ wine: { count: 5, averageTenths: 33 }, vintage: null });
    for (const audience of ["followers", "only_me"] as const) await write(audience === "followers" ? fay : mod, { audience, halfStars: 2 });
    expect((await read(null, vintage)).totals).toEqual({ wine: { count: 5, averageTenths: 33 }, vintage: { count: 4, averageTenths: null } });
  });

  it("take from a person what they said last among the reviews that count, and a new audience says nothing new", async () => {
    for (const person of [bo, cy, dee, eli]) await write(person, { halfStars: 10 });
    const base = { reviewId: await write(ana, { halfStars: 2 }), version: 1 };
    const later = await write(ana, { halfStars: 10, editionId: v2020 });
    const average = async () => (await read(null, wine)).totals.wine;
    expect(await average()).toEqual({ count: 5, averageTenths: 50 });
    await send(ana, said({ base, halfStars: 2, audience: "everyone" }));
    expect(await average()).toEqual({ count: 5, averageTenths: 50 });
    // What Ana said last no longer counts, so the 1 star before it does: 21 stars from five people.
    await send(ana, said({ base: { reviewId: later, version: 1 }, halfStars: 10, editionId: v2020, audience: "followers" }));
    expect(await average()).toEqual({ count: 5, averageTenths: 42 });
    await send(ana, said({ base: { reviewId: later, version: 2 }, halfStars: 10, editionId: v2020 }));
    expect(await average()).toEqual({ count: 5, averageTenths: 50 });
    // New stars for the older vintage are the last thing she said: 22 stars.
    await send(ana, said({ base: { ...base, version: 2 }, halfStars: 4 }));
    expect(await average()).toEqual({ count: 5, averageTenths: 44 });
  });

  it("are what a review says about itself, to its writer and in the list", async () => {
    const reviewId = await write(ana);
    const both = async () => { const { mine, rows } = await read(ana, vintage); return [mine, rows[0]]; };
    expect(await both()).toMatchObject([{ byProducer: false, counted: true }, { byProducer: false, counted: true }]);
    await send(ana, said({ base: { reviewId, version: 1 }, audience: "followers" }));
    expect(await both()).toMatchObject([{ byProducer: false, counted: false }, { byProducer: false, counted: false }]);
  });

  it("label a producer's review of their own wine and leave it out, for as long as those words stand", async () => {
    const reviewId = await write(ana);
    const joined = new Date(time + 1000).toISOString();
    let left = "9";
    options.onWineTeam = (memberId, wineId, since) => memberId === member(ana) && wineId === page && since < left && joined < "9";
    expect((await read(bo, vintage)).rows).toMatchObject([{ byProducer: true, counted: false }]);
    expect((await read(ana, vintage)).mine).toMatchObject({ byProducer: true, counted: false });
    expect((await read(bo, vintage)).totals.wine.count).toBe(0);
    left = new Date(time + 2000).toISOString();
    time += 60_000;
    // They left the team. Showing it to fewer people is not writing it again. New words are.
    await send(ana, said({ base: { reviewId, version: 1 }, audience: "followers" }));
    expect((await read(ana, vintage)).rows).toMatchObject([{ byProducer: true }]);
    await send(ana, said({ base: { reviewId, version: 2 }, note: "Tasted again." }));
    expect((await read(bo, vintage)).rows).toMatchObject([{ byProducer: false, counted: true }]);
  });
});

describe("after two pages became one", () => {
  it("keeps the review saved last, even a private one, and lets no older one show again", async () => {
    const older = await write(ana, { wineId: other, editionId: other2019, audience: "everyone", halfStars: 2 });
    const newer = await write(ana, { halfStars: 10 }), theirs = await write(bo, { wineId: other, editionId: other2019 });
    options.merged = true;
    for (const asked of [vintage, { view: "wine", wine: other, edition: other2019 } as const]) {
      const { wine: now, rows, totals } = await read(cy, asked);
      expect([now.wineId, now.editionId, rows.map((row) => row.reviewId), totals.wine.count]).toEqual([page, v2019, [theirs, newer], 2]);
    }
    expect([await seen(ana), await seen(ana, { view: "person", member: member(ana) })]).toEqual([[theirs, newer], [newer]]);
    expect((await read(ana, { view: "mine", review: newer })).rows.map((row) => [row.reviewId, row.state])).toEqual([[newer, "current"], [older, "earlier"]]);
    expect(await send(ana, said({ wineId: other, editionId: other2019, base: { reviewId: newer, version: 1 }, halfStars: 10, audience: "only_me" }))).toMatchObject({ outcome: "done" });
    expect([await seen(cy), await seen(null)]).toEqual([[theirs], []]);
    // Only Bo's: the older one for everyone is not counted in place of the private one.
    expect((await read(cy, vintage)).totals).toEqual({ wine: { count: 1, averageTenths: null }, vintage: { count: 1, averageTenths: null } });
    options.hidden = (reviewId) => reviewId === newer;
    expect(await seen(null)).toEqual([]);
    await send(ana, { kind: "delete", reviewId: newer });
    expect([await seen(null), await seen(ana, { view: "mine" })]).toEqual([[], []]);
  });

  it("goes by the last save and not by the first, and a delete of an older one spares the current one", async () => {
    const at = { wineId: other, editionId: other2019 };
    const first = await write(ana, { ...at, audience: "everyone" }), second = await write(ana, { audience: "everyone" });
    await send(ana, said({ ...at, base: { reviewId: first, version: 1 }, audience: "only_me" }));
    options.merged = true;
    expect([await seen(null), (await read(ana, vintage)).mine]).toMatchObject([[], { reviewId: first }]);
    expect(await send(ana, { kind: "delete", reviewId: second })).toMatchObject({ outcome: "done" });
    expect([await seen(ana), await seen(ana, { view: "mine" })]).toEqual([[first], [first, first]]);
  });

  it("brings nothing back that was deleted while the page was hidden", async () => {
    const older = await write(ana, { wineId: other, editionId: other2019, audience: "everyone" });
    const newer = await write(ana, { audience: "only_me" });
    options.merged = true;
    options.hiddenPages.add(page);
    const { rows } = await read(ana, { view: "mine", review: newer });
    expect(rows.map((row) => [row.reviewId, row.state, row.wine])).toEqual([[newer, "current", null], [older, "earlier", null]]);
    expect(await send(ana, { kind: "delete", reviewId: newer })).toMatchObject({ outcome: "done" });
    options.hiddenPages.clear();
    expect([await seen(null), (await read(null, vintage)).totals.wine.count, await seen(ana, { view: "mine" })]).toEqual([[], 0, []]);
  });

  it("leaves a review standing when the later one was deleted before the merge", async () => {
    const older = await write(ana, { wineId: other, editionId: other2019, audience: "everyone" });
    await send(ana, { kind: "delete", reviewId: await write(ana, { audience: "everyone" }) });
    options.merged = true;
    expect([await seen(null), (await read(null, vintage)).totals.wine.count]).toEqual([[older], 1]);
  });

  it("asks about the page that stands now for the vintage's total, the producer's team and the statements", async () => {
    const at = { wineId: other, editionId: other2019 };
    const statement = { kind: "add_statement", ...at, source: "invented", link: null, confidence: "low", rating: null, saidOn: null, words: "Closed at first." } as const;
    const theirs = await write(bo, at), own = await write(cy, at);
    const { statementId } = await send(mod, statement) as { statementId: string };
    options.merged = true;
    options.onWineTeam = (memberId, wineId) => [member(cy), member(mod)].includes(memberId) && wineId === page;
    const { rows, totals } = await read(dee, vintage);
    expect(rows.map((row) => [row.reviewId, row.byProducer, row.counted])).toEqual([[own, true, false], [theirs, false, true]]);
    expect([totals.wine.count, totals.vintage?.count]).toEqual([1, 1]);
    expect((await read(null, { view: "statements", wine: page, edition: v2019 })).rows).toMatchObject([{ words: "Closed at first.", wine: { wineId: page, editionId: v2019 } }]);
    expect(await send(mod, statement)).toBe("REVIEW_OWN_WINE");
    expect(await send(mod, { kind: "withdraw_statement", statementId })).toBe("REVIEW_OWN_WINE");
    options.hiddenPages.add(page);
    expect(await send(mod, { kind: "withdraw_statement", statementId })).toBe("REVIEW_OWN_WINE");
  });
});

describe("statements", () => {
  const statement = {
    kind: "add_statement", wineId: page, editionId: v2019, source: "invented", link: "https://example.com/said", confidence: "medium", rating: { value: "92", ratings: 12 }, saidOn: "2021-05", words: "Still young.",
  } as const;
  const list = { view: "statements", wine: page } as const;

  it("come from moderators alone, and not about a wine of their own", async () => {
    expect([await send(ana, statement), await send(id(99), statement)]).toEqual(["SAFETY_NOT_MODERATOR", "PEOPLE_NOT_JOINED"]);
    const made = await send(mod, statement) as { statementId: string };
    const withdraw = { kind: "withdraw_statement", statementId: made.statementId } as const;
    expect([await send(ana, withdraw), await send(id(99), withdraw), (await read(null, list)).rows.length]).toEqual(["SAFETY_NOT_MODERATOR", "PEOPLE_NOT_JOINED", 1]);
    options.onWineTeam = (memberId) => memberId === member(mod);
    for (const command of [statement, withdraw]) expect(await send(mod, command)).toBe("REVIEW_OWN_WINE");
    options.onWineTeam = undefined;
    expect(await send(mod, { ...statement, saidOn: "2027" })).toBe("REVIEW_REQUEST_INVALID");
    who(mod).suspended = true;
    expect(await send(mod, statement)).toBe("SAFETY_SUSPENDED");
  });

  it("come back as they were sent", async () => {
    await send(mod, statement);
    const { source, link, confidence, rating, saidOn, words } = statement;
    expect((await read(null, list)).rows).toMatchObject([{ source, link, confidence, rating, saidOn, words, wine: { wineId: page, editionId: v2019, vintage: 2019 } }]);
  });

  it("go on where the page ended, also among those without a date", async () => {
    const dates = Array.from({ length: REVIEW_PAGE - 5 }, (_, n) => String(2010 + n));
    for (const saidOn of [...dates, ...Array<null>(10).fill(null)]) await send(mod, { ...statement, saidOn });
    const first = await read(null, list), second = await read(null, { ...list, after: first.next! }), rows = [...first.rows, ...second.rows];
    expect([first.rows.length, second.next, new Set(rows.map((row) => row.statementId)).size]).toEqual([REVIEW_PAGE, null, REVIEW_PAGE + 5]);
    expect(rows.map((row) => row.saidOn)).toEqual([...dates.reverse(), ...Array(10).fill(null)]);
  });

  it("can be withdrawn while the page is hidden, so that a wrong one never shows again", async () => {
    const { statementId } = await send(mod, statement) as { statementId: string };
    options.hiddenPages.add(page);
    expect(await send(mod, statement)).toBe("WINES_NOT_FOUND");
    expect(await send(mod, { kind: "withdraw_statement", statementId })).toMatchObject({ outcome: "done" });
    options.hiddenPages.clear();
    expect((await read(null, list)).rows).toEqual([]);
  });

  it("are shown to everybody by the date they were made, unknown dates last, until one is withdrawn", async () => {
    for (const saidOn of [null, "1961", "2021-05", "2021-05-12"]) await send(mod, { ...statement, saidOn, editionId: saidOn === "1961" ? null : v2019 });
    const { rows } = await read(null, list);
    expect(rows.map((row) => row.saidOn)).toEqual(["2021-05-12", "2021-05", "1961", null]);
    expect((await read(null, { ...list, edition: v2019 })).rows.map((row) => row.saidOn)).toEqual(["2021-05-12", "2021-05", null]);
    expect(await send(mod, { kind: "withdraw_statement", statementId: rows[0].statementId })).toMatchObject({ outcome: "done" });
    expect(await send(mod, { kind: "withdraw_statement", statementId: rows[0].statementId })).toMatchObject({ outcome: "unchanged" });
    expect([(await read(null, list)).rows.length, await send(mod, { kind: "withdraw_statement", statementId: id(999) })]).toEqual([3, "REVIEW_NOT_FOUND"]);
    expect((await read(null, vintage)).totals.wine.count).toBe(0);
  });
});

it("pages without losing or repeating a review while others come and go", async () => {
  people.push(...Array.from({ length: REVIEW_PAGE + 5 }, (_, i) => ({ accountId: id(300 + i), memberId: id(400 + i), handle: `more_${i}`, displayName: `More ${i}` })));
  const ids: string[] = [];
  for (const { accountId } of people.slice(7)) ids.unshift(await write(accountId));
  const first = await read(ana, vintage);
  expect(first.rows).toHaveLength(REVIEW_PAGE);
  expect(first).toMatchObject({ mine: null, totals: { wine: { count: REVIEW_PAGE + 5 } } });
  const own = await write(ana);
  await write(bo);
  await send(id(300 + REVIEW_PAGE + 4), { kind: "delete", reviewId: ids[0] });
  const second = await read(ana, { ...vintage, after: first.next! });
  expect(second).toMatchObject({ mine: { reviewId: own }, totals: { wine: { count: REVIEW_PAGE + 6 } } });
  expect([...first.rows, ...second.rows].map((row) => row.reviewId)).toEqual(ids);
  expect(second.next).toBeNull();
});

it("pages through what one person wrote", async () => {
  const ids: string[] = [];
  options.wine = ({ wineId }) => ({ wineId, editionId: null, producer: "Clos Exemple", name: "Les Terrasses", vintage: null, style: "red" });
  for (let n = 0; n < REVIEW_PAGE + 5; n += 1) ids.unshift(await write(ana, { wineId: id(500 + n), editionId: null }));
  const query = { view: "person", member: member(ana) } as const, first = await read(bo, query), second = await read(bo, { ...query, after: first.next! });
  expect([first.rows.length, second.next, [...first.rows, ...second.rows].map((row) => row.reviewId)]).toEqual([REVIEW_PAGE, null, ids]);
});

it("puts the newest save first in one's own list, and shows nothing of a deleted review", async () => {
  const first = await write(ana), second = await write(ana, { editionId: v2020 });
  await send(ana, said({ base: { reviewId: first, version: 1 }, halfStars: 2 }));
  expect((await read(ana, { view: "mine" })).rows.map((row) => [row.reviewId, row.version])).toEqual([[first, 2], [second, 1], [first, 1]]);
  await send(ana, { kind: "delete", reviewId: first });
  expect(await seen(ana, { view: "mine", review: first })).toEqual([]);
});

it("pages through every version of one's own reviews", async () => {
  const all = Array.from({ length: REVIEW_PAGE + 5 }, (_, i) => i + 1);
  let reviewId = "";
  for (const version of all) reviewId = await write(ana, { base: version === 1 ? null : { reviewId, version: version - 1 }, halfStars: 2 + (version % 2) });
  const first = await read(ana, { view: "mine" }), second = await read(ana, { view: "mine", after: first.next! });
  expect([...first.rows, ...second.rows].map((row) => row.version)).toEqual([...all].reverse());
  expect(second.next).toBeNull();
});
