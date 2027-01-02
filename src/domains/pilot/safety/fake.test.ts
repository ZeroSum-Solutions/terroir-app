import { beforeEach, describe, expect, it } from "vitest";

import { FakeSafety } from "./fake";
import {
  matchesSafetyResult, SAFETY_VIEWS, safetyResultSchema, type Decision, type ReportedItem, type SafetyAnswer, type SafetyCommand,
  type SafetyQuery, type SafetyRead, type SafetyRequest, type SafetyResult,
} from "./port";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const DAY = 86_400_000;
// Accounts 1 to 9, and the public member id of each.
const [ana, bo, cy, mod, mod2] = [1, 2, 3, 4, 5].map(uuid);
const member = (accountId: string) => uuid(100 + Number(accountId.slice(-3)));
const following = (follower: string, followed: string) => `${member(follower)} ${member(followed)}`;
const post: ReportedItem = { kind: "post", id: uuid(700) };

let safety: FakeSafety, time: number, ids: number;

beforeEach(() => {
  time = Date.parse("2026-12-26T12:00:00Z");
  ids = 10_000;
  safety = new FakeSafety(() => time, () => uuid(++ids));
  [ana, bo, cy, mod, mod2].forEach((accountId, i) => safety.join({ accountId, memberId: member(accountId), handle: `person_${i}`, displayName: `Person ${i}` }));
  safety.moderators.add(mod).add(mod2);
  safety.put({ ...post, writer: member(ana), text: "First words" });
});

const request = (accountId: string, command: SafetyCommand, operationKey = uuid(++ids)): SafetyRequest => ({ version: 1, accountId, operationKey, command });
/** Sends a command and checks that the answer fits the port and proves the request. */
async function send(accountId: string, command: SafetyCommand, operationKey?: string): Promise<SafetyResult | string> {
  const sent = request(accountId, command, operationKey);
  const answer = await safety.as(accountId).run(sent);
  if (!answer.ok) return answer.refusal;
  expect(matchesSafetyResult(sent, safetyResultSchema.parse(answer.value))).toBe(true);
  return answer.value;
}
/** Reads a view and checks that the answer fits the port. */
async function read<Q extends SafetyQuery>(accountId: string, query: Q): Promise<SafetyRead<Q["view"]>> {
  const answer: SafetyAnswer<SafetyRead<Q["view"]>> = await safety.as(accountId).read(query);
  if (!answer.ok) throw new Error(answer.refusal);
  expect(SAFETY_VIEWS[query.view].parse(answer.value)).toEqual(answer.value);
  return answer.value;
}
const refusalOf = async (accountId: string | null, query: SafetyQuery) => {
  const answer = await safety.as(accountId).read(query);
  return answer.ok ? null : answer.refusal;
};
const person = (kind: "block" | "unblock" | "mute" | "unmute", accountId: string) => ({ kind, memberId: member(accountId) });
const reporting = (item: ReportedItem = post, note: string | null = null) => ({ kind: "report" as const, item, reason: "harassment" as const, note });
/** Opens the case and decides it with what the case says was seen. */
async function decide(moderator: string, decision: Decision, item: ReportedItem = post) {
  const { seen } = await read(moderator, { view: "case", item });
  return send(moderator, { kind: "decide", item, decision, note: "Seen and judged.", seen });
}
const edit = (text: string) => { safety.find(post)!.text = text; };

describe("blocks and mutes", () => {
  it("closes both people to each other, ends follows both ways, and brings none back", async () => {
    const note = { kind: "post" as const, id: uuid(701) };
    safety.put({ ...note, writer: member(ana), text: "For followers", audience: "followers" });
    const theirs = safety.put({ kind: "post", id: uuid(703), writer: member(bo), text: "Theirs" });
    safety.follows.set(following(bo, ana), "accepted").set(following(ana, bo), "waiting");
    expect(safety.sees(bo, note)).toBe(true);
    expect(await send(ana, person("block", bo))).toMatchObject({ outcome: "done" });
    expect([safety.sees(bo, post), safety.sees(bo, note), safety.sees(ana, theirs), safety.follows.size]).toEqual([false, false, false, 0]);
    expect(await send(ana, person("block", bo))).toMatchObject({ outcome: "unchanged" });
    expect(await send(ana, person("unblock", bo))).toMatchObject({ outcome: "done" });
    expect([safety.sees(bo, post), safety.sees(bo, note)]).toEqual([true, false]);
  });

  it("never tells the other person", async () => {
    await send(ana, person("block", bo));
    await send(ana, person("mute", bo));
    expect(await read(bo, { view: "relation", memberId: member(ana) })).toEqual({ memberId: member(ana), blocked: false, muted: false });
    expect(await read(bo, { view: "relation", memberId: uuid(999) })).toEqual({ memberId: uuid(999), blocked: false, muted: false });
    expect((await read(bo, { view: "notices" })).rows).toEqual([]);
    expect(await send(bo, person("block", ana))).toMatchObject({ outcome: "done" });
    // The same empty name as for someone who left, was hidden or withdrew consent.
    expect((await read(bo, { view: "blocks" })).rows).toMatchObject([{ memberId: member(ana), name: null }]);
    expect((await read(ana, { view: "blocks" })).rows).toMatchObject([{ memberId: member(bo), name: { handle: "person_1" } }]);
  });

  it("closes nothing with a mute, and refuses oneself and an id nobody ever had", async () => {
    safety.follows.set(following(bo, ana), "accepted");
    await send(bo, person("mute", ana));
    expect([safety.sees(bo, post), safety.follows.size]).toEqual([true, 1]);
    expect(await read(bo, { view: "relation", memberId: member(ana) })).toMatchObject({ blocked: false, muted: true });
    expect(await send(ana, person("block", ana))).toBe("SAFETY_SELF");
    expect(await send(ana, { kind: "mute", memberId: uuid(999) })).toBe("SAFETY_NOT_FOUND");
  });

  it("holds when the other person closes the profile and joins again, and never tells that it is the same person", async () => {
    await send(ana, person("block", bo));
    safety.profiles.get(member(bo))!.closed = true;
    const { memberId } = safety.join({ accountId: bo, memberId: uuid(900), handle: "new_name", displayName: "New" });
    expect(safety.sees(bo, post)).toBe(false);
    expect((await read(ana, { view: "blocks" })).rows).toEqual([{ memberId: member(bo), name: null, at: expect.any(String) }]);
    expect(await read(ana, { view: "relation", memberId })).toMatchObject({ blocked: false });
    expect(await send(ana, { kind: "mute", memberId })).toMatchObject({ outcome: "done" });
    expect(await send(ana, { kind: "block", memberId })).toMatchObject({ outcome: "done" });
    // A name here would rule out that they blocked her first, and so say who it is.
    for (const view of ["blocks", "mutes"] as const) expect((await read(ana, { view })).rows[0]).toMatchObject({ memberId, name: null });
    expect(await send(ana, person("unblock", bo))).toMatchObject({ outcome: "done" });
    expect(safety.sees(bo, post)).toBe(false);
    await send(ana, { kind: "unblock", memberId });
    expect(safety.sees(bo, post)).toBe(true);
  });

  it.each(["block", "mute"] as const)("keeps the name as it was at the %s, and none for a person who is hidden, withdrew or left", async (kind) => {
    const profile = (accountId: string) => ({ kind: "member_profile" as const, id: member(accountId) });
    await send(ana, reporting(profile(mod2)));
    await decide(mod, { action: "hide", rule: "impersonation" }, profile(mod2));
    safety.profiles.get(member(cy))!.consentWithdrawn = true;
    safety.profiles.get(member(mod))!.closed = true;
    for (const other of [bo, cy, mod, mod2]) await send(ana, person(kind, other));
    safety.profiles.get(member(bo))!.displayName = "Changed";
    const { rows } = await read(ana, { view: `${kind}s` });
    expect(rows.map((row) => [row.memberId, row.name])).toEqual([
      [member(mod2), null], [member(mod), null], [member(cy), null], [member(bo), { handle: "person_1", displayName: "Person 1" }],
    ]);
    // Later too, for as long as it lasts.
    const names = async () => (await read(ana, { view: `${kind}s` })).rows.map((row) => row.name?.displayName ?? null);
    safety.profiles.get(member(bo))!.consentWithdrawn = true;
    expect(await names()).toEqual([null, null, null, null]);
    safety.profiles.get(member(bo))!.consentWithdrawn = false;
    expect(await names()).toEqual([null, null, null, "Person 1"]);
  });

  it.each(["block", "mute"] as const)("reads no name with a %s that the person's page would not have shown", async (kind) => {
    safety.profiles.get(member(bo))!.audience = "only_me";
    expect(await send(ana, person(kind, bo))).toMatchObject({ outcome: "done" });
    safety.profiles.get(member(ana))!.ageConfirmed = false;
    expect(await send(ana, person(kind, cy))).toMatchObject({ outcome: "done" });
    expect((await read(ana, { view: `${kind}s` })).rows.map((row) => row.name)).toEqual([null, null]);
  });

  it("asks who is looking, whether the writer withdrew, and whose name is on it", async () => {
    const page = safety.put({ kind: "post", id: uuid(704), writer: member(ana), text: "From the page", asPage: { pageId: uuid(720), name: "Example Estate" }, team: [ana] });
    const forFollowers = safety.put({ ...page, id: uuid(707), audience: "followers" });
    const close = safety.put({ kind: "post", id: uuid(705), writer: member(ana), text: "For followers", audience: "followers" });
    safety.follows.set(following(bo, ana), "waiting");
    expect([null, uuid(9), bo].map((viewer) => safety.sees(viewer, post))).toEqual([false, false, true]);
    expect(safety.sees(bo, close)).toBe(false);
    safety.follows.set(following(bo, ana), "accepted");
    // A follow of the writer is no follow of the page.
    expect([safety.sees(bo, close), safety.sees(bo, forFollowers)]).toEqual([true, false]);
    safety.profiles.get(member(bo))!.ageConfirmed = false;
    expect(safety.sees(bo, post)).toBe(false);
    await send(ana, person("block", cy));
    safety.profiles.get(member(ana))!.consentWithdrawn = true;
    // The page's post stays: closing it would tell who wrote it.
    expect([cy, mod].map((viewer) => [safety.sees(viewer, post), safety.sees(viewer, page)])).toEqual([[false, true], [false, true]]);
  });

  it("follows a profile and not the person, so a new one opens nothing of the old one, and a block ends both", async () => {
    const old = safety.put({ kind: "post", id: uuid(708), writer: member(ana), text: "Before", audience: "followers" });
    safety.profiles.get(member(ana))!.closed = true;
    const { memberId } = safety.join({ accountId: ana, memberId: uuid(901), handle: "new_name", displayName: "New" });
    const recent = safety.put({ kind: "post", id: uuid(709), writer: memberId, text: "After", audience: "followers" });
    safety.follows.set(`${member(bo)} ${memberId}`, "accepted");
    expect([old, recent].map((item) => safety.sees(bo, item))).toEqual([false, true]);
    // Under the old id too.
    await send(bo, person("block", ana));
    expect(safety.follows.size).toBe(0);
  });

  it("keeps no follow for a follower who closed the profile and joins again", () => {
    const close = safety.put({ kind: "post", id: uuid(708), writer: member(ana), text: "For followers", audience: "followers" });
    safety.follows.set(following(bo, ana), "accepted");
    safety.profiles.get(member(bo))!.closed = true;
    safety.join({ accountId: bo, memberId: uuid(902), handle: "new_name", displayName: "New" });
    expect(safety.sees(bo, close)).toBe(false);
  });

  it("lets nobody but the writer into a chat, a map, a tasting note or an enquiry unless told who else", async () => {
    for (const kind of ["storage_unit", "message", "event_note", "listing_enquiry"] as const) {
      const item = safety.put({ kind, id: uuid(750), writer: member(ana), text: "Private", audience: "everyone" });
      expect([ana, bo, null].map((viewer) => safety.sees(viewer, item))).toEqual([true, false, false]);
    }
    const map = safety.put({ kind: "storage_unit", id: uuid(751), writer: member(ana), text: "Private", audience: "everyone", insiders: [bo] });
    const message = safety.put({ kind: "message", id: uuid(752), writer: member(ana), text: "Private", insiders: [bo] });
    expect([map, message].map((item) => [ana, bo, cy].map((viewer) => safety.sees(viewer, item)))).toEqual([[true, false, false], [true, true, false]]);
    // Whoever last changed a private club may have left it since.
    const club = safety.put({ kind: "club", id: uuid(754), writer: member(ana), text: "Private", insiders: [bo] });
    expect([ana, bo, cy].map((viewer) => safety.sees(viewer, club))).toEqual([false, true, false]);
    expect(await send(ana, reporting({ kind: "club", id: club.id }))).toBe("SAFETY_NOT_FOUND");
    // Also when it is made from an item of an open kind, and before its writer has joined.
    const copied = safety.put({ ...safety.find(post)!, kind: "message", id: uuid(753), writer: uuid(903) });
    safety.join({ accountId: uuid(6), memberId: uuid(903), handle: "later", displayName: "Later" });
    expect([uuid(6), bo].map((viewer) => safety.sees(viewer, copied))).toEqual([true, false]);
  });

  it("pages without losing or repeating a row while rows come and go", async () => {
    for (let n = 0; n < 120; n += 1) {
      safety.join({ accountId: uuid(2000 + n), memberId: uuid(3000 + n), handle: `h${n}`, displayName: `N${n}` });
      await send(ana, { kind: "block", memberId: uuid(3000 + n) });
    }
    const first = await read(ana, { view: "blocks" });
    await send(ana, person("block", bo));
    await send(ana, { kind: "unblock", memberId: first.rows[49].memberId });
    const second = await read(ana, { view: "blocks", after: first.next! });
    const third = await read(ana, { view: "blocks", after: second.next! });
    const seen = [...first.rows, ...second.rows, ...third.rows].map((row) => row.memberId);
    expect(seen).toEqual(Array.from({ length: 120 }, (_, n) => uuid(3119 - n)));
    expect(third.next).toBeNull();
  });
});

describe("requests", () => {
  it("answers a repeated request with the first answer, whatever changed since", async () => {
    const key = uuid(50);
    const first = await send(ana, person("block", bo), key);
    await send(ana, person("unblock", bo));
    expect(await send(ana, person("block", bo), key)).toEqual({ ...(first as SafetyResult), replayed: true });
    expect((await read(ana, { view: "blocks" })).rows).toEqual([]);
    expect(await send(ana, person("block", cy), key)).toBe("SAFETY_KEY_CONFLICT");
    // The key is the person's own.
    expect(await send(cy, person("block", bo), key)).toMatchObject({ replayed: false });
  });

  it("refuses a visitor, another account's page, a person who has not joined, and an account that is off", async () => {
    const run = async (accountId: string | null, sent: unknown) => {
      const answer = await safety.as(accountId).run(sent as SafetyRequest);
      return answer.ok ? null : answer.refusal;
    };
    expect(await run(null, request(ana, reporting()))).toBe("SETUP_AUTH_REQUIRED");
    expect(await run(bo, request(ana, reporting()))).toBe("ACCOUNT_CHANGED");
    expect(await run(uuid(9), request(uuid(9), reporting()))).toBe("PEOPLE_NOT_JOINED");
    expect(await run(bo, { ...request(bo, reporting()), actorId: ana })).toBe("SAFETY_REQUEST_INVALID");
    safety.profiles.get(member(bo))!.disabled = true;
    expect(await run(bo, request(bo, reporting()))).toBe("SETUP_ACTOR_DISABLED");
    expect(await refusalOf(null, { view: "blocks" })).toBe("SETUP_AUTH_REQUIRED");
    expect(await refusalOf(uuid(9), { view: "standing" })).toBe("PEOPLE_NOT_JOINED");
  });

  it("hands out copies, so changing an answer changes nothing here", async () => {
    safety.put({ kind: "post", id: uuid(706), writer: member(ana), text: "Photo", photoIds: [uuid(750)] });
    const item = { kind: "post" as const, id: uuid(706) };
    await send(bo, reporting(item));
    (await read(mod, { view: "case", item })).copies[0].photoIds.length = 0;
    expect((await read(mod, { view: "case", item })).copies[0].photoIds).toEqual([uuid(750)]);
  });
});

describe("reports", () => {
  it("keeps the words that were reported after an edit and a delete", async () => {
    await send(bo, reporting());
    edit("Worse words");
    await send(cy, reporting());
    Object.assign(safety.find(post)!, { text: "", photoIds: [], deleted: true });
    const found = await read(mod, { view: "case", item: post });
    expect(found.copies.map((copy) => copy.text)).toEqual(["First words", "Worse words"]);
    expect(found).toMatchObject({ itemState: "deleted", openReports: 2, actions: ["dismiss", "warn", "suspend"] });
  });

  it("copies the photos, and takes a change of photos for a new version", async () => {
    const item = safety.find(post)!;
    for (const photo of [750, 751]) {
      item.photoIds = [uuid(photo)];
      expect(await send(bo, reporting())).toMatchObject({ outcome: "done" });
    }
    expect((await read(mod, { view: "case", item: post })).copies.map((copy) => copy.photoIds)).toEqual([[uuid(750)], [uuid(751)]]);
  });

  it("shows the twenty versions reported last, the words that are up now among them", async () => {
    for (let n = 0; n <= 20; n += 1) {
      time += DAY;
      edit(`Version ${n}`);
      await send(bo, reporting());
      await decide(mod, { action: "dismiss" });
    }
    edit("Version 0");
    await send(cy, reporting());
    const { copies, lastAt } = await read(mod, { view: "case", item: post });
    expect(copies.map((copy) => copy.text)).toEqual([...Array.from({ length: 19 }, (_, n) => `Version ${n + 2}`), "Version 0"]);
    expect(copies[19].at).toBe(lastAt);
  });

  it("takes one waiting report per version, and three per item", async () => {
    const first = await send(bo, reporting());
    expect(await send(bo, reporting())).toMatchObject({ outcome: "unchanged", reportId: (first as { reportId: string }).reportId });
    edit("Two");
    expect(await send(bo, reporting())).toMatchObject({ outcome: "done" });
    edit("Three");
    const third = await send(bo, reporting());
    expect(third).toMatchObject({ outcome: "done" });
    edit("Four");
    expect(await send(bo, reporting())).toMatchObject({ outcome: "unchanged", reportId: (third as { reportId: string }).reportId });
    await decide(mod, { action: "dismiss" });
    expect(await send(bo, reporting())).toMatchObject({ outcome: "done" });
  });

  it("works after a block in either direction, from a suspended person, and for a stranger's private name", async () => {
    safety.put({ kind: "post", id: uuid(701), writer: member(ana), text: "For followers", audience: "followers" });
    await send(ana, person("block", bo));
    expect(await send(bo, reporting({ kind: "post", id: uuid(701) }))).toMatchObject({ outcome: "done" });
    safety.profiles.get(member(ana))!.audience = "only_me";
    expect(await send(cy, reporting({ kind: "member_profile", id: member(ana) }))).toMatchObject({ outcome: "done" });
    await send(ana, reporting({ kind: "member_profile", id: member(bo) }));
    await decide(mod, { action: "suspend", rule: "hate", days: null }, { kind: "member_profile", id: member(bo) });
    expect(await send(bo, reporting())).toMatchObject({ outcome: "done" });
  });

  it("refuses one's own item, a private one, a missing one, and a person without a current age answer", async () => {
    safety.put({ kind: "post", id: uuid(702), writer: member(ana), text: "Mine", audience: "only_me" });
    expect(await send(ana, reporting())).toBe("SAFETY_SELF");
    expect(await send(bo, reporting({ kind: "post", id: uuid(702) }))).toBe("SAFETY_NOT_FOUND");
    expect(await send(bo, reporting({ kind: "post", id: uuid(999) }))).toBe("SAFETY_NOT_FOUND");
    safety.profiles.get(member(bo))!.ageConfirmed = false;
    expect(await send(bo, reporting())).toBe("PEOPLE_AGE_NEEDED");
    expect(await send(bo, person("block", ana))).toMatchObject({ outcome: "done" });
  });

  it("lets nobody report what is said in a chat they are not in, and looks past a block for those who are", async () => {
    const item = { kind: "message" as const, id: uuid(740) };
    safety.put({ ...item, writer: member(ana), text: "In the chat", insiders: [ana, bo] });
    expect([bo, cy, null].map((viewer) => safety.sees(viewer, item))).toEqual([true, false, false]);
    expect(await send(cy, reporting(item))).toBe("SAFETY_NOT_FOUND");
    await send(ana, person("block", bo));
    expect(safety.sees(bo, item)).toBe(false);
    expect(await send(bo, reporting(item))).toMatchObject({ outcome: "done" });
  });

  it("allows twenty an hour, hides nothing by itself, and refuses the next until the hour has passed", async () => {
    for (let n = 0; n <= 20; n += 1) {
      const item = { kind: "comment" as const, id: uuid(800 + n) };
      safety.put({ ...item, writer: member(ana), text: "Words" });
      expect(await send(bo, reporting(item))).toEqual(n < 20 ? expect.objectContaining({ outcome: "done" }) : "SAFETY_SLOW_DOWN");
      // A second tap on the same thing uses nothing.
      if (n === 0) expect(await send(bo, reporting(item))).toMatchObject({ outcome: "unchanged" });
      expect(safety.sees(cy, item)).toBe(true);
    }
    // A second tap is still answered, and another person has their own twenty.
    expect(await send(bo, reporting({ kind: "comment", id: uuid(800) }))).toMatchObject({ outcome: "unchanged" });
    expect(await send(cy, reporting())).toMatchObject({ outcome: "done" });
    time += DAY / 24 - 1;
    expect(await send(bo, reporting())).toBe("SAFETY_SLOW_DOWN");
    time += 2;
    expect(await send(bo, reporting())).toMatchObject({ outcome: "done" });
  });

  it("allows a moderator 120, because what nobody reported is hidden by way of their own report, and a suspended one no more than anybody", async () => {
    const comment = (n: number) => {
      const item = { kind: "comment" as const, id: uuid(1000 + n) };
      safety.put({ ...item, writer: member(ana), text: "Words" });
      return reporting(item);
    };
    for (let n = 0; n <= 120; n += 1) expect(await send(mod, comment(n))).toEqual(n < 120 ? expect.objectContaining({ outcome: "done" }) : "SAFETY_SLOW_DOWN");
    // Each counts by itself, so what they reported as a moderator takes nothing from what everybody has.
    const theirs = { kind: "comment" as const, id: uuid(999) };
    safety.put({ ...theirs, writer: member(mod), text: "Words" });
    await send(bo, reporting(theirs));
    await decide(mod2, { action: "suspend", rule: "spam", days: null }, theirs);
    for (let n = 200; n <= 220; n += 1) expect(await send(mod, comment(n))).toEqual(n < 220 ? expect.objectContaining({ outcome: "done" }) : "SAFETY_SLOW_DOWN");
  });
});

describe("decisions", () => {
  beforeEach(() => send(bo, reporting(post, "He writes this every day.")));

  it("hides an item from everyone, tells both sides no more than they may know, and gives it back", async () => {
    await decide(mod, { action: "hide", rule: "harassment" });
    for (const reader of [ana, bo, cy, mod, null]) expect(safety.sees(reader, post)).toBe(false);
    expect((await read(bo, { view: "reports" })).rows).toMatchObject([{ outcome: "acted", kind: "post" }]);
    const notices = await read(ana, { view: "notices" });
    expect(notices.rows).toMatchObject([{ action: "hide", rule: "harassment", kind: "post" }]);
    expect(JSON.stringify(notices)).not.toMatch(/every day|judged/);
    expect((await read(cy, { view: "notices" })).rows).toEqual([]);
    await decide(mod2, { action: "restore" });
    expect(safety.sees(cy, post)).toBe(true);
    expect((await read(bo, { view: "reports" })).rows).toMatchObject([{ outcome: "reversed" }]);
  });

  it("says nothing to the writer about a dismissed report", async () => {
    await decide(mod, { action: "dismiss" });
    expect((await read(ana, { view: "notices" })).rows).toEqual([]);
    expect((await read(bo, { view: "reports" })).rows).toMatchObject([{ outcome: "not_acted" }]);
  });

  it("refuses a decision on a case that changed, and leaves a report nobody had seen open", async () => {
    const { seen } = await read(mod, { view: "case", item: post });
    await send(cy, reporting());
    const hide = { kind: "decide" as const, item: post, decision: { action: "hide" as const, rule: "hate" as const }, note: "Hate.", seen };
    expect(await send(mod, hide)).toMatchObject({ action: "hide" });
    expect(await send(mod2, hide)).toBe("SAFETY_CASE_CHANGED");
    expect(await read(mod2, { view: "case", item: post })).toMatchObject({ openReports: 1, actions: ["dismiss", "restore", "warn", "suspend"] });
    expect((await read(cy, { view: "reports" })).rows).toMatchObject([{ outcome: "waiting" }]);
    await decide(mod2, { action: "restore" });
    expect((await read(cy, { view: "reports" })).rows).toMatchObject([{ outcome: "waiting" }]);
    await decide(mod2, { action: "dismiss" });
    await decide(mod2, { action: "hide", rule: "hate" });
    // Dismissed, but the item is hidden: the person is told that something was done.
    expect((await read(cy, { view: "reports" })).rows).toMatchObject([{ outcome: "acted" }]);
    expect(await decide(mod, { action: "dismiss" })).toBe("SAFETY_ACTION_UNAVAILABLE");
  });

  it("never lets a short suspension cut a longer one, and ends them all with one lift", async () => {
    const profile = { kind: "member_profile" as const, id: member(ana) };
    await send(bo, reporting(profile));
    const stale = await read(mod2, { view: "case", item: profile });
    await decide(mod, { action: "suspend", rule: "threat", days: null });
    const short = { action: "suspend" as const, rule: "spam" as const, days: 1 as const };
    expect(await send(mod2, { kind: "decide", item: profile, decision: short, note: "Spam.", seen: stale.seen })).toBe("SAFETY_CASE_CHANGED");
    await decide(mod2, short, profile);
    expect((await read(mod, { view: "case", item: post })).suspensions).toHaveLength(2);
    time += 2 * DAY;
    expect(await read(ana, { view: "standing" })).toMatchObject({ suspension: { rule: "threat", until: null } });
    await decide(mod2, short, profile);
    expect((await read(mod, { view: "case", item: post })).suspensions).toHaveLength(2);
    await decide(mod, { action: "lift" });
    expect(await read(ana, { view: "standing" })).toMatchObject({ suspension: null });
  });

  it("tells the person who reported that a suspension was lifted in another case, and leaves open reports open", async () => {
    const comment = { kind: "comment" as const, id: uuid(731) };
    safety.put({ ...comment, writer: member(ana), text: "Another" });
    await decide(mod, { action: "suspend", rule: "hate", days: null });
    await send(bo, reporting(comment));
    await decide(mod2, { action: "lift" }, comment);
    expect((await read(bo, { view: "reports" })).rows).toMatchObject([{ kind: "comment", outcome: "waiting" }, { kind: "post", outcome: "reversed" }]);
  });

  it("never tells of a lift to whoever reported something that readers see without its writer's name", async () => {
    const price = { kind: "wine_price" as const, id: uuid(732) }, pages = { kind: "post" as const, id: uuid(733) };
    safety.put({ ...price, writer: member(ana), text: "EUR 12" });
    safety.put({ ...pages, writer: member(ana), text: "Ours", asPage: { pageId: uuid(734), name: "Example Estate" } });
    for (const item of [post, price, pages]) {
      await send(bo, reporting(item));
      await decide(mod, { action: "suspend", rule: "spam", days: null }, item);
    }
    await decide(mod, { action: "lift" });
    const { rows } = await read(bo, { view: "reports" });
    expect(rows.map(({ outcome }) => outcome).sort()).toEqual(["acted", "acted", "reversed"]);
    expect(rows.find(({ kind }) => kind === "wine_price")?.outcome).toBe("acted");
  });

  it("ends a suspension when its time has passed, and still counts it as acted on", async () => {
    await decide(mod, { action: "suspend", rule: "spam", days: 7 });
    expect(await read(ana, { view: "standing" })).toMatchObject({ suspension: { rule: "spam" } });
    time += 7 * DAY + 1;
    expect(await read(ana, { view: "standing" })).toEqual({ moderator: false, suspension: null });
    // A later suspension and its lift don't take this one back.
    await send(bo, reporting());
    await decide(mod, { action: "suspend", rule: "spam", days: null });
    await decide(mod, { action: "lift" });
    expect((await read(bo, { view: "reports" })).rows).toMatchObject([{ outcome: "reversed" }, { outcome: "acted" }]);
  });

  it("keeps a suspension through a closed profile and a new one", async () => {
    await decide(mod, { action: "suspend", rule: "hate", days: null });
    safety.profiles.get(member(ana))!.closed = true;
    safety.join({ accountId: ana, memberId: uuid(901), handle: "back", displayName: "Back" });
    expect(await read(ana, { view: "standing" })).toMatchObject({ suspension: { rule: "hate" } });
    const found = await read(mod, { view: "case", item: post });
    expect(found.about).toBeNull();
    expect(JSON.stringify(found)).not.toContain(uuid(901));
  });

  it("never tells of a lift to whoever reported what is left of a closed profile, because that would say who it is now", async () => {
    const note = { kind: "event_note" as const, id: uuid(735) }, now = { kind: "member_profile" as const, id: uuid(901) };
    safety.put({ ...note, writer: member(ana), text: "Plums", insiders: [bo] });
    safety.profiles.get(member(ana))!.closed = true;
    safety.join({ accountId: ana, memberId: uuid(901), handle: "back", displayName: "Back" });
    for (const item of [note, now]) {
      await send(bo, reporting(item));
      await decide(mod, { action: "suspend", rule: "spam", days: null }, item);
    }
    await decide(mod, { action: "lift" }, now);
    const { rows } = await read(bo, { view: "reports" });
    expect(Object.fromEntries(rows.map(({ kind, outcome }) => [kind, outcome]))).toMatchObject({ event_note: "acted", member_profile: "reversed" });
  });

  it("still tells of a lift from before the writer left", async () => {
    await send(bo, reporting());
    await decide(mod, { action: "suspend", rule: "spam", days: null });
    await decide(mod, { action: "lift" });
    Object.assign(safety.profiles.get(member(ana))!, { closed: true, closedAt: "2030-01-01T00:00:00.000000Z" });
    expect((await read(bo, { view: "reports" })).rows).toMatchObject([{ outcome: "reversed" }]);
  });

  it("names the moderator as they were then, and nobody once that profile is closed", async () => {
    await decide(mod, { action: "warn", rule: "harassment" });
    const by = async () => (await read(mod2, { view: "case", item: post })).decisions[0].by;
    expect(await by()).toMatchObject({ memberId: member(mod) });
    safety.profiles.get(member(mod))!.closed = true;
    safety.join({ accountId: mod, memberId: uuid(902), handle: "back", displayName: "Back" });
    expect(await by()).toBeNull();
  });

  it("offers nothing against a person whose account is deleted", async () => {
    Object.assign(safety.profiles.get(member(ana))!, { closed: true, disabled: true });
    expect((await read(mod, { view: "case", item: post })).actions).toEqual(["dismiss", "hide"]);
  });

  it("never blames one person for a shared page", async () => {
    const page = { kind: "wine_page" as const, id: uuid(710) };
    safety.put({ ...page, writer: member(ana), text: "A slur" });
    await send(ana, person("block", bo));
    expect(safety.sees(bo, page)).toBe(true);
    await send(bo, reporting(page));
    expect(await read(mod, { view: "case", item: page })).toMatchObject({ about: null, actions: ["dismiss", "hide"] });
    await decide(mod, { action: "hide", rule: "hate" }, page);
    expect((await read(ana, { view: "notices" })).rows).toEqual([]);
  });
});

describe("the desk", () => {
  const open = { view: "desk", state: "open" } as const;

  it("opens for a working moderator only", async () => {
    await send(bo, reporting());
    expect(await refusalOf(bo, open)).toBe("SAFETY_NOT_MODERATOR");
    expect(await refusalOf(bo, { view: "case", item: post })).toBe("SAFETY_NOT_MODERATOR");
    const dismiss = { kind: "decide" as const, item: post, decision: { action: "dismiss" as const }, note: "Fine.", seen: { reports: 1, decisions: 0, suspensions: 0 } };
    expect(await send(bo, dismiss)).toBe("SAFETY_NOT_MODERATOR");
    safety.profiles.get(member(mod))!.ageConfirmed = false;
    expect([await refusalOf(mod, open), await refusalOf(mod, { view: "case", item: post }), await send(mod, dismiss)]).toEqual(Array(3).fill("PEOPLE_AGE_NEEDED"));
    safety.profiles.get(member(mod))!.ageConfirmed = true;
    await send(bo, reporting({ kind: "member_profile", id: member(mod) }));
    await decide(mod2, { action: "suspend", rule: "hate", days: 1 }, { kind: "member_profile", id: member(mod) });
    expect(await refusalOf(mod, open)).toBe("SAFETY_SUSPENDED");
    expect(await send(mod, dismiss)).toBe("SAFETY_SUSPENDED");
    expect(await send(mod2, { ...dismiss, seen: { ...dismiss.seen, reports: 2 } })).toBe("SAFETY_CASE_CHANGED");
    expect(await send(mod2, dismiss)).toMatchObject({ action: "dismiss" });
  });

  it("hides a case from the moderator it is about, their page's too, as if there were none", async () => {
    const own = { kind: "post" as const, id: uuid(720) }, club = { kind: "club" as const, id: uuid(721) }, page = { kind: "wine_page" as const, id: uuid(722) };
    safety.put({ ...own, writer: member(mod), text: "Mine" });
    safety.put({ ...club, writer: member(ana), text: "Ours", team: [ana, mod] });
    await send(bo, reporting(own));
    await send(bo, reporting(club));
    // The words that were reported were theirs, although someone else has changed the page since.
    safety.put({ ...page, writer: member(mod), text: "A slur" });
    await send(bo, reporting(page));
    safety.find(page)!.writer = member(ana);
    expect((await read(mod, open)).rows).toEqual([]);
    expect((await read(mod2, open)).rows).toHaveLength(3);
    for (const item of [own, club, page, { kind: "post" as const, id: uuid(999) }]) expect(await refusalOf(mod, { view: "case", item })).toBe("SAFETY_NOT_FOUND");
  });

  it("does not open a case for a blocked moderator through their own report, but does through another person's", async () => {
    const page = { kind: "post" as const, id: uuid(723) };
    safety.put({ ...page, writer: member(ana), text: "From the page", asPage: { pageId: uuid(720), name: "Example Estate" }, team: [ana] });
    await send(ana, person("block", mod));
    await send(mod, reporting());
    await send(mod, reporting(page));
    expect((await read(mod, open)).rows).toEqual([]);
    expect(await refusalOf(mod, { view: "case", item: post })).toBe("SAFETY_NOT_FOUND");
    await send(bo, reporting());
    expect((await read(mod, open)).rows).toHaveLength(1);
  });

  it("shows the longest waiting first, moves a decided case, and never names who reported", async () => {
    const other = { kind: "comment" as const, id: uuid(730) };
    safety.put({ ...other, writer: member(cy), text: "Later" });
    await send(bo, reporting(post, "Please look."));
    await send(ana, reporting(other));
    expect((await read(mod, open)).rows.map((row) => row.item)).toEqual([post, other]);
    const found = await read(mod, { view: "case", item: post });
    expect(found.reports.rows).toMatchObject([{ note: "Please look.", open: true }]);
    for (const secret of [bo, member(bo), "person_1"]) expect(JSON.stringify(found)).not.toContain(secret);
    await decide(mod, { action: "warn", rule: "harassment" });
    expect((await read(mod, open)).rows.map((row) => row.item)).toEqual([other]);
    expect((await read(mod, { view: "desk", state: "decided" })).rows.map((row) => row.item)).toEqual([post]);
  });
});
