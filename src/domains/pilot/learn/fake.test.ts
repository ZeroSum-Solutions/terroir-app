import { beforeEach, describe, expect, it } from "vitest";

import { FakeLearn } from "./fake";
import {
  LEARN_VIEWS, learnResultSchema, LESSON_HOURLY_ALLOWANCE, LESSON_LIMITS, matchesLearnResult, progressOf,
  type LearnCommand, type LearnQuery, type LearnRead, type LearnRequest, type LearnResult, type LessonContent, type WriteAs,
} from "./port";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// Accounts. Ana reads; Mo and Mia moderate; Pat manages the estate's page and Wes writes for it.
const [ana, mo, mia, pat, wes, outsider] = [1, 2, 3, 4, 5, 6].map(uuid);
const [estate, wine, oldWine, otherWine, v2019, v2020, old2019, old2018] = [50, 60, 61, 62, 70, 71, 72, 73].map(uuid);
const terroir: WriteAs = { kind: "terroir" }, asEstate: WriteAs = { kind: "producer", pageId: estate };
const words = (change: Partial<LessonContent> = {}): LessonContent => ({
  title: "Why old vines matter", summary: "What age does to a vine.", sections: [{ heading: "Fewer grapes", text: "An old vine carries less." }],
  sources: [{ title: "The Vine Growers' Handbook", by: "Example Press", url: "https://example.org/vines" }], wines: [], ...change,
});

let learn: FakeLearn, time: number, ids: number;

beforeEach(() => {
  time = Date.parse("2026-12-26T12:00:00Z");
  ids = 10_000;
  learn = new FakeLearn(() => time, () => uuid(++ids));
  [ana, mo, mia, pat, wes].forEach((accountId, n) => learn.join({ accountId, memberId: uuid(100 + n), handle: `person_${n}`, displayName: `Person ${n}`, moderator: accountId === mo || accountId === mia }));
  learn.producers.set(estate, { name: "Example Estate", accepted: true, hidden: false, teamId: uuid(80), team: { [pat]: "manager", [wes]: "writer" } });
  const page = { producer: "Example Estate", style: "red" as const, hidden: false, mergedInto: null };
  learn.wines.set(wine, { ...page, name: "Slope", editions: { [v2019]: 2019, [v2020]: "non_vintage" } }).set(otherWine, { ...page, name: "Valley", editions: {} });
  learn.wines.set(oldWine, { ...page, name: "Slope (double)", editions: { [old2019]: 2019, [old2018]: 2018 }, mergedInto: wine });
});

/** Sends a command and checks that the answer fits the port and proves the request. */
async function send(accountId: string, command: LearnCommand, operationKey = uuid(++ids)): Promise<LearnResult | string> {
  const sent: LearnRequest = { version: 1, accountId, operationKey, command };
  const answer = await learn.as(accountId).run(sent);
  if (!answer.ok) return answer.refusal;
  expect(matchesLearnResult(sent, learnResultSchema.parse(answer.value))).toBe(true);
  return answer.value;
}
/** Reads a view and checks that the answer fits the port. Answers the refusal instead, if there is one. */
async function read<Q extends LearnQuery>(accountId: string | null, query: Q): Promise<LearnRead<Q["view"]>> {
  const answer = await learn.as(accountId).read(query);
  if (!answer.ok) throw new Error(answer.refusal);
  expect(LEARN_VIEWS[query.view].parse(answer.value)).toEqual(answer.value);
  return answer.value;
}
const publish = async (accountId: string, author: WriteAs = terroir, content = words()) => {
  const result = await send(accountId, { kind: "publish", author, content });
  if (typeof result === "string") throw new Error(result);
  return result.lessonId;
};
const revise = (accountId: string, lessonId: string, content = words({ title: "Old vines, again" }), expectedVersion = 1) =>
  send(accountId, { kind: "revise", lessonId, expectedVersion, note: "The title is clearer.", content });
const finish = (accountId: string, lessonId: string, version = 1, key?: string) => send(accountId, { kind: "finish", lessonId, version }, key);
const remove = (accountId: string, lessonId: string) => send(accountId, { kind: "remove", lessonId });
const open = (accountId: string | null, id: string) => read(accountId, { view: "lesson", id });
const both = [{ wineId: otherWine, editionId: null }, { wineId: wine, editionId: null }];
/** What the page shows of a lesson, as an author's form would send it back. */
const shown = async (lessonId: string) => {
  const { title, summary, sections, sources, wines } = await open(mo, lessonId);
  return { title, summary, sections, sources, wines: wines.map(({ wineId, editionId }) => ({ wineId, editionId })) };
};
const listed = async (query: Partial<Extract<LearnQuery, { view: "lessons" }>> = {}) => (await read(null, { view: "lessons", ...query })).rows.map(({ lessonId }) => lessonId);

describe("publishing", () => {
  it("lets a moderator write for Terroir and an accepted team write for its page, and labels which", async () => {
    const ours = await publish(mo), theirs = await publish(wes, asEstate);
    expect((await open(null, ours)).author).toEqual({ kind: "terroir" });
    expect((await open(null, theirs)).author).toEqual({ kind: "producer", pageId: estate, name: "Example Estate" });
    for (const [who, author] of [[ana, terroir], [pat, terroir], [mo, asEstate], [ana, asEstate], [mo, { kind: "producer", pageId: uuid(51) }]] as [string, WriteAs][]) {
      expect(await send(who, { kind: "publish", author, content: words() })).toBe("LEARN_NOT_AUTHOR");
    }
  });

  it("refuses a page whose claim was not accepted, that is hidden, or whose team the person has left", async () => {
    const page = learn.producers.get(estate)!;
    for (const change of [{ accepted: false }, { hidden: true }, { team: {} }]) {
      learn.producers.set(estate, { ...page, ...change });
      expect(await send(pat, { kind: "publish", author: asEstate, content: words() })).toBe("LEARN_NOT_AUTHOR");
    }
  });

  it("publishes nothing without a source, and a new version can't take the last one away", async () => {
    expect(await send(mo, { kind: "publish", author: terroir, content: words({ sources: [] }) })).toBe("LEARN_SOURCE_NEEDED");
    expect(await listed()).toEqual([]);
    const lesson = await publish(mo);
    expect(await revise(mo, lesson, words({ sources: [] }))).toBe("LEARN_SOURCE_NEEDED");
    expect(await revise(mo, lesson, words({ sources: [{ title: "The Vine Growers' Handbook", by: "Example Press", url: null }] }))).toMatchObject({ outcome: "done" });
    expect((await open(null, lesson)).sources).toEqual([{ title: "The Vine Growers' Handbook", by: "Example Press", url: null }]);
  });

  it("asks for the page first, then what every shared write asks, in Safety's order, and gives nothing for a refused one", async () => {
    const me = learn.members.get(pat)!;
    const attempt = () => send(pat, { kind: "publish", author: asEstate, content: words() });
    Object.assign(me, { ageConfirmed: false, consented: false, suspended: true });
    learn.switches.producer_page = false;
    expect(await attempt()).toBe("SAFETY_NOT_OPEN");
    learn.switches.producer_page = true;
    learn.switches.lesson = false;
    expect(await attempt()).toBe("PEOPLE_AGE_NEEDED");
    me.ageConfirmed = true;
    expect(await attempt()).toBe("PEOPLE_CONSENT_NEEDED");
    me.consented = true;
    expect(await attempt()).toBe("SAFETY_SUSPENDED");
    me.suspended = false;
    expect(await attempt()).toBe("SAFETY_NOT_OPEN");
    learn.switches.lesson = true;
    expect(await listed()).toEqual([]);
    for (let n = 0; n < LESSON_HOURLY_ALLOWANCE.write_lesson; n += 1) expect(await attempt()).toMatchObject({ outcome: "done" });
    time += 3_599_000;
    expect(await attempt()).toBe("SAFETY_SLOW_DOWN");
    time += 1_001;
    expect(await attempt()).toMatchObject({ outcome: "done" });
  });

  it("asks a new version for the same, and counts it even when nothing changed", async () => {
    const lesson = await publish(wes, asEstate), me = learn.members.get(wes)!;
    me.suspended = true;
    expect(await revise(wes, lesson)).toBe("SAFETY_SUSPENDED");
    me.suspended = false;
    // Taking one back uses none, and is never refused for it.
    await remove(wes, await publish(wes, asEstate));
    for (let n = 2; n < LESSON_HOURLY_ALLOWANCE.write_lesson; n += 1) expect(await revise(wes, lesson, words())).toMatchObject({ outcome: "unchanged" });
    expect(await revise(wes, lesson, words())).toBe("SAFETY_SLOW_DOWN");
    expect(await revise(pat, lesson, words())).toMatchObject({ outcome: "unchanged" });
    expect(await remove(wes, lesson)).toMatchObject({ outcome: "done" });
  });

  it("answers the first refusal in the port's order", async () => {
    const lesson = await publish(mo), wrong = words({ sources: [], wines: [{ wineId: uuid(999), editionId: null }] });
    const attempt = (who: string) => send(who, { kind: "publish", author: terroir, content: wrong });
    expect([await attempt(ana), await attempt(mo)]).toEqual(["LEARN_NOT_AUTHOR", "LEARN_SOURCE_NEEDED"]);
    expect([await revise(mo, lesson, wrong, 2), await revise(mo, lesson, wrong)]).toEqual(["LEARN_LESSON_CHANGED", "LEARN_SOURCE_NEEDED"]);
    learn.hidden.add(lesson);
    expect([await revise(ana, lesson, wrong, 2), await revise(mo, lesson, wrong, 2), await finish(ana, lesson, 9)]).toEqual(["LEARN_NOT_AUTHOR", "LEARN_NOT_FOUND", "LEARN_NOT_FOUND"]);
    for (const who of [ana, mo]) learn.members.get(who)!.suspended = true;
    expect([await attempt(ana), await revise(ana, lesson), await remove(ana, lesson)]).toEqual(["LEARN_NOT_AUTHOR", "LEARN_NOT_AUTHOR", "LEARN_NOT_AUTHOR"]);
    expect([await attempt(mo), await revise(mo, lesson, wrong, 2), await remove(mo, lesson)]).toEqual(["SAFETY_SUSPENDED", "SAFETY_SUSPENDED", "SAFETY_SUSPENDED"]);
  });

  it("stops a change made on an old version, and the same content adds none", async () => {
    const lesson = await publish(mo);
    expect(await revise(mia, lesson)).toMatchObject({ outcome: "done", published: { version: 2 } });
    expect(await revise(mo, lesson, words({ title: "Mine" }), 1)).toBe("LEARN_LESSON_CHANGED");
    expect(await revise(mo, lesson, words({ title: "Old vines, again" }), 2)).toMatchObject({ outcome: "unchanged", published: { version: 2 } });
    expect(await open(null, lesson)).toMatchObject({ version: 2, title: "Old vines, again", changes: [{ version: 2, note: "The title is clearer." }] });
  });

  it("takes a change to any one part of the content as a new version, with its own note", async () => {
    const lesson = await publish(mo, terroir, words({ wines: both }));
    const changes: Partial<LessonContent>[] = [
      { title: "Something else." }, { summary: "Something else." }, { sections: [{ heading: "Fewer grapes", text: "Something else." }] },
      { sources: [{ title: "Something else.", by: "Example Press", url: null }] }, { wines: [both[1], both[0]] }, { wines: [{ wineId: wine, editionId: v2019 }, both[0]] },
    ];
    let content = words({ wines: both });
    for (const [n, change] of changes.entries()) {
      content = { ...content, ...change };
      expect(await send(mo, { kind: "revise", lessonId: lesson, expectedVersion: n + 1, note: `Change ${n}`, content })).toMatchObject({ outcome: "done", published: { version: n + 2 } });
    }
    expect((await open(null, lesson)).changes.map(({ note }) => note)).toEqual(changes.map((_, n) => `Change ${n}`).reverse());
  });

  it("lets a manager change every lesson of the page, and a writer only their own while on the team", async () => {
    const byWriter = await publish(wes, asEstate), byManager = await publish(pat, asEstate);
    expect(await revise(wes, byManager)).toBe("LEARN_NOT_AUTHOR");
    expect(await remove(wes, byManager)).toBe("LEARN_NOT_AUTHOR");
    expect(await revise(pat, byWriter)).toMatchObject({ outcome: "done" });
    expect(await revise(wes, byWriter, words(), 2)).toMatchObject({ outcome: "done" });
    expect([(await open(wes, byWriter)).mine, (await open(wes, byManager)).mine]).toMatchObject([{ canChange: true }, { canChange: false }]);
    expect(await revise(ana, byWriter)).toBe(await revise(ana, uuid(999)));
    learn.producers.get(estate)!.team = { [pat]: "manager" };
    expect([await revise(wes, byWriter, words(), 3), await remove(wes, byWriter)]).toEqual(["LEARN_NOT_AUTHOR", "LEARN_NOT_AUTHOR"]);
    // Back on the team under a new member id: a right to the old lesson would tell the team who this is.
    learn.leave(wes);
    learn.join({ accountId: wes, memberId: uuid(191), handle: "person_8", displayName: "Person 8" });
    learn.producers.get(estate)!.team[wes] = "writer";
    expect([await revise(wes, byWriter, words(), 3), await remove(wes, byWriter)]).toEqual(["LEARN_NOT_AUTHOR", "LEARN_NOT_AUTHOR"]);
  });

  it("asks the switch for pages only for a page's lesson, and tells somebody else nothing by it", async () => {
    const lesson = await publish(pat, asEstate);
    await remove(pat, lesson);
    learn.switches.producer_page = false;
    for (const who of [ana, wes]) expect([await revise(who, lesson), await revise(who, uuid(999))]).toEqual(["LEARN_NOT_AUTHOR", "LEARN_NOT_AUTHOR"]);
    learn.members.get(pat)!.suspended = true;
    expect(await revise(pat, lesson)).toBe("SAFETY_NOT_OPEN");
    learn.members.get(pat)!.suspended = false;
    const attempt = (who: string) => send(who, { kind: "publish", author: asEstate, content: words({ sources: [] }) });
    expect([await attempt(ana), await attempt(pat)]).toEqual(["LEARN_NOT_AUTHOR", "SAFETY_NOT_OPEN"]);
    expect(await revise(mo, await publish(mo))).toMatchObject({ outcome: "done" });
  });

  it("answers the same request once, and refuses its key for another one", async () => {
    const key = uuid(9_000), command: LearnCommand = { kind: "publish", author: terroir, content: words() };
    const first = await send(mo, command, key);
    learn.members.get(mo)!.moderator = false;
    expect(await send(mo, command, key)).toEqual({ ...(first as LearnResult), replayed: true });
    expect(await send(mo, { ...command, content: words({ title: "Other" }) }, key)).toBe("LEARN_KEY_CONFLICT");
    expect(await listed()).toHaveLength(1);
  });

  it("stops a command from a page that shows somebody else's account", async () => {
    const sent: LearnRequest = { version: 1, accountId: ana, operationKey: uuid(9_001), command: { kind: "unfinish", lessonId: uuid(1) } };
    expect(await learn.as(mo).run(sent)).toEqual({ ok: false, refusal: "ACCOUNT_CHANGED" });
    expect(await learn.as(outsider).run(sent)).toEqual({ ok: false, refusal: "ACCOUNT_CHANGED" });
    expect(await learn.as(null).run(sent)).toEqual({ ok: false, refusal: "SETUP_AUTH_REQUIRED" });
  });
});

describe("taking a lesson away", () => {
  it("is gone for everyone at once, its author too, and its words with it", async () => {
    const lesson = await publish(mo, terroir, words({ wines: both }));
    await finish(ana, lesson);
    await revise(mo, lesson, words({ title: "Old vines, again", wines: both }));
    learn.members.get(mia)!.suspended = true;
    expect(await remove(mia, lesson)).toBe("SAFETY_SUSPENDED");
    Object.assign(learn.members.get(mo)!, { consented: false, ageConfirmed: false });
    learn.switches.lesson = false;
    expect(await remove(mo, lesson)).toMatchObject({ outcome: "done" });
    expect(await remove(mo, lesson)).toMatchObject({ outcome: "unchanged" });
    expect(await remove(mia, lesson)).toBe("SAFETY_SUSPENDED");
    expect([await remove(ana, lesson), await remove(ana, uuid(999))]).toEqual(["LEARN_NOT_AUTHOR", "LEARN_NOT_AUTHOR"]);
    for (const who of [null, ana]) await expect(open(who, lesson)).rejects.toThrow("LEARN_NOT_FOUND");
    expect(await listed()).toEqual([]);
    expect((await read(mo, { view: "authoring" })).rows).toEqual([]);
    expect((await read(ana, { view: "finished" })).rows).toMatchObject([{ lessonId: lesson, lesson: null }]);
    const held = JSON.stringify([...(learn as unknown as { lessons: Map<string, object> }).lessons.values()]);
    for (const word of ["vine", "clearer", wine]) expect(held).not.toContain(word);
    Object.assign(learn.members.get(mo)!, { consented: true, ageConfirmed: true });
    learn.switches.lesson = true;
    expect([await revise(mo, lesson, words(), 2), await finish(ana, lesson)]).toEqual(["LEARN_NOT_FOUND", "LEARN_NOT_FOUND"]);
  });

  it("lets a page's writer take a lesson back while suspended, and its managers only their own, with the switches off and the page hidden", async () => {
    const byWriter = await publish(wes, asEstate), byManager = await publish(pat, asEstate), another = await publish(wes, asEstate);
    for (const who of [wes, pat]) Object.assign(learn.members.get(who)!, { suspended: true, consented: false, ageConfirmed: false, moderator: who === wes });
    Object.assign(learn.switches, { lesson: false, producer_page: false });
    expect(await remove(pat, byWriter)).toBe("SAFETY_SUSPENDED");
    learn.producers.get(estate)!.hidden = true;
    expect([await revise(wes, byWriter), await send(pat, { kind: "publish", author: asEstate, content: words() })]).toEqual(["LEARN_NOT_AUTHOR", "LEARN_NOT_AUTHOR"]);
    expect([await remove(wes, byManager), await remove(ana, byWriter)]).toEqual(["LEARN_NOT_AUTHOR", "LEARN_NOT_AUTHOR"]);
    expect([await remove(pat, byWriter), await remove(wes, byWriter), await remove(pat, byWriter)]).toMatchObject(["SAFETY_SUSPENDED", { outcome: "done" }, "SAFETY_SUSPENDED"]);
    expect([await remove(pat, byManager), await remove(pat, byManager)]).toMatchObject([{ outcome: "done" }, { outcome: "unchanged" }]);
    learn.members.get(pat)!.suspended = false;
    expect([await remove(pat, byWriter), await remove(pat, another)]).toMatchObject([{ outcome: "unchanged" }, { outcome: "done" }]);
  });

  it("closes a lesson that a moderator hid to its author too, who can still remove it", async () => {
    const lesson = await publish(mo);
    learn.hidden.add(lesson);
    await expect(open(mo, lesson)).rejects.toThrow("LEARN_NOT_FOUND");
    expect([await finish(ana, lesson), await revise(mo, lesson)]).toEqual(["LEARN_NOT_FOUND", "LEARN_NOT_FOUND"]);
    expect((await read(mo, { view: "authoring" })).rows).toMatchObject([{ lessonId: lesson, title: null }]);
    expect(await remove(mo, lesson)).toMatchObject({ outcome: "done" });
  });

  it("hides a page's lessons with the page, in every list too", async () => {
    const ours = await publish(mo), theirs = await publish(wes, asEstate);
    for (const lesson of [ours, theirs]) await finish(ana, lesson);
    // A page that nobody runs for a while still shows its lessons.
    learn.producers.get(estate)!.accepted = false;
    expect(await listed()).toEqual([theirs, ours]);
    expect((await read(ana, { view: "finished" })).rows).toMatchObject([{ lesson: { author: { ...asEstate, name: "Example Estate" } } }, { lesson: { author: terroir } }]);
    learn.hidden.add(ours);
    learn.producers.get(estate)!.hidden = true;
    await expect(open(ana, theirs)).rejects.toThrow("LEARN_NOT_FOUND");
    expect(await listed()).toEqual([]);
    expect((await read(ana, { view: "finished" })).rows).toMatchObject([{ lesson: null }, { lesson: null }]);
  });

  it("leaves a page's lesson to the team that published it: a later one can't touch it, and a false one takes it along", async () => {
    const lesson = await publish(wes, asEstate), page = learn.producers.get(estate)!;
    learn.producers.set(estate, { ...page, teamId: uuid(81), team: { [ana]: "manager", [wes]: "writer" } });
    expect((await open(ana, lesson)).mine).toMatchObject({ canChange: false });
    expect([await revise(wes, lesson), await remove(wes, lesson)]).toEqual(["LEARN_NOT_AUTHOR", "LEARN_NOT_AUTHOR"]);
    expect([await revise(ana, lesson), await remove(ana, lesson), (await read(ana, { view: "authoring" })).rows]).toEqual(["LEARN_NOT_AUTHOR", "LEARN_NOT_AUTHOR", []]);
    learn.falseTeams.add(uuid(80));
    await expect(open(ana, lesson)).rejects.toThrow("LEARN_NOT_FOUND");
    expect(await remove(ana, lesson)).toBe("LEARN_NOT_AUTHOR");
  });
});

describe("progress", () => {
  it("stays with the person, and nobody else sees it", async () => {
    const lesson = await publish(mo);
    const first = await finish(ana, lesson) as { finished: object };
    expect(first).toMatchObject({ outcome: "done", finished: { version: 1 } });
    time += 1000;
    expect(await finish(ana, lesson)).toMatchObject({ outcome: "unchanged", finished: first.finished });
    expect((await open(ana, lesson)).mine).toMatchObject({ finished: { version: 1 }, canChange: false });
    expect((await read(ana, { view: "lessons" })).rows).toMatchObject([{ finished: { version: 1 } }]);
    expect((await read(ana, { view: "finished" })).rows).toMatchObject([{ lesson: { author: terroir, title: "Why old vines matter", version: 1 } }]);
    expect([(await open(mo, lesson)).mine?.finished, (await read(mo, { view: "finished" })).rows, (await open(null, lesson)).mine]).toEqual([null, [], null]);
  });

  it("stays finished when the lesson changes, moves up to the newer version and never back", async () => {
    const lesson = await publish(mo);
    await finish(ana, lesson);
    await revise(mo, lesson);
    const { version, mine } = await open(ana, lesson);
    expect(progressOf(version, mine!.finished)).toBe("changed");
    expect((await read(ana, { view: "finished" })).rows).toMatchObject([{ finished: { version: 1 }, lesson: { title: "Old vines, again", version: 2 } }]);
    expect((await read(mo, { view: "authoring" })).rows).toMatchObject([{ title: "Old vines, again", version: 2 }]);
    expect(await finish(ana, lesson, 3)).toBe("LEARN_REQUEST_INVALID");
    expect(await finish(ana, lesson, 2)).toMatchObject({ outcome: "done", finished: { version: 2 } });
    expect(await finish(ana, lesson, 1)).toMatchObject({ outcome: "unchanged", finished: { version: 2 } });
  });

  it("can be taken back, for any id alike, and a late copy of the first request does not bring it back", async () => {
    const lesson = await publish(mo), key = uuid(9_002);
    await finish(ana, lesson, 1, key);
    expect(await send(ana, { kind: "unfinish", lessonId: lesson })).toMatchObject({ outcome: "done" });
    expect(await finish(ana, lesson, 1, key)).toMatchObject({ replayed: true });
    expect((await open(ana, lesson)).mine).toMatchObject({ finished: null });
    for (const lessonId of [lesson, uuid(999)]) expect(await send(ana, { kind: "unfinish", lessonId })).toMatchObject({ outcome: "unchanged" });
    expect(await finish(mo, lesson, 1, key)).toMatchObject({ replayed: false });
  });

  it("can be taken back whatever became of the lesson, the switch or the person", async () => {
    const lesson = await publish(mo);
    await finish(ana, lesson);
    await remove(mo, lesson);
    Object.assign(learn.members.get(ana)!, { ageConfirmed: false, consented: false, suspended: true });
    learn.switches.lesson = false;
    expect(await send(ana, { kind: "unfinish", lessonId: lesson })).toMatchObject({ outcome: "done" });
  });

  it("keeps the version that was read, and lists by when it was finished, over pages", async () => {
    const made: string[] = [];
    for (let n = 0; n < 51; n += 1) {
      time += 3_600_001;
      made[n] = await publish(mo);
    }
    await revise(mo, made[0]);
    for (const lesson of [...made].reverse()) expect(await finish(ana, lesson)).toMatchObject({ finished: { version: 1 } });
    const first = await read(ana, { view: "finished" }), second = await read(ana, { view: "finished", after: first.next! });
    expect([...first.rows, ...second.rows].map(({ lessonId }) => lessonId)).toEqual(made);
    expect(first.rows[0]).toMatchObject({ finished: { version: 1 }, lesson: { version: 2 } });
    const { next } = await read(mo, { view: "authoring" });
    expect((await read(mo, { view: "authoring", after: next! })).rows).toMatchObject([{ lessonId: made[0] }]);
    // Exactly one full page has no next one.
    await remove(mo, made[0]);
    expect((await read(null, { view: "lessons" })).next).toBeNull();
  });

  it("asks for a member with an age answer and nothing else", async () => {
    const lesson = await publish(mo), me = learn.members.get(ana)!;
    expect(await finish(outsider, lesson)).toBe("PEOPLE_NOT_JOINED");
    me.ageConfirmed = false;
    expect(await finish(ana, lesson)).toBe("PEOPLE_AGE_NEEDED");
    Object.assign(me, { ageConfirmed: true, consented: false, suspended: true });
    learn.switches.lesson = false;
    expect(await finish(ana, lesson)).toMatchObject({ outcome: "done" });
    me.ageConfirmed = false;
    expect((await read(ana, { view: "finished" })).rows).toHaveLength(1);
    me.turnedOff = true;
    expect(await finish(ana, lesson)).toBe("SETUP_ACTOR_DISABLED");
  });

  it("goes when the profile closes, and joining again starts afresh", async () => {
    const lesson = await publish(mo);
    await finish(ana, lesson);
    learn.leave(ana);
    expect((learn as unknown as { progress: Map<string, object> }).progress.size).toBe(0);
    await expect(read(ana, { view: "finished" })).rejects.toThrow("PEOPLE_NOT_JOINED");
    learn.join({ accountId: ana, memberId: uuid(190), handle: "person_9", displayName: "Person 9" });
    expect((await open(ana, lesson)).mine).toMatchObject({ finished: null });
  });
});

describe("reading", () => {
  it("shows a visitor, an account that has not joined and one that is turned off the same", async () => {
    const lesson = await publish(mo);
    learn.members.get(mia)!.turnedOff = true;
    const visitor = await open(null, lesson);
    expect(visitor.mine).toBeNull();
    for (const who of [outsider, mia]) expect(await open(who, lesson)).toEqual(visitor);
    learn.members.get(ana)!.ageConfirmed = false;
    await expect(open(ana, lesson)).rejects.toThrow("PEOPLE_AGE_NEEDED");
    await expect(read(ana, { view: "lessons" })).rejects.toThrow("PEOPLE_AGE_NEEDED");
    await expect(read(null, { view: "finished" })).rejects.toThrow("SETUP_AUTH_REQUIRED");
  });

  it("lists the newest first, and a page repeats and loses nothing while lessons come, change and go", async () => {
    const made: string[] = [];
    for (let n = 0; n < 53; n += 1) {
      time += 3_600_001;
      made.unshift(await publish(mo));
    }
    const first = await read(null, { view: "lessons" });
    expect(first.rows.map(({ lessonId }) => lessonId)).toEqual(made.slice(0, 50));
    await publish(mo);
    await revise(mo, made[52]);
    await remove(mo, made[49]);
    const second = await read(null, { view: "lessons", after: first.next! });
    expect([second.rows.map(({ lessonId }) => lessonId), second.next]).toEqual([made.slice(50), null]);
    await expect(read(null, { view: "lessons", after: "1; drop" })).rejects.toThrow("LEARN_REQUEST_INVALID");
  });

  it("dates each version, lists by the first, and shows the newest 20 change notes", async () => {
    const first = await publish(mo), start = "2026-12-26T12:00:00.000000Z", later = "2026-12-26T12:00:02.000000Z";
    time += 1000;
    const second = await publish(mo);
    time += 1000;
    expect(await revise(mo, first)).toMatchObject({ published: { version: 2, at: later } });
    expect((await read(null, { view: "lessons" })).rows).toMatchObject([{ lessonId: second }, { lessonId: first, title: "Old vines, again", publishedAt: start, changedAt: later }]);
    for (let version = 2; version < 23; version += 1) {
      time += 3_600_001;
      await revise(mo, first, words({ title: `Title ${version}` }), version);
    }
    expect((await open(null, first)).changes.map(({ version }) => version)).toEqual(Array.from({ length: 20 }, (_, n) => 23 - n));
  });

  it("finds a wine's lessons by its page, by one vintage and through a merge, and never by a hidden page", async () => {
    const whole = await publish(mo, terroir, words({ wines: [{ wineId: wine, editionId: null }] }));
    const vintage = await publish(mo, terroir, words({ wines: [{ wineId: wine, editionId: v2019 }] }));
    await publish(mo, terroir, words({ wines: [{ wineId: otherWine, editionId: null }] }));
    expect(await listed({ wineId: wine })).toEqual([vintage, whole]);
    expect(await listed({ wineId: oldWine })).toEqual([vintage, whole]);
    expect(await listed({ wineId: wine, editionId: v2020 })).toEqual([whole]);
    expect(await listed({ wineId: wine, editionId: v2019 })).toEqual([vintage, whole]);
    expect(await listed({ wineId: oldWine, editionId: old2019 })).toEqual([vintage, whole]);
    expect(await listed({ wineId: wine, editionId: uuid(999) })).toEqual([]);
    learn.wines.get(wine)!.hidden = true;
    for (const wineId of [wine, oldWine, uuid(999)]) expect(await listed({ wineId })).toEqual([]);
    expect((await open(null, whole)).wines).toEqual([]);
  });

  it("saves a merged wine under the page it went into, once, and refuses a wine or a vintage that isn't there", async () => {
    const lesson = await publish(mo, terroir, words({ wines: [{ wineId: oldWine, editionId: null }, { wineId: wine, editionId: null }, { wineId: oldWine, editionId: old2019 }, { wineId: wine, editionId: v2020 }] }));
    const slope = { wineId: wine, producer: "Example Estate", name: "Slope", style: "red" };
    expect((await open(null, lesson)).wines).toEqual([{ ...slope, editionId: null, vintage: null }, { ...slope, editionId: v2019, vintage: 2019 }, { ...slope, editionId: v2020, vintage: "non_vintage" }]);
    for (const bad of [{ wineId: uuid(999), editionId: null }, { wineId: otherWine, editionId: v2019 }, { wineId: oldWine, editionId: old2018 }]) {
      expect(await send(mo, { kind: "publish", author: terroir, content: words({ wines: [bad] }) })).toBe("LEARN_WINE_NOT_FOUND");
      expect(await revise(mo, lesson, words({ wines: [bad] }))).toBe("LEARN_WINE_NOT_FOUND");
    }
  });

  it("follows a merge that came after the lesson", async () => {
    const lesson = await publish(mo, terroir, words({ wines: [{ wineId: otherWine, editionId: null }, { wineId: wine, editionId: null }] }));
    learn.wines.get(otherWine)!.mergedInto = wine;
    expect((await open(null, lesson)).wines).toMatchObject([{ wineId: wine }]);
    expect(await listed({ wineId: otherWine })).toEqual([lesson]);
  });

  it("finds a wine by what the newest version names, through one merge after another", async () => {
    const merged = await publish(mo, terroir, words({ wines: [both[0]] })), dropped = await publish(mo, terroir, words({ wines: [both[1]] }));
    await revise(mo, dropped, words());
    expect(await listed({ wineId: wine })).toEqual([]);
    learn.wines.get(otherWine)!.mergedInto = wine;
    learn.wines.set(uuid(63), { ...learn.wines.get(wine)!, name: "Hill" });
    learn.wines.get(wine)!.mergedInto = uuid(63);
    expect((await open(null, merged)).wines).toMatchObject([{ wineId: uuid(63), name: "Hill" }]);
    expect(await listed({ wineId: uuid(63) })).toEqual([merged]);
  });

  it("counts what the page shows as the same content, after a merge and while a wine is hidden", async () => {
    const lesson = await publish(mo, terroir, words({ wines: both }));
    learn.wines.get(otherWine)!.hidden = true;
    expect(await revise(mo, lesson, await shown(lesson))).toMatchObject({ outcome: "unchanged" });
    Object.assign(learn.wines.get(otherWine)!, { hidden: false, mergedInto: wine });
    // The form was opened before the merge, or after it.
    for (const content of [words({ wines: both }), await shown(lesson)]) expect(await revise(mo, lesson, content)).toMatchObject({ outcome: "unchanged", published: { version: 1 } });
  });

  it("keeps a wine that was hidden while the author changed something else, and drops one they took off", async () => {
    const lesson = await publish(mo, terroir, words({ wines: both })), other = learn.wines.get(otherWine)!;
    other.hidden = true;
    expect(await revise(mo, lesson, words({ wines: both }))).toBe("LEARN_WINE_NOT_FOUND");
    expect(await revise(mo, lesson, { ...await shown(lesson), title: "Old vines, again" })).toMatchObject({ outcome: "done" });
    other.hidden = false;
    expect((await shown(lesson)).wines).toEqual([both[1], both[0]]);
    expect(await revise(mo, lesson, words({ wines: [both[1]] }), 2)).toMatchObject({ outcome: "done" });
    expect(await listed({ wineId: otherWine })).toEqual([]);
  });

  it("keeps each wine that the author can't see as it was stored, and only those of the newest version", async () => {
    const vintage = { wineId: wine, editionId: v2019 }, page = learn.wines.get(wine)!, other = learn.wines.get(otherWine)!;
    const lesson = await publish(mo, terroir, words({ wines: both }));
    await revise(mo, lesson, words({ wines: [both[1]] }));
    other.hidden = true;
    await revise(mo, lesson, words({ title: "Third", wines: [both[1]] }), 2);
    other.hidden = false;
    expect((await shown(lesson)).wines).toEqual([both[1]]);
    const merged = await publish(mo, terroir, words({ wines: [both[0], vintage] }));
    other.mergedInto = wine;
    page.hidden = true;
    await revise(mo, merged);
    page.hidden = false;
    expect((await shown(merged)).wines).toEqual([both[1], vintage]);
  });

  it("keeps no more wines than a form can send back", async () => {
    const lesson = await publish(mo, terroir, words({ wines: both })), hide = (hidden: boolean) => both.forEach(({ wineId }) => { learn.wines.get(wineId)!.hidden = hidden; });
    const many = Array.from({ length: LESSON_LIMITS.wines - 1 }, (_, n) => ({ wineId: uuid(300 + n), editionId: null }));
    for (const { wineId } of many) learn.wines.set(wineId, { ...learn.wines.get(otherWine)! });
    hide(true);
    expect(await revise(mo, lesson, words({ wines: many }))).toMatchObject({ outcome: "done" });
    hide(false);
    expect((await shown(lesson)).wines).toEqual([...many, both[0]]);
  });

  it("tells an author for whom they write and what they may change, and anyone else nothing", async () => {
    const ours = await publish(mo), byWriter = await publish(wes, asEstate), byManager = await publish(pat, asEstate);
    const authoring = async (who: string) => {
      const { authors, rows } = await read(who, { view: "authoring" });
      return [authors.map(({ kind }) => kind), rows.map(({ lessonId }) => lessonId)];
    };
    expect(await authoring(mia)).toEqual([["terroir"], [ours]]);
    expect(await authoring(pat)).toEqual([["producer"], [byManager, byWriter]]);
    expect(await authoring(wes)).toEqual([["producer"], [byWriter]]);
    expect(await authoring(ana)).toEqual([[], []]);
    Object.assign(learn.switches, { lesson: false, producer_page: false });
    for (const who of [mia, pat]) Object.assign(learn.members.get(who)!, { suspended: true, consented: false, ageConfirmed: false });
    expect([await authoring(mia), await authoring(pat)]).toEqual([[["terroir"], [ours]], [["producer"], [byManager, byWriter]]]);
    for (const who of [mia, pat]) learn.members.get(who)!.ageConfirmed = true;
    expect((await open(pat, byManager)).mine).toMatchObject({ canChange: true });
    expect((await open(mia, ours)).mine).toMatchObject({ canChange: true });
    learn.producers.get(estate)!.hidden = true;
    expect([await authoring(pat), await authoring(wes), await authoring(ana)]).toEqual([[[], [byManager, byWriter]], [[], [byWriter]], [[], []]]);
    // Its team still sees which is which. Only the title of a lesson that was hidden itself is gone.
    const titles = async (who: string) => (await read(who, { view: "authoring" })).rows.map(({ author, title }) => [author.kind === "producer" && author.name, title]);
    learn.hidden.add(byManager);
    expect([await titles(pat), await titles(wes)]).toEqual([[["Example Estate", null], ["Example Estate", "Why old vines matter"]], [["Example Estate", "Why old vines matter"]]]);
  });

  it("hands out copies", async () => {
    const lesson = await publish(mo);
    (await open(null, lesson)).sections[0].text = "Changed by a reader";
    expect((await open(null, lesson)).sections[0].text).toBe("An old vine carries less.");
  });
});
