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
/** Two pages with a 2019 each. The tests about merges make them one. */
const [page, other, v2019, v2020, other2019] = [201, 202, 211, 212, 213].map(id);

/** More people than one page holds. */
const many: FakeMember[] = Array.from({ length: REVIEW_PAGE + 5 }, (_, i) => ({ accountId: id(300 + i), memberId: id(400 + i), handle: `more_${i}`, displayName: `More ${i}` }));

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
    expect((await read(ana, wine)).mine).toBeNull();
    const none = await write(ana, { editionId: null });
    expect((await read(ana, wine)).rows.map((row) => [row.reviewId, row.wine.editionId])).toEqual([[none, null], [first, v2019]]);
    expect(await seen(ana, vintage)).toEqual([first]);
    expect((await read(ana, wine)).mine).toMatchObject({ reviewId: none });
    expect((await read(ana, vintage)).mine).toMatchObject({ reviewId: first, version: 1, audience: "members" });
    expect((await read(ana, { ...wine, edition: v2020 })).mine).toBeNull();
  });

  it("changes and deletes the review without a vintage like any other, and touches no other review with it", async () => {
    const first = await write(ana), none = await write(ana, { editionId: null }), later = await write(ana, { editionId: v2020 });
    const elsewhere = await write(ana, { wineId: other, editionId: null }), his = await write(bo, { editionId: null, audience: "only_me" });
    expect(await read(ana, wine)).toMatchObject({ mine: { reviewId: none }, rows: [{ reviewId: later }, { reviewId: none }, { reviewId: first }] });
    expect(await seen(ana, { view: "mine", review: none })).toEqual([none]);
    expect(await send(ana, said({ editionId: null, base: { reviewId: none, version: 1 }, halfStars: 2 }))).toMatchObject({ outcome: "done", reviewVersion: 2 });
    expect((await read(ana, wine)).rows.map((row) => row.halfStars)).toEqual([8, 2, 8]);
    expect(await send(ana, { kind: "delete", reviewId: none })).toMatchObject({ outcome: "done" });
    expect([await seen(ana, wine), await seen(ana, { view: "wine", wine: other }), await seen(bo, wine)]).toEqual([[later, first], [elsewhere], [his, later, first]]);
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

  it("gives the time of every save, and says when the stars or the note last changed", async () => {
    const reviewId = await write(ana);
    await send(ana, said({ base: { reviewId, version: 1 }, note: null }));
    await send(ana, said({ base: { reviewId, version: 2 }, note: null, audience: "everyone" }));
    const { rows: [, noteTaken] } = await read(ana, { view: "mine" }), { rows: [{ writtenAt, editedAt }] } = await read(ana, vintage);
    expect(editedAt).toBe(noteTaken.savedAt);
    // To go back to the first note is a change too.
    await send(ana, said({ base: { reviewId, version: 3 }, audience: "everyone" }));
    await send(ana, said({ base: { reviewId, version: 4 }, audience: "only_me" }));
    const { mine, rows: [row] } = await read(ana, vintage), saves = (await read(ana, { view: "mine" })).rows.map((version) => version.savedAt);
    expect([new Set(saves).size, mine, row]).toMatchObject([5, { writtenAt, savedAt: saves[0] }, { writtenAt, editedAt: saves[1] }]);
  });

  it("adds no version when nothing changes, also to a review without a note", async () => {
    const reviewId = await write(ana, { note: null });
    expect(await send(ana, said({ base: { reviewId, version: 1 }, note: null }))).toMatchObject({ outcome: "unchanged", reviewVersion: 1 });
    expect(await seen(ana, { view: "mine" })).toEqual([reviewId]);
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
    for (const review of [first, id(999)]) expect(await refusalOf(bo, { view: "mine", review })).toBe("REVIEW_NOT_FOUND");
  });

  it("hands out the version that the form needs, and doesn't call a new audience a change of the review", async () => {
    const reviewId = await write(ana, { audience: "everyone" });
    await send(ana, said({ base: { reviewId, version: 1 }, audience: "members" }));
    expect((await read(bo, vintage)).rows).toMatchObject([{ editedAt: null, audience: null }]);
    const { mine, rows } = await read(ana, vintage);
    expect(rows).toMatchObject([{ audience: "members" }]);
    const base = mine?.state === "shown" ? { reviewId, version: mine.version } : null;
    expect(await send(ana, said({ base, halfStars: 4 }))).toMatchObject({ outcome: "done", reviewVersion: 3 });
  });

  it("refuses a form that was opened on something older, and one for another vintage's review", async () => {
    const reviewId = await write(ana);
    await send(ana, said({ base: { reviewId, version: 1 }, halfStars: 4 }));
    for (const change of [{ base: { reviewId, version: 1 } }, { base: { reviewId: id(999), version: 2 } }, { editionId: v2020, base: { reviewId, version: 2 } }]) {
      expect(await send(ana, said(change))).toBe("REVIEW_STALE");
    }
    // Also when only the audience differs from what stands now.
    for (const audience of ["everyone", "only_me"] as const) expect(await send(ana, said({ base: { reviewId, version: 1 }, halfStars: 4, audience }))).toBe("REVIEW_STALE");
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
    const changes = [{ halfStars: 2 }, { note: "New." }, { audience: "only_me" }, { wineId: other }, { editionId: v2020 }, { base: { reviewId: id(999), version: 1 } }] as const;
    for (const change of changes) expect(await send(ana, said(change), key)).toBe("REVIEW_KEY_CONFLICT");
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
    for (const command of [{ kind: "delete", reviewId }, unchecked] as const) expect(await send(ana, command, saved.key)).toBe("REVIEW_KEY_CONFLICT");
    expect((await twice(ana, { kind: "delete", reviewId })).first).toMatchObject({ outcome: "done" });
    const added = await twice(mod, unchecked);
    expect(await send(mod, { ...unchecked, words: "Other words." }, added.key)).toBe("REVIEW_KEY_CONFLICT");
    const { rows } = await read(null, { view: "statements", wine: page });
    expect(rows.map((row) => row.statementId)).toEqual([(added.first as { statementId: string }).statementId]);
    expect((await twice(mod, { kind: "withdraw_statement", statementId: rows[0].statementId })).first).toMatchObject({ outcome: "done" });
  });

  it("answers a request it knows before it asks anything about the person or the page", async () => {
    const saved = await send(ana, said(), id(1)) as ReviewResult, added = await send(mod, unchecked, id(2)) as ReviewResult;
    const withdraw = { kind: "withdraw_statement", statementId: (added as { statementId: string }).statementId } as const, gone = await send(mod, withdraw, id(3)) as ReviewResult;
    for (const account of [ana, mod]) who(account).suspended = true;
    options.hiddenPages.add(page);
    const again = [await send(ana, said(), id(1)), await send(mod, unchecked, id(2)), await send(mod, withdraw, id(3))];
    expect(again).toEqual([saved, added, gone].map((first) => ({ ...first, replayed: true })));
  });

  it("knows a request made after the profile was closed, also once the person joins again", async () => {
    const remove = { kind: "delete", reviewId: await write(ana) } as const;
    who(ana).closed = true; // the answers to earlier requests go with the profile
    const first = await send(ana, remove, id(1)) as ReviewResult;
    expect(await send(ana, remove, id(1))).toEqual({ ...first, replayed: true });
    people.push({ accountId: ana, memberId: id(900), handle: "ana_again", displayName: "Ana" });
    expect(await send(ana, remove, id(1))).toEqual({ ...first, replayed: true });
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
      for (const words of [{ halfStars: 2 }, { note: "Other words." }]) {
        expect(await send(ana, said({ base: { reviewId, version: 1 }, ...words, audience: "only_me" }))).toBe(refusal);
      }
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

  it("lets a person show less without an age answer or consent and while suspended, also when there is no note", async () => {
    for (const change of [{ ageMissing: true }, { consent: "outdated" }, { consent: "withdrawn" }, { suspended: true }] as const) {
      const reviewId = await write(ana, { note: null });
      Object.assign(who(ana), change);
      expect(await send(ana, said({ base: { reviewId, version: 1 }, note: null, audience: "followers" }))).toMatchObject({ outcome: "done", reviewVersion: 2 });
      await send(ana, { kind: "delete", reviewId });
      Object.assign(who(ana), { ageMissing: false, consent: "given", suspended: false });
    }
  });

  it("stops at the hourly allowance, except for what shows less, changes nothing or deletes, and starts again an hour later", async () => {
    const open = { editionId: v2020, base: { reviewId: await write(ana, { editionId: v2020 }), version: 1 } };
    time += 3_600_000; // so that one is not among the thirty
    let reviewId = "";
    for (let version = 0; version < REVIEW_HOURLY_ALLOWANCE.review; version += 1) {
      reviewId = await write(ana, { base: version === 0 ? null : { reviewId, version }, halfStars: 2 + (version % 2) });
    }
    const next = said({ base: { reviewId, version: REVIEW_HOURLY_ALLOWANCE.review }, halfStars: 9 });
    expect(await send(ana, next)).toBe("SAFETY_SLOW_DOWN");
    expect(await send(bo, said())).toMatchObject({ outcome: "done" });
    expect(await send(ana, said(open))).toMatchObject({ outcome: "unchanged" });
    expect(await send(ana, said({ ...open, audience: "only_me" }))).toMatchObject({ outcome: "done" });
    expect(await send(ana, { kind: "delete", reviewId: open.base.reviewId })).toMatchObject({ outcome: "done" });
    time += 3_600_000;
    expect(await send(ana, next)).toMatchObject({ outcome: "done" });
  });

  it("refuses a visitor, another account's page, an account that is off or hasn't joined, and a wine that isn't there", async () => {
    expect(await send(null, said())).toBe("SETUP_AUTH_REQUIRED");
    expect(await fake.as(bo).run({ version: 1, accountId: ana, operationKey: id(1), command: said() })).toEqual({ ok: false, refusal: "ACCOUNT_CHANGED" });
    expect(await send(id(99), said())).toBe("PEOPLE_NOT_JOINED");
    who(ana).turnedOff = true;
    const withdraw = { kind: "withdraw_statement", statementId: id(999) } as const;
    for (const command of [said(), { kind: "delete", reviewId: id(999) }, unchecked, withdraw] as const) expect(await send(ana, command)).toBe("SETUP_ACTOR_DISABLED");
    for (const change of [{ wineId: id(999) }, { editionId: other2019 }]) {
      for (const command of [said(change), { ...unchecked, ...change }]) expect(await send(mod, command)).toBe("WINES_NOT_FOUND");
    }
    options.hiddenPages.add(page);
    expect(await send(bo, said())).toBe("WINES_NOT_FOUND");
  });

  it("refuses stars off the scale and a control character in the note, and saves nothing", async () => {
    for (const change of [{ halfStars: 11 }, { note: "\u0007" }]) expect(await send(ana, said(change))).toBe("REVIEW_REQUEST_INVALID");
    expect(await seen(ana, { view: "mine" })).toEqual([]);
  });

  it("gives the first of several reasons: not joined, the wine, the base, hidden, and only then the rest about the person", async () => {
    const base = { reviewId: await write(ana), version: 1 };
    options.hidden = () => true;
    who(ana).suspended = true;
    expect([await send(ana, said()), await send(ana, said({ base })), await send(ana, said({ base, halfStars: 2 }))]).toEqual(["REVIEW_STALE", "REVIEW_HIDDEN", "REVIEW_HIDDEN"]);
    options.hiddenPages.add(page);
    for (const change of [{}, { base, audience: "only_me" }] as const) expect(await send(ana, said(change))).toBe("WINES_NOT_FOUND");
    expect(await send(id(99), said())).toBe("PEOPLE_NOT_JOINED");
  });
});

it("gives no reviews and no statements of a page that a moderator hid, that isn't there, or of a vintage of another wine", async () => {
  await write(ana, { audience: "everyone" });
  await send(mod, unchecked);
  const refusals = async (at: { wine: string; edition?: string }) => {
    const answers: (string | null)[] = [];
    for (const reader of [null, ana, mod]) for (const view of ["wine", "statements"] as const) answers.push(await refusalOf(reader, { view, ...at }));
    return answers;
  };
  const notFound = Array(6).fill("WINES_NOT_FOUND"), there = { wine: page, edition: v2019 };
  for (const at of [{ wine: id(999) }, { wine: page, edition: id(999) }, { wine: page, edition: other2019 }]) expect(await refusals(at)).toEqual(notFound);
  expect(await refusals(there)).toEqual(Array(6).fill(null));
  options.hiddenPages.add(page);
  for (const at of [{ wine: page }, there]) expect(await refusals(at)).toEqual(notFound);
  // Nor among what its writer wrote, for the writer too.
  for (const reader of [null, ana]) expect(await seen(reader, { view: "person", member: member(ana) })).toEqual([]);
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
    // Nobody else learns that it was ever there.
    for (const gone of [reviewId, id(999)]) expect(await send(bo, { kind: "delete", reviewId: gone })).toBe("REVIEW_NOT_FOUND");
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
  it("goes by its audience, on the wine's page and on the writer's", async () => {
    options.follows = (viewer, writer) => viewer === bo && writer === ana;
    const ids: string[] = [];
    for (const [audience, slot] of [["everyone", { editionId: v2019 }], ["members", { editionId: v2020 }], ["followers", { editionId: null }], ["only_me", { wineId: other, editionId: null }]] as const) {
      ids.push(await write(ana, { audience, ...slot }));
    }
    const all = async (reader: string | null) => [...await seen(reader, wine), ...await seen(reader, { view: "wine", wine: other })].sort();
    expect(await all(null)).toEqual([ids[0]]);
    expect(await all(id(99))).toEqual([ids[0]]); // signed in, not joined
    for (const reader of [cy, mod]) expect(await all(reader)).toEqual([ids[0], ids[1]].sort());
    expect(await all(bo)).toEqual([ids[0], ids[1], ids[2]].sort());
    expect(await all(ana)).toEqual([...ids].sort());
    for (const reader of [null, id(99), cy, mod, bo, ana]) expect((await seen(reader, { view: "person", member: member(ana) })).sort()).toEqual(await all(reader));
    const own = (await read(ana, wine)).rows;
    expect(own.map((row) => [row.reviewId, row.audience])).toEqual([[ids[2], "followers"], [ids[1], "members"], [ids[0], "everyone"]]);
    await write(bo, { audience: "followers" }); // Bo follows Ana, and she doesn't follow him
    expect(await seen(ana, vintage)).toEqual([ids[0]]);
  });

  it("opens one for followers until the writer closes the profile, and counts it for nobody", async () => {
    const reviewId = await write(cy, { audience: "followers" });
    options.follows = (viewer, writer) => viewer === bo && writer === cy;
    for (const reader of [bo, cy]) {
      const { rows, totals } = await read(reader, vintage);
      expect([rows.map((row) => [row.reviewId, row.counted]), totals.wine.count, totals.vintage?.count]).toEqual([[[reviewId, false]], 0, 0]);
    }
    who(cy).turnedOff = true;
    expect(await seen(bo)).toEqual([reviewId]);
    Object.assign(who(cy), { turnedOff: false, closed: true });
    people.push({ accountId: cy, memberId: id(900), handle: "cy_again", displayName: "Cy" });
    expect(await seen(bo)).toEqual([]);
  });

  it("gives the same rows on the writer's page as on the wine's", async () => {
    options.onWineTeam = (memberId) => memberId === member(ana);
    const reviewId = await write(ana, { note: null });
    await send(ana, said({ base: { reviewId, version: 1 }, audience: "members" }));
    await send(ana, said({ base: { reviewId, version: 2 }, audience: "everyone" }));
    for (const reader of [null, bo, ana]) {
      const { rows } = await read(reader, vintage);
      expect(rows.map((row) => [row.reviewId, row.isMine, row.editedAt === null, row.byProducer])).toEqual([[reviewId, reader === ana, false, true]]);
      expect((await read(reader, { view: "person", member: member(ana) })).rows).toEqual(rows);
    }
  });

  it("closes both to each other after a block, takes a muted writer off the wine, and changes no number", async () => {
    const mine = await write(ana), theirs = await write(bo), third = await write(cy);
    options.blocked = (one, two) => [one, two].sort().join() === [ana, bo].sort().join();
    who(bo).moderator = true; // a block holds for a moderator too
    expect([await seen(ana), await seen(bo), await seen(cy)]).toEqual([[third, mine], [third, theirs], [third, theirs, mine]]);
    options.muted = (viewer, writer) => viewer === ana && writer === cy;
    expect([await seen(ana), await seen(ana, wine), await seen(cy)]).toEqual([[mine], [mine], [third, theirs, mine]]);
    expect(await seen(ana, { view: "person", member: member(cy) })).toEqual([third]);
    for (const reader of [ana, bo, cy, null]) expect((await read(reader, vintage)).totals).toEqual({ wine: { count: 3, averageTenths: null }, vintage: { count: 3, averageTenths: null } });
  });

  it("keeps a block and a mute, whatever becomes of the profile that wrote", async () => {
    const hers = await write(ana, { audience: "everyone" }), theirs = await write(bo);
    options.blocked = (one, other) => [one, other].sort().join() === [ana, bo].sort().join();
    options.muted = (viewer, writer) => viewer === cy && writer === ana;
    const her = who(ana);
    for (const change of [{ turnedOff: true }, { turnedOff: false, closed: true }]) {
      Object.assign(her, change);
      expect([await seen(bo), await seen(cy), await seen(dee)]).toEqual([[theirs], [theirs], [theirs, hers]]);
    }
    people.push({ accountId: ana, memberId: id(900), handle: "ana_again", displayName: "Ana" });
    const again = await write(ana);
    expect([await seen(bo), await seen(cy), await seen(dee), await seen(ana)]).toEqual([[theirs], [theirs], [again, theirs, hers], [again, hers]]);
  });

  it("hides what a moderator hid from everybody, its writer and moderators too, except in the writer's own list", async () => {
    const reviewId = await write(ana, { audience: "everyone" });
    await send(ana, said({ base: { reviewId, version: 1 }, halfStars: 4, audience: "everyone" }));
    options.hidden = (hidden) => hidden === reviewId;
    for (const reader of [null, bo, mod, ana]) for (const query of [vintage, { view: "person", member: member(ana) }] as const) expect(await seen(reader, query)).toEqual([]);
    expect(await read(ana, vintage)).toMatchObject({ mine: { state: "hidden", reviewId }, totals: { wine: { count: 0 }, vintage: { count: 0 } } });
    expect((await read(ana, { view: "mine" })).rows).toMatchObject([
      { halfStars: 4, note: "Dark fruit.", state: "current", hidden: true, former: false }, { halfStars: 8, note: "Dark fruit.", state: "earlier", hidden: true, former: false },
    ]);
  });

  it("lets the writer only delete one that a moderator hid, and then write another", async () => {
    const reviewId = await write(ana);
    options.hidden = (hidden) => hidden === reviewId;
    expect([await seen(ana), await seen(bo), (await read(bo, vintage)).totals.wine.count]).toEqual([[], [], 0]);
    expect([(await read(ana, vintage)).mine, (await read(ana, { view: "mine" })).rows]).toMatchObject([{ state: "hidden", reviewId }, [{ hidden: true }]]);
    expect(await send(ana, said({ base: { reviewId, version: 1 }, audience: "only_me" }))).toBe("REVIEW_HIDDEN");
    expect(await send(ana, { kind: "delete", reviewId })).toMatchObject({ outcome: "done" });
    const next = await write(ana);
    expect(await seen(bo)).toEqual([next]);
  });

  it("shows nothing of a writer who withdrew consent until they agree again", async () => {
    const reviewId = await write(ana, { audience: "everyone" });
    who(ana).consent = "withdrawn";
    expect([await seen(null), await seen(bo), await seen(mod), await seen(ana), (await read(bo, vintage)).totals.wine.count]).toEqual([[], [], [], [reviewId], 0]);
    expect(await read(ana, vintage)).toMatchObject({ mine: { counted: false }, rows: [{ counted: false }] });
    who(ana).consent = "given";
    expect(await seen(null)).toEqual([reviewId]);
  });

  it("keeps the reviews of a writer who is suspended, hasn't agreed to the newest rules yet or has no age answer now", async () => {
    const reviewId = await write(ana, { audience: "everyone" });
    for (const change of [{ suspended: true }, { suspended: false, consent: "outdated" as const }, { consent: "given" as const, ageMissing: true }]) {
      Object.assign(who(ana), change);
      expect([await seen(null), (await read(null, vintage)).totals.wine.count]).toEqual([[reviewId], 1]);
      expect((await read(bo, { view: "person", member: member(ana) })).rows).toMatchObject([{ reviewId, writer: { state: "member" } }]);
    }
  });

  it("reads as any member for one who is suspended, hasn't agreed to the rules or has a hidden name", async () => {
    const theirs = await write(bo), reviewId = await write(ana);
    for (const consent of ["outdated", "withdrawn"] as const) {
      Object.assign(who(ana), { suspended: true, nameHidden: true, consent });
      expect(await read(ana, vintage)).toMatchObject({ mine: { reviewId }, rows: [{ reviewId }, { reviewId: theirs }] });
    }
  });

  it("shows no name that a moderator hid, but counts the review", async () => {
    await write(ana, { audience: "everyone" });
    who(ana).nameHidden = true;
    for (const reader of [null, bo, mod]) {
      const { rows, totals } = await read(reader, vintage);
      expect([rows[0].writer, rows[0].counted, totals.wine.count]).toEqual([{ state: "hidden", memberId: member(ana) }, true, 1]);
    }
  });

  it("calls a writer a former member once the account is off or the profile closed, also one whose name was hidden", async () => {
    await write(ana, { audience: "everyone" });
    const her = who(ana);
    for (const change of [{ nameHidden: true, turnedOff: true }, { turnedOff: false, closed: true }]) {
      Object.assign(her, change);
      for (const reader of [null, bo]) {
        const { rows, totals } = await read(reader, vintage);
        expect([rows[0].writer, rows[0].counted, totals.wine.count, totals.vintage?.count]).toEqual([{ state: "former" }, false, 0, 0]);
      }
    }
  });

  it("names a former member as that, counts them no more, and lets the same person delete it after joining again", async () => {
    const reviewId = await write(ana, { audience: "members" });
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

  it("goes by the consent of the profile that wrote it, also after that one was closed", async () => {
    await write(ana, { audience: "everyone" });
    const his = await write(bo, { audience: "everyone" });
    Object.assign(who(ana), { consent: "withdrawn", closed: true });
    who(bo).closed = true;
    expect([await seen(null), await seen(cy)]).toEqual([[his], [his]]);
    people.push({ accountId: ana, memberId: id(900), handle: "ana_again", displayName: "Ana" });
    people.push({ accountId: bo, memberId: id(901), handle: "bo_again", displayName: "Bo", consent: "withdrawn" });
    expect([await seen(null), await seen(cy)]).toEqual([[his], [his]]);
  });

  it("changes nothing in the review of an earlier profile when the later one writes, changes or deletes its own", async () => {
    const reviewId = await write(ana, { audience: "everyone" });
    who(ana).closed = true;
    people.push({ accountId: ana, memberId: id(900), handle: "ana_again", displayName: "Ana" });
    expect(await send(ana, said({ base: { reviewId, version: 1 }, note: "Changed my mind." }))).toBe("REVIEW_STALE");
    const later = await write(ana, { halfStars: 2, note: "Later.", audience: "everyone" });
    await send(ana, said({ base: { reviewId: later, version: 1 }, halfStars: 4, note: "Later still.", audience: "everyone" }));
    await send(ana, { kind: "delete", reviewId: later });
    expect((await read(bo, vintage)).rows).toMatchObject([{ reviewId, halfStars: 8, note: "Dark fruit.", editedAt: null, writer: { state: "former" } }]);
  });

  it("ties an earlier profile to a later one for nobody but the person", async () => {
    const hers = await write(ana, { audience: "only_me" }), open = await write(ana, { audience: "everyone", editionId: v2020 });
    who(ana).closed = true;
    expect(await send(ana, said({ editionId: null }))).toBe("PEOPLE_NOT_JOINED");
    expect((await read(ana, { view: "mine" })).rows).toMatchObject([{ reviewId: open, state: "current", former: true }, { reviewId: hers, state: "current", former: true }]);
    people.push({ accountId: ana, memberId: id(900), handle: "ana_again", displayName: "Ana" });
    for (const reader of [bo, ana]) expect(await seen(reader, { view: "person", member: id(900) })).toEqual([]);
    expect((await read(bo, wine)).rows).toMatchObject([{ reviewId: open, writer: { state: "former" } }]);
    expect((await read(ana, { view: "mine" })).rows).toMatchObject([{ reviewId: open, former: true }, { reviewId: hers, former: true }]);
    expect(await seen(ana, { view: "mine", review: hers })).toEqual([hers]);
    expect(await read(ana, vintage)).toMatchObject({ mine: null, rows: [{ reviewId: hers, writer: { state: "former" }, isMine: true, audience: "only_me" }] });
  });

  it("asks a member for the age answer before anything else, but not for their own reviews", async () => {
    const reviewId = await write(ana), missing = { view: "wine", wine: id(999) } as const, nobody = { view: "person", member: id(999) } as const;
    who(ana).ageMissing = true;
    for (const query of [vintage, missing, { view: "statements", wine: page }, { view: "person", member: member(bo) }, nobody] as const) {
      expect(await refusalOf(ana, query)).toBe("PEOPLE_AGE_NEEDED");
    }
    expect([await seen(ana, { view: "person", member: member(ana) }), await seen(ana, { view: "mine" })]).toEqual([[reviewId], [reviewId]]);
  });

  it("says which account it was read as, and reads as a visitor for one that never joined, is off or closed its profile", async () => {
    const reviewId = await write(bo, { audience: "everyone" }), his = { view: "person", member: member(bo) } as const, her = who(ana);
    for (const query of [vintage, { view: "mine" }] as const) expect((await read(cy, query)).accountId).toBe(cy);
    expect(await read(cy, his)).toMatchObject({ accountId: cy, memberId: member(bo) });
    await write(ana); // for members, so not for a visitor
    for (const [reader, change] of [[null, {}], [id(99), {}], [ana, { turnedOff: true }], [ana, { turnedOff: false, closed: true }]] as const) {
      Object.assign(her, change);
      expect(await read(reader, vintage)).toMatchObject({ accountId: null, mine: null, rows: [{ reviewId }] });
      expect(await read(reader, his)).toMatchObject({ accountId: null, memberId: member(bo), rows: [{ reviewId }] });
      expect(await refusalOf(reader, { view: "statements", wine: page })).toBeNull();
    }
  });

  it("gives one's own list to no visitor and to no account that is off", async () => {
    who(ana).turnedOff = true;
    expect([await refusalOf(ana, { view: "mine" }), await refusalOf(null, { view: "mine" })]).toEqual(["SETUP_ACTOR_DISABLED", "SETUP_AUTH_REQUIRED"]);
  });

  it("lists a person's reviews only for whoever may open that profile", async () => {
    const reviewId = await write(ana, { audience: "everyone" });
    options.opensProfile = (viewer) => viewer === bo;
    expect([await seen(bo, { view: "person", member: member(ana) }), await seen(ana, { view: "person", member: member(ana) })]).toEqual([[reviewId], [reviewId]]);
    for (const reader of [cy, null]) expect(await refusalOf(reader, { view: "person", member: member(ana) })).toBe("REVIEW_NOT_FOUND");
    expect(await refusalOf(bo, { view: "person", member: id(999) })).toBe("REVIEW_NOT_FOUND");
    options.opensProfile = undefined; // from here on it opens to everybody
    for (const change of [{ nameHidden: true }, { consent: "withdrawn" as const }, { turnedOff: true }]) {
      Object.assign(who(ana), change);
      for (const reader of [bo, mod, null]) expect(await refusalOf(reader, { view: "person", member: member(ana) })).toBe("REVIEW_NOT_FOUND");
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

  it("round a half up, and keep the average of the vintage apart from the wine's", async () => {
    for (const [person, halfStars] of [[ana, 10], [bo, 9], [cy, 8], [dee, 6], [eli, 4]] as const) await write(person, { halfStars });
    await write(ana, { halfStars: 8, editionId: null });
    await write(fay, { halfStars: 4, editionId: v2020 });
    // The wine: 4, 4.5, 4, 3, 2 and 2 stars, 19.5 from six people, are 3.25. The 2019: 18.5 stars from five people are 3.7.
    expect((await read(null, vintage)).totals).toEqual({ wine: { count: 6, averageTenths: 33 }, vintage: { count: 5, averageTenths: 37 } });
    // Ana's last word is 1.5 stars for the 2020 now: 17 stars from six people are 2.83.
    await write(ana, { halfStars: 3, editionId: v2020 });
    expect((await read(null, wine)).totals).toEqual({ wine: { count: 6, averageTenths: 28 }, vintage: null });
  });

  it("take from a person what they said last among the reviews that count, and a new audience says nothing new", async () => {
    for (const person of [bo, cy, dee, eli]) await write(person, { halfStars: 10 });
    const base = { reviewId: await write(ana, { halfStars: 2 }), version: 1 };
    const later = await write(ana, { halfStars: 10, editionId: v2020 });
    const average = async () => (await read(null, wine)).totals.wine;
    expect(await average()).toEqual({ count: 5, averageTenths: 50 });
    // Both say that they count, though only the last one speaks for her.
    expect((await read(ana, wine)).rows.filter((row) => row.isMine).map((row) => row.counted)).toEqual([true, true]);
    await send(ana, said({ base, halfStars: 2, audience: "everyone" }));
    expect(await average()).toEqual({ count: 5, averageTenths: 50 });
    // What Ana said last no longer counts, so the 1 star before it does: 21 stars from five people.
    await send(ana, said({ base: { reviewId: later, version: 1 }, halfStars: 10, editionId: v2020, audience: "followers" }));
    expect(await average()).toEqual({ count: 5, averageTenths: 42 });
    await send(ana, said({ base: { reviewId: later, version: 2 }, halfStars: 10, editionId: v2020 }));
    expect(await average()).toEqual({ count: 5, averageTenths: 50 });
    // The same while a moderator hides it.
    options.hidden = (reviewId) => reviewId === later;
    expect(await average()).toEqual({ count: 5, averageTenths: 42 });
    options.hidden = undefined;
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
    time += 60_000;
    // They join the team a minute after they wrote, which is soon enough: the label is about any moment since then.
    const now = () => new Date(time).toISOString(), joined = now();
    let left = "9";
    options.onWineTeam = (memberId, wineId, since) => memberId === member(ana) && wineId === page && since < left && joined <= now();
    expect((await read(bo, vintage)).rows).toMatchObject([{ byProducer: true, counted: false }]);
    expect((await read(ana, vintage)).mine).toMatchObject({ byProducer: true, counted: false });
    expect((await read(bo, vintage)).totals.wine.count).toBe(0);
    await write(ana, { editionId: v2020 }); // it is labelled, and never refused
    time += 60_000;
    left = now();
    time += 60_000;
    // They left the team. Showing it to fewer people is not writing it again. New words are.
    await send(ana, said({ base: { reviewId, version: 1 }, audience: "followers" }));
    expect((await read(ana, vintage)).rows).toMatchObject([{ byProducer: true }]);
    await send(ana, said({ base: { reviewId, version: 2 }, note: "Tasted again." }));
    expect((await read(bo, vintage)).rows).toMatchObject([{ byProducer: false, counted: true }]);
  });

  it("keep the producer's label after the profile was closed, and give none for a team that only the later profile is on", async () => {
    await write(ana, { audience: "everyone" });
    who(ana).closed = true;
    people.push({ accountId: ana, memberId: id(900), handle: "ana_again", displayName: "Ana" });
    for (const [onTeam, byProducer] of [[member(ana), true], [id(900), false]] as const) {
      options.onWineTeam = (memberId) => memberId === onTeam;
      expect((await read(bo, vintage)).rows).toMatchObject([{ writer: { state: "former" }, byProducer }]);
    }
  });
});

describe("after two pages became one", () => {
  /** The vintage of the page that goes away. */
  const at = { wineId: other, editionId: other2019 } as const;

  it("keeps the review saved last, and names the page and the vintage that stand now", async () => {
    await write(ana, { ...at, audience: "everyone", halfStars: 2 });
    const newer = await write(ana, { halfStars: 10 }), theirs = await write(bo, at);
    options.merged = true;
    const now = { wineId: page, editionId: v2019, vintage: 2019 };
    for (const asked of [vintage, { view: "wine", wine: other, edition: other2019 } as const]) {
      const { wine: named, rows, totals } = await read(cy, asked);
      expect([named, totals.wine.count]).toMatchObject([now, 2]);
      expect(rows).toMatchObject([{ reviewId: theirs, wine: now, editedAt: null }, { reviewId: newer, wine: now, editedAt: null }]);
    }
    expect([await seen(ana), await seen(ana, { view: "person", member: member(ana) })]).toEqual([[theirs, newer], [newer]]);
  });

  it("keeps the older ones in the writer's own list, set aside behind the current one", async () => {
    const older = await write(ana, at), newer = await write(ana);
    options.merged = true;
    const now = { wineId: page, editionId: v2019, vintage: 2019 };
    for (const query of [{ view: "mine" }, { view: "mine", review: newer }] as const) {
      expect((await read(ana, query)).rows).toMatchObject([{ reviewId: newer, state: "current", wine: now }, { reviewId: older, state: "earlier", wine: now }]);
    }
    expect(await seen(ana, { view: "mine", review: older })).toEqual([older]);
  });

  it("lets no older one show or count again when the current one is private or hidden", async () => {
    const older = await write(ana, { ...at, audience: "everyone", halfStars: 2 });
    const newer = await write(ana, { halfStars: 10 }), theirs = await write(bo, at);
    options.merged = true;
    expect(await send(ana, said({ ...at, base: { reviewId: newer, version: 1 }, halfStars: 10, audience: "only_me" }))).toMatchObject({ outcome: "done" });
    const onlyTheirs = { wine: { count: 1, averageTenths: null }, vintage: { count: 1, averageTenths: null } };
    for (const hidden of [undefined, (reviewId: string) => reviewId === newer]) {
      options.hidden = hidden;
      expect([await seen(cy), await seen(null), (await read(cy, vintage)).totals]).toEqual([[theirs], [], onlyTheirs]);
      for (const reader of [cy, null]) expect(await seen(reader, { view: "person", member: member(ana) })).toEqual([]);
    }
    expect((await read(ana, vintage)).mine).toEqual({ state: "hidden", reviewId: newer });
    expect(await send(ana, said({ ...at, base: { reviewId: older, version: 1 }, audience: "everyone" }))).toBe("REVIEW_STALE");
  });

  it("counts no older one in place of the current one that has the producer's label", async () => {
    const first = await write(ana, at), second = await write(ana);
    const { rows: [{ savedAt }] } = await read(ana, { view: "mine", review: second });
    await send(ana, said({ ...at, base: { reviewId: first, version: 1 }, audience: "everyone" }));
    options.merged = true;
    // They left the team before they wrote the second one. The first is current, because it was saved last.
    options.onWineTeam = (_memberId, _wineId, since) => since < savedAt;
    const { rows, totals } = await read(bo, vintage);
    expect(rows).toMatchObject([{ reviewId: first, byProducer: true, counted: false }]);
    expect(totals).toMatchObject({ wine: { count: 0 }, vintage: { count: 0 } });
  });

  it("goes by the last save, and not by the time of writing, the page or the number of versions", async () => {
    const first = await write(ana, { ...at, audience: "everyone" }), second = await write(ana, { audience: "everyone" });
    for (const version of [1, 2]) await send(ana, said({ base: { reviewId: second, version }, halfStars: 2 * version, audience: "everyone" }));
    await send(ana, said({ ...at, base: { reviewId: first, version: 1 }, audience: "only_me" }));
    options.merged = true;
    expect([await seen(null), (await read(ana, vintage)).mine]).toMatchObject([[], { reviewId: first }]);
    expect(await send(ana, said({ base: { reviewId: second, version: 3 }, halfStars: 6 }))).toBe("REVIEW_STALE");
    expect(await send(ana, said({ base: { reviewId: first, version: 2 }, halfStars: 6 }))).toMatchObject({ outcome: "done", reviewId: first, reviewVersion: 3 });
  });

  it("sets one without a vintage aside behind a later one without a vintage, and behind no other", async () => {
    const dated = await write(ana, { audience: "everyone" }), none = await write(ana, { wineId: other, editionId: null, audience: "everyone" });
    const newer = await write(ana, { editionId: null, audience: "only_me" }), later = await write(ana, { editionId: v2020 });
    options.merged = true;
    expect([await seen(null, wine), await seen(ana, wine)]).toEqual([[dated], [later, newer, dated]]);
    expect(await seen(ana, { view: "mine", review: newer })).toEqual([newer, none]);
  });

  it("deletes the older ones with the current one, also when they are hidden or the profile is closed", async () => {
    await write(ana, { ...at, audience: "everyone" });
    await write(ana, { wineId: other, editionId: null, audience: "everyone" });
    const newer = await write(ana), none = await write(ana, { editionId: null });
    await send(ana, said({ base: { reviewId: newer, version: 1 }, halfStars: 4 }));
    options.merged = true;
    options.hidden = () => true;
    who(ana).closed = true;
    for (const reviewId of [newer, none]) expect(await send(ana, { kind: "delete", reviewId })).toMatchObject({ outcome: "done" });
    options.hidden = undefined;
    expect([await seen(null, wine), await seen(ana, { view: "mine" })]).toEqual([[], []]);
  });

  it("spares the current one when an older one is deleted", async () => {
    const current = await write(ana, at), older = await write(ana, { audience: "everyone" });
    await send(ana, said({ ...at, base: { reviewId: current, version: 1 }, halfStars: 4 })); // written first and saved last
    options.merged = true;
    expect(await seen(ana, { view: "mine", review: older })).toEqual([older]);
    expect(await send(ana, { kind: "delete", reviewId: older })).toMatchObject({ outcome: "done" });
    expect([await seen(ana), await seen(ana, { view: "mine" })]).toEqual([[current], [current, current]]);
  });

  it("brings nothing back that was deleted while the page was hidden", async () => {
    const older = await write(ana, { ...at, audience: "everyone" }), newer = await write(ana, { audience: "only_me" });
    options.merged = true;
    options.hiddenPages.add(page);
    const { rows } = await read(ana, { view: "mine", review: newer });
    // The page is hidden, not the reviews.
    expect(rows.map((row) => [row.reviewId, row.state, row.wine, row.hidden])).toEqual([[newer, "current", null, false], [older, "earlier", null, false]]);
    expect(await send(ana, { kind: "delete", reviewId: newer })).toMatchObject({ outcome: "done" });
    options.hiddenPages.clear();
    expect([await seen(null), (await read(null, vintage)).totals.wine.count, await seen(ana, { view: "mine" })]).toEqual([[], 0, []]);
  });

  it("leaves a review standing when the later one was deleted before the merge", async () => {
    const older = await write(ana, { ...at, audience: "everyone" });
    await send(ana, { kind: "delete", reviewId: await write(ana, { audience: "everyone" }) });
    options.merged = true;
    expect([await seen(null), (await read(null, vintage)).totals.wine.count]).toEqual([[older], 1]);
  });

  it("asks about the page that stands now for one's own review, the vintage's total, the producer's team and the statements", async () => {
    const statement = { ...unchecked, ...at }, now = { wineId: page, editionId: v2019, vintage: 2019 };
    const theirs = await write(bo, at), own = await write(cy, at);
    const { statementId } = await send(mod, statement) as { statementId: string };
    options.merged = true;
    options.onWineTeam = (memberId, wineId) => [member(cy), member(mod)].includes(memberId) && wineId === page;
    const { rows, totals } = await read(dee, vintage);
    expect(rows.map((row) => [row.reviewId, row.byProducer, row.counted])).toEqual([[own, true, false], [theirs, false, true]]);
    expect([totals.wine.count, totals.vintage?.count]).toEqual([1, 1]);
    for (const asked of [{ wine: page, edition: v2019 }, { wine: other, edition: other2019 }]) {
      expect((await read(cy, { view: "wine", ...asked })).mine).toMatchObject({ reviewId: own });
      expect(await read(null, { view: "statements", ...asked })).toMatchObject({ wine: now, rows: [{ words: "Closed at first.", wine: now }] });
    }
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

  it("need a moderator with an age answer who isn't suspended, and nothing else", async () => {
    // The switch and consent are for reviews.
    fake.switchedOn = false;
    who(mod).consent = "withdrawn";
    const made = await send(mod, statement) as { statementId: string };
    const both = [statement, { kind: "withdraw_statement", statementId: made.statementId }] as const;
    for (const command of both) expect([await send(ana, command), await send(id(99), command)]).toEqual(["SAFETY_NOT_MODERATOR", "PEOPLE_NOT_JOINED"]);
    for (const [change, refusal] of [[{ suspended: true }, "SAFETY_SUSPENDED"], [{ ageMissing: true }, "PEOPLE_AGE_NEEDED"]] as const) {
      Object.assign(who(mod), change); // the second time they are still suspended, and the age answer comes first
      for (const command of both) expect(await send(mod, command)).toBe(refusal);
    }
    expect((await read(null, list)).rows).toHaveLength(1);
    Object.assign(who(mod), { suspended: false, ageMissing: false });
    expect(await send(mod, both[1])).toMatchObject({ outcome: "done" });
  });

  it("are under no hourly allowance", async () => {
    for (let n = 0; n <= REVIEW_HOURLY_ALLOWANCE.review; n += 1) expect(await send(mod, statement)).toMatchObject({ kind: "add_statement" });
  });

  it("leave a wine of one's own to another moderator", async () => {
    const made = await send(mod, statement) as { statementId: string };
    const withdraw = { kind: "withdraw_statement", statementId: made.statementId } as const;
    options.onWineTeam = (memberId) => memberId === member(mod);
    for (const command of [statement, withdraw]) expect(await send(mod, command)).toBe("REVIEW_OWN_WINE");
    who(bo).moderator = true;
    expect(await send(bo, withdraw)).toMatchObject({ outcome: "done" });
  });

  it("are open to a moderator who left the producer's team, or was on it only under an earlier profile", async () => {
    const made = await send(mod, statement) as { statementId: string }, left = new Date(time + 1000).toISOString();
    time += 60_000;
    people.push({ ...who(mod), memberId: id(900), handle: "mod_before", closed: true });
    options.onWineTeam = (memberId, _wineId, since) => memberId === id(900) || since < left;
    for (const command of [statement, { kind: "withdraw_statement", statementId: made.statementId }] as const) {
      expect(await send(mod, command)).toMatchObject({ kind: command.kind });
    }
  });

  it("take no date that has not come yet, but do take today, this month and this year", async () => {
    const today = new Date(time).toISOString().slice(0, 10), tomorrow = new Date(time + 24 * 3_600_000).toISOString().slice(0, 10), nextYear = String(Number(today.slice(0, 4)) + 1);
    for (const saidOn of [tomorrow, `${nextYear}-01`, nextYear]) expect(await send(mod, { ...statement, saidOn })).toBe("REVIEW_REQUEST_INVALID");
    for (const saidOn of [today, today.slice(0, 7), today.slice(0, 4)]) expect(await send(mod, { ...statement, saidOn })).toMatchObject({ kind: "add_statement" });
  });

  it("come back as they were sent", async () => {
    await send(mod, statement);
    const { source, link, confidence, rating, saidOn, words } = statement;
    expect((await read(null, list)).rows).toMatchObject([{ source, link, confidence, rating, saidOn, words, wine: { wineId: page, editionId: v2019, vintage: 2019 } }]);
  });

  it("go on where the page ended, also among those without a date, and leave out one that was withdrawn since", async () => {
    const dates = Array.from({ length: REVIEW_PAGE - 5 }, (_, n) => String(2010 + n));
    for (const saidOn of [...dates, ...Array<null>(10).fill(null)]) await send(mod, { ...statement, saidOn });
    const first = await read(null, list);
    await send(mod, { ...statement, saidOn: "2025" }); // on top of the first page, so it moves nothing on the second
    const second = await read(null, { ...list, after: first.next! }), rows = [...first.rows, ...second.rows];
    expect([first.rows.length, second.next, new Set(rows.map((row) => row.statementId)).size]).toEqual([REVIEW_PAGE, null, REVIEW_PAGE + 5]);
    expect(rows.map((row) => row.saidOn)).toEqual([...dates.reverse(), ...Array(10).fill(null)]);
    await send(mod, { kind: "withdraw_statement", statementId: second.rows[0].statementId });
    expect((await read(null, { ...list, after: first.next! })).rows).toEqual(second.rows.slice(1));
  });

  it("go on among those of one date and of one vintage", async () => {
    await send(mod, { ...statement, saidOn: null }); // of the 2019, and it would come last
    const ids: string[] = [];
    for (let n = 0; n <= REVIEW_PAGE; n += 1) {
      const made = await send(mod, { ...statement, editionId: v2020 }) as { statementId: string };
      ids.push(made.statementId);
    }
    const asked = { ...list, edition: v2020 }, first = await read(null, asked), second = await read(null, { ...asked, after: first.next! });
    expect([...first.rows, ...second.rows].map((row) => row.statementId).sort()).toEqual(ids.sort());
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
  people.push(...many);
  const ids: string[] = [];
  for (const { accountId } of many) ids.unshift(await write(accountId));
  const first = await read(ana, vintage);
  expect(first.rows).toHaveLength(REVIEW_PAGE);
  expect(first).toMatchObject({ mine: null, totals: { wine: { count: REVIEW_PAGE + 5 } } });
  const own = await write(ana);
  // The first and the last one of the page that was read go away.
  for (const n of [0, REVIEW_PAGE - 1]) await send(many[many.length - 1 - n].accountId, { kind: "delete", reviewId: ids[n] });
  const second = await read(ana, { ...vintage, after: first.next! });
  expect(second).toMatchObject({ mine: { reviewId: own }, totals: { wine: { count: REVIEW_PAGE + 4 } } });
  expect([...first.rows, ...second.rows].map((row) => row.reviewId)).toEqual(ids);
  expect(second.next).toBeNull();
});

it("leaves the same reviews out of every page, and fills each page all the same", async () => {
  people.push(...many);
  options.muted = (viewer, writer) => viewer === ana && [eli, fay].includes(writer);
  // Below the others: another vintage, a private one, the older one of two after a merge, and one of a muted writer, for members alone.
  await write(ana, { editionId: v2020, audience: "everyone" });
  await write(bo, { audience: "only_me" });
  await write(dee, { wineId: other, editionId: other2019, audience: "everyone" });
  await write(dee, { audience: "only_me" });
  await write(eli);
  options.merged = true;
  const ids: string[] = [];
  for (const { accountId } of many) ids.unshift(await write(accountId, { audience: "everyone" }));
  // Above them: a private one and one of a muted writer.
  await write(cy, { audience: "only_me" });
  await write(fay);
  for (const reader of [ana, null]) {
    const first = await read(reader, vintage), second = await read(reader, { ...vintage, after: first.next! });
    expect([first.rows.length, second.next, [...first.rows, ...second.rows].map((row) => row.reviewId)]).toEqual([REVIEW_PAGE, null, ids]);
  }
});

it("pages through what one person wrote while they write and change more", async () => {
  const ids: string[] = [];
  options.wine = ({ wineId }) => ({ wineId, editionId: null, producer: "Clos Exemple", name: "Les Terrasses", vintage: null, style: "red" });
  await write(bo, { editionId: null, audience: "everyone" });
  await write(ana, { wineId: id(602), editionId: null, audience: "only_me" });
  for (let n = 0; n < REVIEW_PAGE + 5; n += 1) ids.unshift(await write(ana, { wineId: id(500 + n), editionId: null, audience: "everyone" }));
  await write(ana, { wineId: id(600), editionId: null });
  options.hiddenPages.add(id(600)); // the first page is full without it
  await write(ana, { wineId: id(603), editionId: null, audience: "only_me" }); // and without this one
  const query = { view: "person", member: member(ana) } as const, first = await read(bo, query);
  await write(ana, { wineId: id(601), editionId: null });
  await send(ana, said({ wineId: id(500), editionId: null, base: { reviewId: ids[REVIEW_PAGE + 4], version: 1 }, halfStars: 2, audience: "everyone" }));
  const second = await read(bo, { ...query, after: first.next! });
  expect([first.rows.length, second.next, [...first.rows, ...second.rows].map((row) => row.reviewId)]).toEqual([REVIEW_PAGE, null, ids]);
  const visitor = await read(null, query);
  expect([...visitor.rows, ...(await read(null, { ...query, after: visitor.next! })).rows].map((row) => row.reviewId)).toEqual(ids);
});

it("puts the newest save first in one's own list, and shows nothing of a deleted review", async () => {
  const first = await write(ana), second = await write(ana, { editionId: v2020 });
  await send(ana, said({ base: { reviewId: first, version: 1 }, halfStars: 2 }));
  expect((await read(ana, { view: "mine" })).rows.map((row) => [row.reviewId, row.version])).toEqual([[first, 2], [second, 1], [first, 1]]);
  await send(ana, { kind: "delete", reviewId: first });
  expect(await seen(ana, { view: "mine", review: first })).toEqual([]);
});

it("pages through every version of one's own reviews, and of one of them", async () => {
  const all = Array.from({ length: REVIEW_PAGE + 5 }, (_, i) => i + 1);
  let reviewId = "";
  await write(bo);
  await write(ana, { editionId: v2020 });
  for (const version of all) reviewId = await write(ana, { base: version === 1 ? null : { reviewId, version: version - 1 }, halfStars: 2 + (version % 2) });
  const first = await read(ana, { view: "mine" });
  await write(ana, { editionId: null }); // it moves nothing on the second page
  const second = await read(ana, { view: "mine", after: first.next! });
  expect([...first.rows, ...second.rows].map((row) => row.version)).toEqual([...all.toReversed(), 1]);
  expect(second.next).toBeNull();
  const one = { view: "mine", review: reviewId } as const, { next } = await read(ana, one);
  expect((await read(ana, { ...one, after: next! })).rows.map((row) => row.version)).toEqual([5, 4, 3, 2, 1]);
});
