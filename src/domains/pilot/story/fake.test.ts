import { beforeEach, describe, expect, it } from "vitest";

import { FakeStory, type FakeItem } from "./fake";
import {
  matchesStoryResult, NEW_COUNT_MAX, STORY_PAGE, STORY_TEXT_MAX, STORY_VIEWS, storyResultSchema, WATCHES_MAX,
  type StoryCommand, type StoryEntry, type StoryQuery, type StoryRead, type StoryRequest,
} from "./port";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// Accounts 1 to 4, and the public member id of each.
const [ana, bo, cy, dee] = [1, 2, 3, 4].map(uuid);
const member = (accountId: string) => uuid(100 + Number(accountId.slice(-3)));
const [barolo, old, gavi] = [900, 901, 902].map(uuid);
// The ids go the other way from the years, so that sorting by id shows.
const [y2015, y2016, nonVintage] = [912, 911, 910].map(uuid);
const producer = { state: "page", pageId: uuid(60), name: "Invented Estate" } as const;
const club = { state: "club", clubId: uuid(61), name: "Invented Club" } as const;

let story: FakeStory, time: number, ids: number;

beforeEach(() => {
  time = Date.parse("2026-12-26T12:00:00Z");
  ids = 10_000;
  story = new FakeStory(() => time);
  [ana, bo, cy, dee].forEach((accountId, i) => story.join({ accountId, memberId: member(accountId), handle: `person_${i}`, displayName: `Person ${i}` }));
  story.addWine(barolo, "Invented Estate", "Barolo", { [y2015]: 2015, [y2016]: 2016 });
  story.addWine(old, "Invented Estate", "Barolo again", { [nonVintage]: "non_vintage" });
  story.addWine(gavi, "Invented Estate", "Gavi");
});

const names = (wineId = barolo, editionId: string | null = null, at: string | null = story.stamp()) => ({ wineId, editionId, at });
const post = (writer: string, more: Partial<FakeItem> = {}): FakeItem => {
  const now = story.stamp();
  return story.put({ id: uuid(++ids), date: now, wines: [names(barolo, null, now)], writer: member(writer), shows: { kind: "post", text: "Opened it tonight.", photo: null }, ...more });
};
const statement = (date: string | null, more: Partial<FakeItem> = {}) => story.put({
  id: uuid(++ids), date, wines: [names()], shows: { kind: "wine_statement", text: "Closed and firm.", rating: null },
  source: { state: "outside", source: "invented_journal", link: null, confidence: "medium" }, ...more,
});
const tasting = (more: Partial<FakeItem> = {}) => story.put({
  id: uuid(++ids), date: "2027-01-10T18:00:00.000000Z", wines: [names()], source: club,
  shows: {
    kind: "club_event", title: "Blind six",
    time: { startsAt: "2027-01-10T18:00:00.000000Z", startsLocal: "2027-01-10T19:00", timeZone: "Europe/Rome", endsAt: "2027-01-10T20:00:00.000000Z", endsLocal: "2027-01-10T21:00" },
  }, ...more,
});

/** Reads a view and checks that the answer fits the port. */
async function read<Q extends StoryQuery>(accountId: string | null, query: Q): Promise<StoryRead<Q["view"]>> {
  const answer = await story.as(accountId).read(query);
  if (!answer.ok) throw new Error(answer.refusal);
  expect(STORY_VIEWS[query.view].parse(answer.value)).toEqual(answer.value);
  return answer.value;
}
const open = (accountId: string | null, more: Partial<Extract<StoryQuery, { view: "story" }>> = {}) => read(accountId, { view: "story", wineId: barolo, ...more });
const idsOf = async (...args: Parameters<typeof open>) => (await open(...args)).rows.map((row) => row.id);
const person = (accountId: string) => story.people.find((one) => one.accountId === accountId)!;
const refusal = async (accountId: string | null, query: StoryQuery) => {
  const answer = await story.as(accountId).read(query);
  return answer.ok ? null : answer.refusal;
};
/** Sends a command and checks that the answer fits the port and proves the request. */
async function send(accountId: string, command: StoryCommand, operationKey = uuid(++ids)) {
  const request: StoryRequest = { version: 1, accountId, operationKey, command };
  const answer = await story.as(accountId).run(request);
  if (!answer.ok) return answer.refusal;
  expect(matchesStoryResult(request, storyResultSchema.parse(answer.value))).toBe(true);
  return answer.value.replayed ? `${answer.value.outcome} before` : answer.value.outcome;
}
const watch = (accountId: string, wineId = barolo) => send(accountId, { kind: "watch", wineId });
const unwatch = (accountId: string, wineId = barolo) => send(accountId, { kind: "unwatch", wineId });
const markRead = (accountId: string, readTo: string, wineId = barolo) => send(accountId, { kind: "mark_read", wineId, readTo });
const watched = async (accountId: string) => (await read(accountId, { view: "watched" })).rows;
const fresh = async (accountId: string) => (await open(accountId)).rows.filter((row) => row.isNew).map((row) => row.id);

describe("who sees what", () => {
  it("keeps the audience of each item, for a visitor, a stranger, a follower and its author", async () => {
    story.follows.add(`${member(cy)} ${member(ana)}`);
    const shared = (["everyone", "members", "followers", "only_me"] as const).map((audience) => post(ana, { audience }).id);
    const seen = async (reader: string | null) => { const rows = await idsOf(reader); return shared.map((one) => rows.includes(one)); };
    expect(await seen(null)).toEqual([true, false, false, false]);
    expect(await seen(bo)).toEqual([true, true, false, false]);
    expect(await seen(cy)).toEqual([true, true, true, false]);
    expect(await seen(ana)).toEqual([true, true, true, true]);
    expect((await open(ana)).rows.map((row) => row.own)).toEqual(["only_me", "followers", "members", "everyone"]);
    expect((await open(cy)).rows.every((row) => row.own === null)).toBe(true);
  });

  it("leaves out what was hidden, deleted, muted, blocked either way or withdrawn, and no count or mark tells", async () => {
    await watch(ana);
    const before = await open(ana);
    post(bo, { hidden: true });
    post(bo, { deleted: true });
    post(cy);
    post(dee);
    story.blocks.add(`${cy} ${ana}`);
    story.mutes.add(`${ana} ${dee}`);
    expect(await open(ana)).toEqual(before);
    expect((await watched(ana))[0].watch).toEqual(before.watch);
    story.blocks.clear();
    story.mutes.clear();
    story.blocks.add(`${ana} ${cy}`);
    person(dee).withdrawn = true;
    expect(await open(ana)).toEqual(before);
  });

  it("asks nothing about the writer of a page's post, and never names them", async () => {
    const photo = { mediaId: uuid(70), description: "Full crates", width: 800, height: 600 };
    const { id } = post(bo, { source: producer, shows: { kind: "post", text: "Harvest began.", photo } });
    expect((await open(ana)).rows).toMatchObject([{ id, photo }]);
    story.blocks.add(`${bo} ${ana}`);
    story.mutes.add(`${ana} ${bo}`);
    // A photo is its owner's own, so without their consent it goes and the post stays.
    person(bo).withdrawn = true;
    const { rows } = await open(ana);
    expect(rows).toMatchObject([{ id, source: producer, photo: null }]);
    expect(JSON.stringify(rows)).not.toContain(member(bo));
  });

  it("goes by whom a page or a club lets in, before the audience, and no count or mark tells", async () => {
    for (const reader of [ana, bo, cy]) await watch(reader);
    const before = await open(ana);
    const [hidden, lost] = [post(bo, { source: producer, letsIn: [member(bo), member(cy)] }), post(bo, { source: producer, letsIn: [] })];
    const inClub = tasting({ letsIn: [member(cy)] });
    expect(await open(ana)).toEqual(before);
    expect((await watched(ana))[0].watch).toEqual(before.watch);
    expect(await idsOf(null)).toEqual([]);
    // The team still reads what it wrote while the page is hidden. After a false claim nobody does, the writer neither.
    expect([await idsOf(bo), await idsOf(cy)]).toEqual([[hidden.id], [inClub.id, hidden.id]]);
    [hidden, lost, inClub].forEach((item) => { item.letsIn = null; });
    expect(await idsOf(ana)).toEqual([inClub.id, lost.id, hidden.id]);
    hidden.audience = "members";
    hidden.letsIn = [member(cy)];
    expect([await idsOf(null), await idsOf(cy)]).toEqual([[inClub.id, lost.id], [inClub.id, lost.id, hidden.id]]);
  });

  it("goes by the reader's own mutes and follows, not by those of the writer", async () => {
    const { id } = post(bo);
    post(bo, { audience: "followers" });
    story.mutes.add(`${bo} ${ana}`);
    story.follows.add(`${member(bo)} ${member(ana)}`);
    expect(await idsOf(ana)).toEqual([id]);
  });

  it("shows one's own without consent, with its photo", async () => {
    const photo = { mediaId: uuid(70), description: null, width: 800, height: 600 };
    post(bo, { shows: { kind: "post", text: null, photo } });
    post(bo, { audience: "only_me", shows: { kind: "post", text: "a".repeat(STORY_TEXT_MAX + 1), photo: null } });
    person(bo).withdrawn = true;
    expect((await open(bo)).rows).toMatchObject([{ own: "only_me", cut: true }, { own: "everyone", text: null, cut: false, photo }]);
  });

  it("calls a page's post one's own only while one is on its team, and never from a later profile", async () => {
    await watch(bo);
    const photo = { mediaId: uuid(70), description: null, width: 800, height: 600 };
    const item = post(bo, { source: producer, audience: "members", shows: { kind: "post", text: null, photo } });
    person(bo).withdrawn = true;
    expect((await open(bo)).rows).toMatchObject([{ own: "members", isNew: false, source: producer, photo }]);
    item.onTeam = false;
    // The photo stays theirs.
    expect((await open(bo)).rows).toMatchObject([{ own: null, isNew: true, source: producer, photo }]);
    item.onTeam = true;
    story.close(bo);
    expect((await open(ana)).rows).toMatchObject([{ id: item.id, photo: null }]);
    // Joining again is a new yes, so others see the photo until the next no.
    const again = story.join({ accountId: bo, memberId: uuid(190), handle: "bo_again", displayName: "Bo" });
    expect((await open(ana)).rows).toMatchObject([{ id: item.id, photo }]);
    again.withdrawn = true;
    expect((await open(ana)).rows).toMatchObject([{ id: item.id, photo: null }]);
    expect((await open(bo)).rows).toMatchObject([{ id: item.id, own: null, source: producer, photo }]);
  });

  it("takes out what a person wrote when they leave or their account is turned off, and keeps what stands under a page's name", async () => {
    await watch(ana);
    const before = await open(ana);
    const [, back] = [post(bo), post(cy)];
    const kept = [post(bo, { source: producer }), post(cy, { source: producer })].map(({ id }) => id).reverse();
    story.close(bo);
    person(cy).disabled = true;
    const { rows, watch: marks } = await open(ana);
    expect([rows.map(({ id }) => id), marks!.newCount]).toEqual([kept, 2]);
    expect(rows.every(({ source }) => source.state === "page")).toBe(true);
    person(cy).disabled = false;
    expect(await idsOf(ana)).toEqual([...kept, back.id, ...before.rows.map(({ id }) => id)]);
  });

  it("keeps a blind tasting out until its wine is revealed, for everyone, and shows only the vintages that are", async () => {
    await watch(ana);
    const event = tasting({ wines: [names(barolo, y2016, null), names(barolo, y2015, null)] });
    for (const reader of [null, ana]) expect(await idsOf(reader)).toEqual([]);
    expect((await open(ana)).watch!.newCount).toBe(0);
    event.wines[1].at = story.stamp();
    const [row] = (await open(ana)).rows;
    expect([row.id, row.isNew, row.vintages]).toEqual([event.id, true, [{ editionId: y2015, vintage: 2015 }]]);
    expect(await idsOf(ana, { editionId: y2016 })).toEqual([]);
    // The second reveal names one more vintage. The entry arrived with the first.
    await markRead(ana, row.arrivedAt);
    event.wines[0].at = story.stamp();
    expect((await open(ana)).rows).toMatchObject([{ arrivedAt: row.arrivedAt, isNew: false, vintages: [{ vintage: 2015 }, { vintage: 2016 }] }]);
  });

  it("answers the same for a missing and a hidden page, and refuses a vintage of another wine", async () => {
    story.addWine(uuid(950), "Invented Estate", "Hidden").hidden = true;
    for (const wineId of [uuid(950), uuid(999)]) expect(await refusal(bo, { view: "story", wineId })).toBe("STORY_NOT_FOUND");
    expect(await refusal(bo, { view: "story", wineId: gavi, editionId: y2015 })).toBe("STORY_NOT_FOUND");
    expect(await refusal(bo, { view: "story", wineId: barolo, editionId: uuid(999) })).toBe("STORY_NOT_FOUND");
  });

  it("needs a member with a current age answer, except for a visitor's story", async () => {
    expect(await refusal(null, { view: "watched" })).toBe("SETUP_AUTH_REQUIRED");
    expect(await refusal(uuid(77), { view: "story", wineId: barolo })).toBe("PEOPLE_NOT_JOINED");
    await watch(bo);
    person(bo).ageConfirmed = false;
    // Before anything about the wine: also for one that isn't there.
    for (const wineId of [barolo, uuid(999)]) expect(await refusal(bo, { view: "story", wineId })).toBe("PEOPLE_AGE_NEEDED");
    expect(await refusal(bo, { view: "watched" })).toBe("PEOPLE_AGE_NEEDED");
    expect(await watch(bo, gavi)).toBe("PEOPLE_AGE_NEEDED");
    // These two go by the row alone.
    expect([await markRead(bo, story.stamp()), await unwatch(bo)]).toEqual(["done", "done"]);
    person(cy).disabled = true;
    expect(await watch(cy)).toBe("SETUP_ACTOR_DISABLED");
  });
});

describe("order and pages", () => {
  it("shows one entry for a post that names two vintages, in the story of each", async () => {
    const both = post(bo, { wines: [names(barolo, y2016), names(barolo, y2015), names(gavi)] });
    const whole = post(cy);
    expect((await open(ana)).rows.map((row) => [row.id, row.vintages.map((one) => one.vintage)])).toEqual([[whole.id, []], [both.id, [2015, 2016]]]);
    for (const editionId of [y2015, y2016]) expect(await idsOf(ana, { editionId })).toEqual([both.id]);
    expect(await idsOf(ana, { wineId: gavi })).toEqual([both.id]);
  });

  it("takes the arrival and the vintages from this wine alone", async () => {
    story.addWine(gavi, "Invented Estate", "Gavi", { [uuid(913)]: 2019 });
    await watch(ana);
    const item = post(bo, { wines: [names(gavi, uuid(913))] });
    await markRead(ana, story.stamp());
    item.wines = [...item.wines, names(barolo, y2016)];
    expect((await open(ana)).rows).toMatchObject([{ arrivedAt: item.wines[1].at, isNew: true, vintages: [{ vintage: 2016 }] }]);
  });

  it("fills a page after the filters, not before", async () => {
    const wanted = Array.from({ length: STORY_PAGE }, () => post(bo, { wines: [names(barolo, y2016)] }).id).reverse();
    await watch(ana);
    for (let n = 0; n < STORY_PAGE; n += 1) post(ana, { wines: [names(barolo, y2015)] });
    const { rows, next } = await open(ana, { editionId: y2016 });
    expect([rows.map((row) => row.id), next]).toEqual([wanted, null]);
    const { id } = statement("1955");
    expect([await idsOf(ana, { only: "new" }), await idsOf(bo, { only: "new" })]).toEqual([[id], []]);
  });

  it("answers a vintage without entries with an empty story", async () => {
    post(bo, { wines: [names(barolo, y2015)] });
    expect(await open(ana, { editionId: y2016 })).toMatchObject({ editionId: y2016, rows: [], next: null });
  });

  it("loses and repeats nothing over many pages, with equal times, unknown dates, and entries that come and go", async () => {
    const [same, day] = [story.stamp(), "2001-05-06"];
    const all = Array.from({ length: 5 * STORY_PAGE + 1 }, (_, n) =>
      statement([null, day, "2001", "2001-05"][n % 4], { wines: [names(barolo, null, same)] }).id);
    const got: StoryEntry[] = [];
    let after: string | undefined;
    for (let page = 0; ; page += 1) {
      const { rows, next } = await open(ana, { after });
      got.push(...rows);
      if (next === null) break;
      after = next;
      // The very entry that `next` stands on goes, and a newer one comes before the place that was reached.
      if (page === 1) { story.items.find((item) => item.id === rows.at(-1)!.id)!.hidden = true; post(bo); }
    }
    expect(got.map((row) => row.id).sort()).toEqual([...all].sort());
    expect(got.slice(-Math.ceil(all.length / 4)).every((row) => row.date === null)).toBe(true);
  });

  it("goes on by arrival where the dates are equal, whatever the ids are", async () => {
    const all = Array.from({ length: 2 * STORY_PAGE + 1 }, (_, n) => statement("1998", { id: uuid(40_000 - n) }).id).reverse();
    const first = await open(ana);
    const second = await open(ana, { after: first.next! });
    const third = await open(ana, { after: second.next! });
    expect([first, second, third].flatMap(({ rows }) => rows.map((row) => row.id))).toEqual(all);
  });

  it("gives a last page of exactly the full size no next, and refuses a damaged cursor", async () => {
    for (let n = 0; n < STORY_PAGE; n += 1) statement("1998");
    expect(await open(ana)).toMatchObject({ next: null });
    for (const after of ["x", "1998", `1998 ${story.stamp()} post`]) expect(await refusal(ana, { view: "story", wineId: barolo, after })).toBe("STORY_REQUEST_INVALID");
  });
});

describe("watching", () => {
  it("starts read, marks what arrives later whatever its date, and clears once read", async () => {
    post(bo);
    expect((await open(ana)).watch).toBeNull();
    expect([await watch(ana), await watch(ana)]).toEqual(["done", "unchanged"]);
    expect((await open(ana)).watch).toMatchObject({ newCount: 0 });
    const [recent, ancient] = [post(cy).id, statement("1955").id];
    const { rows, watch: marks } = await open(ana);
    expect(rows.filter((row) => row.isNew).map((row) => row.id)).toEqual([recent, ancient]);
    expect(marks!.newCount).toBe(2);
    expect(await idsOf(ana, { only: "new" })).toEqual([recent, ancient]);
    // Arrives after the page was read, so it must not be cleared with it.
    const unseen = post(dee).id;
    expect([await markRead(ana, marks!.readTo), await markRead(ana, marks!.readTo)]).toEqual(["done", "unchanged"]);
    expect(await fresh(ana)).toEqual([unseen]);
    await markRead(ana, (await open(ana)).watch!.readTo);
    expect([await fresh(ana), (await watched(ana))[0].watch.newCount, await idsOf(ana, { only: "new" })]).toEqual([[], 0, []]);
    expect((await open(ana)).rows).toHaveLength(4);
  });

  it("counts the whole wine, and reads to its end, whichever vintage or page is shown", async () => {
    await watch(ana);
    for (let n = 0; n < STORY_PAGE; n += 1) post(bo, { wines: [names(barolo, y2016)] });
    // Arrives last and stands on the second page.
    const arrivedAt = story.stamp();
    statement("1955", { wines: [names(barolo, y2015, arrivedAt)] });
    const first = await open(ana);
    expect(first.watch).toMatchObject({ newCount: STORY_PAGE + 1, readTo: arrivedAt });
    for (const more of [{ editionId: y2016 }, { only: "new" }, { after: first.next! }] as const) expect((await open(ana, more)).watch).toEqual(first.watch);
    expect((await watched(ana))[0].watch).toEqual(first.watch);
  });

  it("never marks one's own entries, or anything for a reader who doesn't watch", async () => {
    await watch(ana);
    post(ana);
    expect((await open(ana)).watch!.newCount).toBe(0);
    post(cy);
    expect([(await fresh(ana)).length, (await fresh(bo)).length]).toEqual([1, 0]);
  });

  it("brings back what a block, a follow or a moderator kept away with its old arrival, new only if that is after the mark", async () => {
    await watch(ana);
    const [blocked, close, hidden] = [post(bo), post(cy, { audience: "followers" }), post(dee, { hidden: true })];
    story.blocks.add(`${bo} ${ana}`);
    const last = post(dee);
    await markRead(ana, (await open(ana)).watch!.readTo);
    story.blocks.clear();
    story.follows.add(`${member(ana)} ${member(cy)}`);
    hidden.hidden = false;
    expect(await idsOf(ana)).toEqual([last, hidden, close, blocked].map((item) => item.id));
    expect(await fresh(ana)).toEqual([]);
    // Nothing visible came after this one, so nothing that was read covers it.
    const late = post(bo, { hidden: true });
    expect(await markRead(ana, (await open(ana)).watch!.readTo)).toBe("unchanged");
    late.hidden = false;
    expect(await fresh(ana)).toEqual([late.id]);
  });

  it("moves the mark forward only, never past now, and changes nothing without a watch", async () => {
    expect(await markRead(ana, story.stamp())).toBe("unchanged");
    await watch(ana);
    const { since } = (await open(ana)).watch!;
    expect(await markRead(ana, "2020-01-01T00:00:00.000000Z")).toBe("unchanged");
    expect((await open(ana)).watch!.seenUntil).toBe(since);
    time += 1000;
    expect(await markRead(ana, "2099-01-01T00:00:00.000000Z")).toBe("done");
    time += 1000;
    const { id } = post(bo);
    expect(await fresh(ana)).toEqual([id]);
  });

  it("stops counting at the limit and still lists every new entry", async () => {
    await watch(ana);
    const count = NEW_COUNT_MAX + 5;
    for (let n = 0; n < count; n += 1) post(bo);
    expect((await watched(ana))[0].watch.newCount).toBe(NEW_COUNT_MAX);
    let [seen, after]: [number, string | undefined] = [0, undefined];
    do { const page = await open(ana, { only: "new", after }); seen += page.rows.length; after = page.next ?? undefined; } while (after);
    expect(seen).toBe(count);
  });

  it("answers a repeated key as it did first, and refuses it for something else", async () => {
    const key = uuid(5000);
    const command = { kind: "watch", wineId: barolo } as const;
    expect(await send(ana, command, key)).toBe("done");
    await unwatch(ana);
    expect(await send(ana, command, key)).toBe("done before");
    expect(await watched(ana)).toEqual([]);
    expect(await send(ana, { ...command, wineId: gavi }, key)).toBe("STORY_KEY_CONFLICT");
    expect(await send(bo, command, key)).toBe("done");
    // A late retry of an unwatch doesn't end the watch that was made since. The key of a mark isn't kept.
    const [stop, other] = [{ kind: "unwatch", wineId: barolo }, uuid(5001)] as const;
    expect([await send(bo, stop, key), await send(bo, stop, other), await watch(bo), await send(bo, stop, other)]).toEqual(["STORY_KEY_CONFLICT", "done", "done", "done before"]);
    const mark = { kind: "mark_read", wineId: barolo, readTo: story.stamp() } as const;
    expect([await send(bo, mark, other), await send(bo, mark, other)]).toEqual(["done", "unchanged"]);
  });

  it("leaves the mark alone when a wine is watched again, and the list in the order the watches began", async () => {
    await watch(ana);
    const { id } = post(bo);
    expect([await watch(ana), await fresh(ana)]).toEqual(["unchanged", [id]]);
    await watch(ana, gavi);
    const arrivedAt = post(ana).wines[0].at;
    const { readTo } = (await open(ana)).watch!;
    expect(readTo).toBe(arrivedAt);
    await markRead(ana, readTo);
    expect((await watched(ana)).map((row) => row.wineId)).toEqual([gavi, barolo]);
  });

  it("answers an unwatch the same for any id, and stops at the limit of watches", async () => {
    expect([await unwatch(ana), await unwatch(ana, uuid(999))]).toEqual(["unchanged", "unchanged"]);
    for (let n = 0; n < WATCHES_MAX; n += 1) { story.addWine(uuid(2000 + n), "Invented Estate", `Wine ${n}`); await watch(ana, uuid(2000 + n)); }
    expect([await watch(ana), await watch(ana, uuid(2000))]).toEqual(["STORY_WATCHES_FULL", "unchanged"]);
    const rows = await watched(ana);
    expect([rows.length, rows[0].wine!.name]).toEqual([WATCHES_MAX, `Wine ${WATCHES_MAX - 1}`]);
    await unwatch(ana, uuid(2000));
    expect(await watch(ana)).toBe("done");
  });

  it("keeps a hidden page on the list without its name or a count, so it can be taken off", async () => {
    await watch(ana, gavi);
    post(bo, { wines: [names(gavi)] });
    const page = story.addWine(gavi, "Invented Estate", "Gavi");
    page.hidden = true;
    const [row] = await watched(ana);
    expect(row).toMatchObject({ wineId: gavi, wine: null, watch: { newCount: 0, readTo: row.watch.seenUntil } });
    expect(await watch(bo, gavi)).toBe("STORY_NOT_FOUND");
    // A mark asks nothing about the page, or its answer would tell which ids are real.
    const marks = [await markRead(ana, story.stamp(), gavi), await markRead(bo, story.stamp(), gavi), await markRead(bo, story.stamp(), uuid(999))];
    expect(marks).toEqual(["done", "unchanged", "unchanged"]);
    expect(await unwatch(ana, gavi)).toBe("done");
  });

  it("counts a hidden page towards the limit, and ends its watch under an id from before a merge", async () => {
    await watch(ana, old);
    story.merge(old, gavi);
    story.addWine(gavi, "Invented Estate", "Gavi").hidden = true;
    for (let n = 1; n < WATCHES_MAX; n += 1) { story.addWine(uuid(2000 + n), "Invented Estate", `Wine ${n}`); await watch(ana, uuid(2000 + n)); }
    expect([await watch(ana), await unwatch(ana, old), await watch(ana)]).toEqual(["STORY_WATCHES_FULL", "done", "done"]);
  });

  it("stops with the profile: who joins again watches nothing", async () => {
    await watch(ana);
    story.close(ana);
    expect(await refusal(ana, { view: "watched" })).toBe("PEOPLE_NOT_JOINED");
    story.join({ accountId: ana, memberId: uuid(190), handle: "ana_again", displayName: "Ana" });
    expect(await watched(ana)).toEqual([]);
  });

  it("refuses a request made for another account", async () => {
    const answer = await story.as(bo).run({ version: 1, accountId: ana, operationKey: uuid(1), command: { kind: "watch", wineId: barolo } });
    expect(answer).toEqual({ ok: false, refusal: "ACCOUNT_CHANGED" });
  });
});

describe("merged pages", () => {
  it("answers the old id as the page that stands, with the entries of both, one each", async () => {
    const [first, second] = [post(bo, { wines: [names(old, nonVintage)] }), post(cy, { wines: [names(old), names(barolo, y2015)] })];
    story.merge(old, barolo);
    for (const wineId of [old, barolo]) {
      expect(await open(ana, { wineId })).toMatchObject({ wineId: barolo, rows: [{ id: second.id }, { id: first.id, vintages: [{ vintage: "non_vintage" }] }] });
    }
    story.merge(nonVintage, y2016);
    expect(await open(ana, { wineId: old, editionId: nonVintage })).toMatchObject({ editionId: y2016, rows: [{ id: first.id, vintages: [{ editionId: y2016, vintage: 2016 }] }] });
    story.merge(barolo, gavi);
    expect(await open(ana, { wineId: old })).toMatchObject({ wineId: gavi, rows: [{ id: second.id }, { id: first.id }] });
  });

  it("shows a merged vintage once, in order, with the earliest arrival over both pages", async () => {
    const wines = [names(old, nonVintage), names(barolo, y2016), names(barolo, y2015)];
    post(cy, { wines: [...wines].reverse() });
    expect((await open(ana)).rows).toMatchObject([{ arrivedAt: wines[1].at }]);
    story.merge(old, barolo);
    const [row] = (await open(ana, { editionId: nonVintage })).rows;
    expect([row.arrivedAt, row.vintages.map((one) => one.vintage)]).toEqual([wines[0].at, [2015, 2016, "non_vintage"]]);
    story.merge(nonVintage, y2016);
    expect((await open(ana)).rows[0].vintages.map((one) => one.vintage)).toEqual([2015, 2016]);
  });

  it("joins the watches of both pages, moves a watch of one, and can end it by the old id", async () => {
    await watch(ana, old);
    const missed = post(cy, { wines: [names(old)] }).id;
    await watch(ana);
    await watch(bo, old);
    story.merge(old, barolo);
    expect((await watched(ana)).map((row) => row.wineId)).toEqual([barolo]);
    expect(await fresh(ana)).toEqual([missed]);
    expect(await markRead(ana, (await open(ana)).watch!.readTo, old)).toBe("done");
    expect(await fresh(ana)).toEqual([]);
    expect(await unwatch(ana)).toBe("done");
    expect(await watched(ana)).toEqual([]);
    expect(await fresh(bo)).toEqual([]);
    expect(await watch(bo, old)).toBe("unchanged");
    expect(await unwatch(bo, old)).toBe("done");
    expect(await watched(bo)).toEqual([]);
  });
});
