import { beforeEach, describe, expect, it } from "vitest";

import { MEDIA_MAX_PER_ITEM } from "@/domains/pilot/media/port";

import { FakeClubs } from "./fake";
import {
  CLUB_ASK_AGAIN_DAYS, CLUB_LISTS, CLUB_ORGANISERS_MAX, CLUB_REPORT_DAYS, CLUBS_HOURLY_ALLOWANCES, CLUBS_VIEWS, clubsResultSchema, matchesClubsResult, type ClubAccess, type ClubsAnswer,
  type ClubsCommand, type ClubsQuery, type ClubsRead, type ClubsRequest, type ClubsResult,
} from "./port";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HOUR = 3_600_000;
// Five people: accounts 1 to 5, and the public member id of each.
const [ana, bo, cy, di, eve] = [1, 2, 3, 4, 5].map(uuid);
const member = (accountId: string) => uuid(100 + Number(accountId.slice(-3)));

/** A new one before each test. */
let clubs: FakeClubs, time: number, ids: number;
/** Lets some milliseconds pass. */
const pass = (ms: number) => { time += ms; };

const enter = (accountId: string, n: number) => clubs.join({ accountId, memberId: member(accountId), handle: `person_${n}`, displayName: `Person ${n}` });

const request = (accountId: string, command: ClubsCommand, operationKey = uuid(++ids)): ClubsRequest => ({ version: 1, accountId, operationKey, command });
/** Sends a command and checks that the answer fits the port and proves the request. */
async function send(accountId: string, command: ClubsCommand, operationKey?: string): Promise<ClubsResult | string> {
  const sent = request(accountId, command, operationKey);
  const answer = await clubs.as(accountId).run(sent);
  if (!answer.ok) return answer.refusal;
  expect(matchesClubsResult(sent, clubsResultSchema.parse(answer.value))).toBe(true);
  return answer.value;
}
/** Commands one after another, whatever comes back. */
async function play(...steps: [string, ClubsCommand][]) { for (const [who, command] of steps) await send(who, command); }
/** Reads a view, checks that the answer fits the port, and gives the body or the refusal. */
async function read<Q extends ClubsQuery>(accountId: string | null, query: Q): Promise<ClubsRead<Q["view"]>> {
  const answer: ClubsAnswer<ClubsRead<Q["view"]>> = await clubs.as(accountId).read(query);
  if (!answer.ok) throw new Error(answer.refusal);
  expect(CLUBS_VIEWS[query.view].parse(answer.value)).toEqual(answer.value);
  return answer.value;
}
const refusalOf = async (accountId: string | null, query: ClubsQuery) => { const answer = await clubs.as(accountId).read(query); return answer.ok ? null : answer.refusal; };
const words = (access: ClubAccess, name = "Tuesday Tasters") => ({ name, about: "One region a month.", area: "Porto", access });
async function start(access: ClubAccess, by = ana, name?: string): Promise<string> {
  const started = await send(by, { kind: "start_club", ...words(access, name) });
  if (typeof started === "string") throw new Error(started);
  return started.clubId;
}
const admit = (clubId: string, accountId: string, from: "none" | "asked" = "none") => ({ kind: "admit_person" as const, clubId, memberId: member(accountId), from });
const remove = (clubId: string, accountId: string, from: "asked" | "invited" | "member" | "organiser" = "member") => ({ kind: "remove_person" as const, clubId, memberId: member(accountId), from });
const [join, leave, close] = (["join_club", "leave_club", "close_club"] as const).map((kind) => (clubId: string) => ({ kind, clubId }));
const rewrite = (clubId: string, expectedVersion: number, access: ClubAccess, name?: string) => ({ kind: "save_club" as const, clubId, expectedVersion, ...words(access, name) });
const role = (clubId: string, accountId: string, to: "organiser" | "member") => ({ kind: "set_role" as const, clubId, memberId: member(accountId), role: to });
const place = async (accountId: string, clubId: string) => (await read(accountId, { view: "club", clubId })).me?.place;
const listed = async (reader: string, clubId: string, list: "members" | "asked" | "invited" | "removed" = "members") =>
  (await read(reader, { view: "people", clubId, list })).rows.map(({ person }) => ("memberId" in person ? person.memberId : person.state));
const profile = (who: string) => clubs.members.get(member(who))!;
/** Ana offers the role, and the other person says yes. */
async function promote(clubId: string, who: string) {
  await send(ana, role(clubId, who, "organiser"));
  return send(who, role(clubId, who, "organiser"));
}
/** A club with Ana first, Bo made an organiser after her, and Cy a member. */
async function crowd(access: ClubAccess = "public") {
  const clubId = await start("public");
  for (const who of [bo, cy]) await send(who, join(clubId));
  await promote(clubId, bo);
  clubs.notices = [];
  if (access !== "public") await send(ana, rewrite(clubId, 1, access));
  return clubId;
}

/** One answer to whatever somebody tries with a club that they can't see. */
async function knowsNothing(who: string, clubId: string) {
  for (const list of CLUB_LISTS) expect(await refusalOf(who, { view: "people", clubId, list })).toBe("CLUBS_NOT_FOUND");
  const commands = [join(clubId), close(clubId), admit(clubId, eve), remove(clubId, ana), role(clubId, who, "organiser"), role(clubId, who, "member"), rewrite(clubId, 1, "public")];
  for (const command of commands) expect(await send(who, command)).toBe("CLUBS_NOT_FOUND");
}

beforeEach(() => {
  [time, ids] = [Date.parse("2026-12-26T12:00:00Z"), 10_000];
  clubs = new FakeClubs(() => time, () => uuid(++ids));
  [ana, bo, cy, di, eve].forEach(enter);
});

describe("getting in and out", () => {
  it("joins a public club at once, once, and leaves it", async () => {
    const clubId = await start("public");
    expect(await send(bo, join(clubId))).toMatchObject({ outcome: "done", place: "member" });
    expect(await send(bo, join(clubId))).toMatchObject({ outcome: "unchanged", place: "member" });
    expect(await read(bo, { view: "club", clubId })).toMatchObject({ members: 2, me: { place: "member", can: ["leave"] }, organisers: [{ memberId: member(ana) }] });
    expect(await send(bo, leave(clubId))).toMatchObject({ outcome: "done", place: "none" });
    expect(await send(bo, leave(clubId))).toMatchObject({ outcome: "unchanged", place: "none" });
    expect(await place(bo, clubId)).toBe("none");
  });

  it("asks first where an organiser says yes, and tells each organiser and the person let in", async () => {
    const clubId = await crowd("request");
    expect(await send(di, join(clubId))).toMatchObject({ outcome: "done", place: "asked" });
    expect(await send(di, join(clubId))).toMatchObject({ outcome: "unchanged", place: "asked" });
    expect(await listed(ana, clubId)).not.toContain(member(di));
    expect(await send(cy, admit(clubId, di))).toBe("CLUBS_NOT_ORGANISER");
    expect(clubs.notices).toEqual([ana, bo].map((to) => ({ to: member(to), by: member(di), kind: "club_asked", clubId })));
    expect((await read(bo, { view: "mine" })).rows).toMatchObject([{ waiting: 1 }]);
    expect((await read(cy, { view: "mine" })).rows).toMatchObject([{ waiting: null }]);
    expect(await send(bo, admit(clubId, di, "asked"))).toMatchObject({ outcome: "done", place: "member" });
    // Nobody waits any more, so only the good news is left.
    expect(clubs.notices).toEqual([{ to: member(di), by: null, kind: "club_let_in", clubId }]);
    // In order of member id, whoever took the role first.
    const other = await start("public", eve);
    await play([ana, join(other)], [eve, role(other, ana, "organiser")], [ana, role(other, ana, "organiser")], [eve, rewrite(other, 1, "request")], [cy, join(other)]);
    expect(clubs.notices.slice(1).map(({ to }) => to)).toEqual([ana, eve].map(member));
  });

  it("invites into a private club, which nobody else can find", async () => {
    const clubId = await start("private");
    expect(await send(bo, join(clubId))).toBe("CLUBS_NOT_FOUND");
    expect(await send(ana, admit(clubId, bo))).toMatchObject({ outcome: "done", place: "invited" });
    expect(clubs.notices).toEqual([{ to: member(bo), by: member(ana), kind: "club_invited", clubId }]);
    expect(await read(bo, { view: "club", clubId })).toMatchObject({ me: { place: "invited", can: ["join", "leave"] } });
    expect((await read(bo, { view: "mine" })).rows).toMatchObject([{ clubId, place: "invited" }]);
    expect(await refusalOf(bo, { view: "people", clubId, list: "members" })).toBe("CLUBS_NOT_MEMBER");
    for (const other of [cy, null]) expect(await refusalOf(other, { view: "club", clubId })).toBe("CLUBS_NOT_FOUND");
    await knowsNothing(cy, clubId);
    // Nor does the list for everyone name it to those who are in it.
    for (const who of [cy, ana]) expect((await read(who, { view: "clubs" })).rows).toEqual([]);
    expect(await send(bo, join(clubId))).toMatchObject({ place: "member" });
    expect(await listed(bo, clubId)).toEqual([member(ana), member(bo)]);
    expect(clubs.notices).toEqual([]);
  });

  it("invites again after a no, and tells the person only once a week", async () => {
    const clubId = await start("private");
    const invited = async () => {
      expect(await send(ana, admit(clubId, bo))).toMatchObject({ outcome: "done", place: "invited" });
      return clubs.notices.length;
    };
    expect(await invited()).toBe(1);
    // An invite that an organiser took back is no no.
    await send(ana, remove(clubId, bo, "invited"));
    expect(await invited()).toBe(1);
    await send(bo, leave(clubId));
    expect([await invited(), (await read(bo, { view: "mine" })).rows.length]).toEqual([0, 1]);
    await send(ana, remove(clubId, bo, "invited"));
    pass(CLUB_ASK_AGAIN_DAYS * 24 * HOUR + 1000);
    expect(await invited()).toBe(1);
  });

  it("offers the role again after a no, and tells the person only once a week", async () => {
    const clubId = await crowd();
    const offered = async () => {
      expect(await send(ana, role(clubId, cy, "organiser"))).toMatchObject({ outcome: "done" });
      expect((await read(cy, { view: "club", clubId })).me?.can).toContain("take_role");
      return clubs.notices.length;
    };
    expect(await offered()).toBe(1);
    // An offer that an organiser took back is no no.
    await send(ana, role(clubId, cy, "member"));
    expect(await offered()).toBe(1);
    await send(cy, role(clubId, cy, "member"));
    expect(await offered()).toBe(0);
    await send(ana, role(clubId, cy, "member"));
    pass(CLUB_ASK_AGAIN_DAYS * 24 * HOUR + 1000);
    expect(await offered()).toBe(1);
  });

  it("invites only a person whose page the organiser can open, with one answer for every reason", async () => {
    const clubId = await start("private");
    profile(bo).audience = "only_me";
    profile(cy).consent = "withdrawn";
    clubs.block(di, ana);
    clubs.leaveTerroir(eve);
    for (const who of [bo, cy, di, eve]) expect(await send(ana, admit(clubId, who))).toBe("CLUBS_PERSON_NOT_FOUND");
    expect(await send(ana, { ...admit(clubId, bo), memberId: uuid(999) })).toBe("CLUBS_PERSON_NOT_FOUND");
  });

  it("answers a leave the same for a club that is private, removed the person or never was", async () => {
    const [secret, clubId] = [await start("private"), await crowd()];
    await send(ana, remove(clubId, cy));
    for (const id of [secret, clubId, uuid(999)]) expect(await send(cy, leave(id))).toMatchObject({ outcome: "unchanged", place: "none" });
  });
});

describe("organisers", () => {
  it("keeps a removed person out until an organiser invites them, and never tells them why", async () => {
    const clubId = await crowd();
    expect(await send(bo, remove(clubId, cy))).toMatchObject({ outcome: "done", place: "none" });
    expect(await read(cy, { view: "club", clubId })).toMatchObject({ me: { place: "none", since: null, can: [] } });
    expect(await send(cy, join(clubId))).toBe("CLUBS_UNAVAILABLE");
    expect((await read(cy, { view: "mine" })).rows).toEqual([]);
    expect(await listed(ana, clubId, "removed")).toEqual([member(cy)]);
    expect(await send(ana, admit(clubId, cy))).toMatchObject({ place: "invited" });
    for (const kind of ["join_club", "leave_club", "join_club"] as const) expect(await send(cy, { kind, clubId })).toMatchObject({ outcome: "done" });
  });

  it("lets nobody take a club from the person who let them in", async () => {
    const clubId = await crowd();
    for (const command of [remove(clubId, ana, "organiser"), role(clubId, ana, "member"), close(clubId)]) expect(await send(bo, command)).toBe("CLUBS_UNAVAILABLE");
    const { rows } = await read(bo, { view: "people", clubId, list: "members" });
    expect(rows.map(({ can }) => can)).toEqual([[], ["make_member"], ["make_organiser", "remove"]]);
    expect(await send(ana, role(clubId, bo, "member"))).toMatchObject({ outcome: "done", place: "member" });
    expect(await send(bo, remove(clubId, cy))).toBe("CLUBS_NOT_ORGANISER");
    for (const who of [cy, bo]) await promote(clubId, who);
    expect((await read(di, { view: "club", clubId })).organisers).toMatchObject([ana, cy, bo].map((who) => ({ memberId: member(who) })));
    expect(await send(bo, remove(clubId, cy, "organiser"))).toBe("CLUBS_UNAVAILABLE");
  });

  it("keeps one organiser in an open club, and up to ten", async () => {
    const clubId = await start("public");
    expect(await send(ana, leave(clubId))).toBe("CLUBS_LAST_ORGANISER");
    expect(await send(ana, role(clubId, ana, "member"))).toBe("CLUBS_LAST_ORGANISER");
    for (let n = 1; n <= CLUB_ORGANISERS_MAX; n += 1) {
      const accountId = uuid(20 + n);
      enter(accountId, 20 + n);
      await send(accountId, join(clubId));
      expect(await promote(clubId, accountId)).toEqual(n < CLUB_ORGANISERS_MAX ? expect.objectContaining({ place: "organiser" }) : "CLUBS_UNAVAILABLE");
    }
    expect(await send(ana, role(clubId, uuid(20 + CLUB_ORGANISERS_MAX), "organiser"))).toBe("CLUBS_ORGANISERS_FULL");
    expect(await send(ana, leave(clubId))).toMatchObject({ outcome: "done" });
    expect((await read(uuid(21), { view: "club", clubId })).me?.can).toContain("close");
  });

  it("tells nobody that they were put out, turned down or lost the role", async () => {
    const clubId = await crowd("request");
    await play([di, join(clubId)], [ana, role(clubId, bo, "member")], [ana, remove(clubId, cy)], [ana, remove(clubId, di, "asked")]);
    expect(clubs.notices).toEqual([]);
  });

  it("makes an organiser only of a member", async () => {
    const clubId = await start("request");
    await send(bo, join(clubId));
    for (const who of [bo, cy]) expect(await send(ana, role(clubId, who, "organiser"))).toBe("CLUBS_UNAVAILABLE");
  });

  it("shows the waiting, the invited and the removed to organisers only", async () => {
    const clubId = await crowd("request");
    for (const list of ["asked", "invited", "removed"] as const) {
      expect(await refusalOf(cy, { view: "people", clubId, list })).toBe("CLUBS_NOT_ORGANISER");
      expect(await refusalOf(di, { view: "people", clubId, list })).toBe("CLUBS_NOT_MEMBER");
      expect(await listed(bo, clubId, list)).toEqual([]);
    }
  });
});

describe("blocks", () => {
  it("keeps a blocked person out in the same words as a removed one", async () => {
    const clubId = await crowd();
    clubs.block(bo, di);
    await send(ana, remove(clubId, cy));
    const page = async (who: string) => { const { me, ...rest } = await read(who, { view: "club", clubId }); return { ...rest, me: { ...me, memberId: null } }; };
    expect(await page(di)).toEqual(await page(cy));
    expect(await page(di)).toMatchObject({ organisers: null, me: { place: "none", since: null, can: [] } });
    for (const who of [cy, di]) expect(await send(who, join(clubId))).toBe("CLUBS_UNAVAILABLE");
    clubs.unblock(bo, di);
    expect(await send(di, join(clubId))).toMatchObject({ place: "member" });
  });

  it("lets another organiser invite as if nothing were wrong, and the invite does nothing until the block is gone", async () => {
    const clubId = await crowd("private");
    clubs.block(di, bo);
    expect(await send(ana, admit(clubId, di))).toMatchObject({ outcome: "done", place: "invited" });
    expect(await send(ana, admit(clubId, di))).toMatchObject({ outcome: "unchanged", place: "invited" });
    expect(await listed(ana, clubId, "invited")).toEqual([member(di)]);
    expect(await listed(bo, clubId, "invited")).toEqual([]);
    // Nor when he asks for that one person.
    expect((await Promise.all([ana, bo].map((who) => read(who, { view: "people", clubId, list: "invited", memberId: member(di) })))).map(({ rows }) => rows.length)).toEqual([1, 0]);
    expect([clubs.placeOf(di, clubId).place, clubs.notices, (await read(di, { view: "mine" })).rows]).toEqual(["none", [], []]);
    expect(await refusalOf(di, { view: "club", clubId })).toBe("CLUBS_NOT_FOUND");
    // Another block somewhere else doesn't touch it.
    clubs.block(cy, eve);
    expect(await listed(ana, clubId, "invited")).toEqual([member(di)]);
    clubs.unblock(di, bo);
    expect(await place(di, clubId)).toBe("invited");
    expect(await send(ana, remove(clubId, di, "invited"))).toMatchObject({ outcome: "done", place: "none" });
  });

  it("answers an organiser as if a person they have a block with weren't there, and keeps that person's invite", async () => {
    const clubId = await crowd("private");
    clubs.block(di, bo);
    const answers = async () => [await send(bo, admit(clubId, di)), await send(bo, admit(clubId, di, "asked")), await send(bo, role(clubId, di, "organiser")),
      ...await Promise.all((["asked", "invited", "member"] as const).map(async (from) => {
        const answer = await send(bo, remove(clubId, di, from));
        return typeof answer === "string" ? answer : { ...answer, operationKey: null };
      }))];
    const before = await answers();
    expect(before.slice(0, 3)).toEqual(["CLUBS_PERSON_NOT_FOUND", "CLUBS_PERSON_MOVED", "CLUBS_UNAVAILABLE"]);
    await send(ana, admit(clubId, di));
    expect(await answers()).toEqual(before);
    expect(await listed(ana, clubId, "invited")).toEqual([member(di)]);
  });

  it("ends a request and an invite too", async () => {
    const clubId = await crowd("request");
    await play([di, join(clubId)], [ana, admit(clubId, eve)]);
    for (const [by, of] of [[di, bo], [ana, eve]]) clubs.block(by, of);
    expect([await listed(ana, clubId, "asked"), await listed(bo, clubId, "invited")]).toEqual([[], []]);
    expect((await read(eve, { view: "mine" })).rows).toEqual([]);
  });

  it("ends the place of a suspended organiser who makes it, while another one could run the club", async () => {
    for (const of of [bo, cy]) {
      const clubId = await crowd();
      profile(ana).suspended = true;
      clubs.block(ana, of);
      expect([ana, bo, cy].map((who) => clubs.placeOf(who, clubId).place)).toEqual(["none", "organiser", "member"]);
      expect(await send(ana, close(clubId))).toBe("CLUBS_NOT_ORGANISER");
      clubs.unblock(ana, of);
      profile(ana).suspended = false;
    }
    // Nobody could run the club while the other organiser's account is turned off.
    const kept = await crowd(), [page, later] = [ana, bo].map((who) => profile(who));
    [page.suspended, later.disabled] = [true, true];
    clubs.block(ana, cy);
    expect([ana, bo, cy].map((who) => clubs.placeOf(who, kept).place)).toEqual(["organiser", "organiser", "none"]);
    clubs.unblock(ana, cy);
    [page.suspended, later.disabled] = [false, false];
    const alone = await start("public"), other = await crowd("request");
    for (const clubId of [alone, other]) await send(di, join(clubId));
    profile(ana).suspended = true;
    // Not where only they run the club, nor for somebody who only asked: a suspended organiser may say no.
    clubs.block(ana, di);
    for (const clubId of [alone, other]) expect([ana, di].map((who) => clubs.placeOf(who, clubId).place)).toEqual(["organiser", "none"]);
    // Nobody takes a club from a suspended founder by blocking them.
    clubs.block(bo, ana); clubs.unblock(bo, ana);
    expect([ana, bo].map((who) => clubs.placeOf(who, other).place)).toEqual(["organiser", "none"]);
  });

  it("leaves two ordinary members in, out of each other's lists, and makes neither an organiser", async () => {
    const clubId = await crowd();
    await send(di, join(clubId));
    clubs.block(cy, di);
    expect(await listed(cy, clubId)).toEqual([ana, bo, cy].map(member));
    expect(await listed(di, clubId)).toEqual([ana, bo, di].map(member));
    expect(await listed(ana, clubId)).toEqual([ana, bo, cy, di].map(member));
    expect((await read(cy, { view: "club", clubId })).members).toBe(4);
    // Ana's offer goes through as for anybody. Only the person who says yes learns that it can't be done.
    for (const who of [cy, di]) {
      expect(await send(ana, role(clubId, who, "organiser"))).toMatchObject({ outcome: "done", place: "member" });
      expect(await send(who, role(clubId, who, "organiser"))).toBe("CLUBS_UNAVAILABLE");
    }
  });
});

describe("removals, also from a list that is out of date", () => {
  it.each([
    ["is taken back", (clubId: string) => send(ana, remove(clubId, cy, "invited"))],
    ["is turned down", (clubId: string) => send(cy, leave(clubId))],
    ["ends with a block that is undone", async () => { clubs.block(cy, ana); clubs.unblock(cy, ana); }],
  ])("still stands when the invite %s", async (_how, end) => {
    const clubId = await crowd();
    await play([ana, remove(clubId, cy)], [bo, admit(clubId, cy)]);
    expect([await listed(ana, clubId, "removed"), await listed(ana, clubId, "invited")]).toEqual([[], [member(cy)]]);
    await end(clubId);
    expect(clubs.placeOf(cy, clubId).place).toBe("removed");
    expect(await listed(ana, clubId, "removed")).toEqual([member(cy)]);
    expect(await send(cy, join(clubId))).toBe("CLUBS_UNAVAILABLE");
  });

  it("lets a slip be put right for somebody whose page is closed, without their new name", async () => {
    const clubId = await start("request"), page = profile(bo);
    const people = async (list: "asked" | "invited" | "removed" | "members") => (await read(ana, { view: "people", clubId, list })).rows.map(({ person }) => person);
    const hidden = { state: "hidden", memberId: member(bo) };
    await send(bo, join(clubId));
    page.audience = "only_me";
    // Asking tells the organisers who asks.
    expect(await people("asked")).toMatchObject([{ state: "member", displayName: "Person 1" }]);
    await send(ana, remove(clubId, bo, "asked"));
    page.displayName = "A new name";
    expect(await people("removed")).toEqual([hidden]);
    expect(await send(ana, admit(clubId, bo))).toMatchObject({ outcome: "done", place: "invited" });
    expect([await people("removed"), await people("invited")]).toEqual([[], [hidden]]);
    // Only in the club that knew them.
    expect(await send(ana, admit(await start("request"), bo))).toBe("CLUBS_PERSON_NOT_FOUND");
    await send(bo, join(clubId));
    expect(await people("members")).toMatchObject([{}, { displayName: "A new name" }]);
  });

  it.each([["left", (clubId: string) => send(cy, leave(clubId))], ["was put out by a block", async () => { clubs.block(ana, cy); clubs.unblock(ana, cy); }]])("lists nobody who %s before the removal, and gives no way to them while their page is closed", async (_, end) => {
    const clubId = await crowd("private"), page = profile(cy), { audience } = page;
    await end(clubId);
    page.audience = "only_me";
    expect(await send(ana, remove(clubId, cy))).toMatchObject({ outcome: "unchanged", place: "none" });
    expect(await listed(ana, clubId, "removed")).toEqual([]);
    expect(await send(ana, admit(clubId, cy))).toBe("CLUBS_PERSON_NOT_FOUND");
    expect(clubs.notices).toEqual([]);
    // Once the page is open again, so is the way back in.
    page.audience = audience;
    expect((await read(ana, { view: "people", clubId, list: "removed", memberId: member(cy) })).rows).toEqual([]);
    expect(await send(ana, admit(clubId, cy))).toMatchObject({ outcome: "done", place: "invited" });
  });

  it("lists nobody who is blocked, closed, turned off or withdrew consent", async () => {
    const clubId = await crowd(), page = profile(cy);
    await send(ana, remove(clubId, cy));
    for (const change of [{ disabled: true }, { consent: "withdrawn" as const }]) {
      const before = { ...page };
      Object.assign(page, change);
      expect(await listed(ana, clubId, "removed")).toEqual([]);
      Object.assign(page, before);
    }
    clubs.block(cy, ana);
    expect([await listed(ana, clubId, "removed"), await listed(bo, clubId, "removed")]).toEqual([[], [member(cy)]]);
    clubs.leaveTerroir(cy);
    expect(await listed(bo, clubId, "removed")).toEqual([]);
  });

  it("keeps out whoever left just before, in the same words", async () => {
    const clubId = await crowd();
    for (const [who, end] of [[cy, () => send(cy, leave(clubId))], [di, async () => clubs.block(bo, di)]] as const) {
      await send(who, join(clubId));
      await end();
      expect(await send(ana, remove(clubId, who))).toMatchObject({ outcome: "unchanged", place: "none" });
      clubs.unblock(bo, di);
      expect(await send(who, join(clubId))).toBe("CLUBS_UNAVAILABLE");
    }
    // Also somebody who took their request back.
    const asks = await crowd("request");
    for (const kind of ["join_club", "leave_club"] as const) await send(di, { kind, clubId: asks });
    await send(ana, remove(asks, di, "asked"));
    expect(clubs.placeOf(di, asks).place).toBe("removed");
    // And somebody whose new invite this organiser can't see because of a block.
    const again = await crowd();
    await send(di, join(again));
    clubs.block(bo, di);
    await send(ana, admit(again, di));
    expect(await send(bo, remove(again, di))).toMatchObject({ outcome: "unchanged", place: "none" });
    clubs.unblock(bo, di);
    expect(await place(di, again)).toBe("invited");
    await send(ana, remove(again, di, "invited"));
    expect(await send(di, join(again))).toBe("CLUBS_UNAVAILABLE");
    // Not somebody who was never in, who said no to an invite or who left long ago, and not by an organiser who is suspended.
    const open = await crowd(), page = profile(ana);
    await play([ana, admit(open, di)], [di, leave(open)]);
    for (const who of [di, eve]) expect(await send(ana, remove(open, who))).toMatchObject({ outcome: "unchanged" });
    await send(cy, leave(open));
    page.suspended = true;
    expect(await send(ana, remove(open, cy))).toMatchObject({ outcome: "unchanged" });
    page.suspended = false;
    pass(CLUB_REPORT_DAYS * 24 * HOUR + 1000);
    expect(await send(ana, remove(open, cy))).toMatchObject({ outcome: "unchanged" });
    for (const who of [cy, di, eve]) expect(await send(who, join(open))).toMatchObject({ outcome: "done" });
  });

  it("puts nobody out who accepted the invite meanwhile, and says so", async () => {
    const clubId = await start("private");
    await play([ana, admit(clubId, bo)], [bo, join(clubId)]);
    expect(await send(ana, remove(clubId, bo, "invited"))).toBe("CLUBS_PERSON_MOVED");
    expect(await listed(ana, clubId)).toEqual([ana, bo].map(member));
    expect(await send(ana, remove(clubId, cy, "invited"))).toMatchObject({ outcome: "unchanged", place: "none" });
  });

  it("invites nobody who took the request back, and lets in whoever asked meanwhile", async () => {
    const clubId = await start("request");
    for (const kind of ["join_club", "leave_club"] as const) await send(bo, { kind, clubId });
    expect(await send(ana, admit(clubId, bo, "asked"))).toBe("CLUBS_PERSON_MOVED");
    expect([clubs.placeOf(bo, clubId).place, clubs.notices]).toEqual(["none", []]);
    await send(bo, join(clubId));
    expect(await send(ana, admit(clubId, bo, "none"))).toMatchObject({ outcome: "done", place: "member" });
    for (const [who, now] of [[bo, "member"], [ana, "organiser"]] as const) expect(await send(ana, admit(clubId, who))).toMatchObject({ outcome: "unchanged", place: now });
  });
});

describe("the role of organiser", () => {
  const names = async (reader: string, clubId: string) => (await read(reader, { view: "club", clubId })).organisers?.map((one) => ("memberId" in one ? one.memberId : one.state));

  it("is an offer until the person says yes", async () => {
    const clubId = await start("public");
    await send(bo, join(clubId));
    expect(await send(bo, role(clubId, bo, "organiser"))).toBe("CLUBS_UNAVAILABLE");
    expect(await send(ana, role(clubId, bo, "organiser"))).toMatchObject({ outcome: "done", place: "member" });
    expect(await send(ana, role(clubId, bo, "organiser"))).toMatchObject({ outcome: "unchanged", place: "member" });
    expect(await names(cy, clubId)).toEqual([member(ana)]);
    expect(clubs.notices).toEqual([{ to: member(bo), by: member(ana), kind: "club_role", clubId }]);
    expect(await send(ana, leave(clubId))).toBe("CLUBS_LAST_ORGANISER");
    const rows = async (reader: string) => (await read(reader, { view: "people", clubId, list: "members" })).rows.map(({ offered, can }) => [offered, can]);
    expect(await rows(ana)).toEqual([[false, []], [true, ["make_member", "remove"]]]);
    expect(await rows(bo)).toEqual([[false, []], [false, []]]);
    const { me } = await read(bo, { view: "club", clubId });
    expect(me?.can).toEqual(["take_role", "refuse_role", "leave"]);
    expect(await send(bo, role(clubId, bo, "organiser"))).toMatchObject({ outcome: "done", place: "organiser" });
    expect([await names(cy, clubId), clubs.notices]).toEqual([[ana, bo].map(member), []]);
    // Taking and giving up the role says nothing about how long somebody has been in.
    expect((await read(bo, { view: "club", clubId })).me?.since).toBe(me?.since);
    expect(await send(bo, role(clubId, bo, "member"))).toMatchObject({ outcome: "done", place: "member" });
    expect((await read(bo, { view: "club", clubId })).me?.since).toBe(me?.since);
  });

  it.each([
    ["the person says no", (clubId: string) => send(bo, role(clubId, bo, "member"))],
    ["an organiser takes it back", (clubId: string) => send(ana, role(clubId, bo, "member"))],
    ["the club closes", (clubId: string) => send(ana, close(clubId))],
  ])("is gone once %s", async (_how, end) => {
    const clubId = await start("public");
    await play([bo, join(clubId)], [ana, role(clubId, bo, "organiser")]);
    expect(await end(clubId)).toMatchObject({ outcome: "done" });
    expect(clubs.notices).toEqual([]);
    expect(await send(bo, role(clubId, bo, "organiser"))).toBe("CLUBS_UNAVAILABLE");
    expect(clubs.placeOf(bo, clubId).place).toBe("member");
  });

  it("isn't offered to somebody who withdrew consent, and isn't taken past a block with somebody who only asked or was invited", async () => {
    const clubId = await crowd("request");
    profile(cy).consent = "withdrawn";
    expect(await send(ana, role(clubId, cy, "organiser"))).toBe("CLUBS_UNAVAILABLE");
    profile(cy).consent = "given";
    await send(ana, role(clubId, cy, "organiser"));
    clubs.block(di, cy);
    await send(di, join(clubId));
    expect(await send(cy, role(clubId, cy, "organiser"))).toBe("CLUBS_UNAVAILABLE");
    await play([di, leave(clubId)], [ana, admit(clubId, di)]);
    expect(await send(cy, role(clubId, cy, "organiser"))).toBe("CLUBS_UNAVAILABLE");
    await send(ana, remove(clubId, di, "invited"));
    expect(await send(cy, role(clubId, cy, "organiser"))).toMatchObject({ outcome: "done", place: "organiser" });
  });
});

describe("the club's own words", () => {
  it("saves over the version that was opened, and answers a stale one with a refusal", async () => {
    const clubId = await start("public");
    const save = rewrite(clubId, 1, "request", "Wednesday Tasters");
    expect(await send(bo, save)).toBe("CLUBS_NOT_ORGANISER");
    expect(await send(ana, save)).toMatchObject({ outcome: "done", clubVersion: 2 });
    expect(await send(ana, save)).toBe("CLUBS_STALE");
    expect(await send(ana, { ...save, expectedVersion: 2 })).toMatchObject({ outcome: "unchanged", clubVersion: 2 });
  });

  it("ends waiting requests when it turns private, and answers none when it opens up", async () => {
    const clubId = await start("request");
    for (const who of [bo, cy]) await send(who, join(clubId));
    await send(ana, admit(clubId, di));
    for (const [n, change] of [words("request", "Better words"), words("public")].entries()) expect([await send(ana, { kind: "save_club", clubId, expectedVersion: n + 1, ...change }), await listed(ana, clubId, "asked"), await listed(ana, clubId, "invited")]).toEqual([expect.objectContaining({ outcome: "done" }), [bo, cy].map(member), [member(di)]]);
    expect(await send(bo, join(clubId))).toMatchObject({ outcome: "done", place: "member" });
    await send(ana, rewrite(clubId, 3, "private"));
    expect(await place(bo, clubId)).toBe("member");
    expect((await read(cy, { view: "mine" })).rows).toEqual([]);
  });

  it("shows only photos that the organiser may use, and keeps one they never saw", async () => {
    clubs.photos.set(uuid(801), { accountId: ana, width: 40, height: 30 }).set(uuid(802), { accountId: bo, width: 40, height: 30 });
    const clubId = await crowd();
    const add = (mediaId: string, expectedVersion: number) => ({ kind: "save_club" as const, clubId, expectedVersion, ...words("public"), photos: { photos: [{ mediaId, description: null }], shown: [] } });
    expect(await send(ana, add(uuid(802), 1))).toBe("MEDIA_NOT_FOUND");
    expect(await send(ana, add(uuid(801), 1))).toMatchObject({ clubVersion: 2 });
    await send(bo, add(uuid(802), 2));
    const { photos } = await read(null, { view: "club", clubId });
    expect(photos.map(({ mediaId }) => mediaId)).toEqual([uuid(802), uuid(801)]);
    expect((await read(null, { view: "clubs" })).rows[0].photo?.mediaId).toBe(uuid(802));
    // Ana keeps Bo's photo, takes her own off, and can't go past the limit.
    const shown = photos.map(({ mediaId }) => mediaId), save = rewrite(clubId, 3, "public");
    expect(await send(ana, { ...save, photos: { photos: [{ mediaId: uuid(802), description: "A table" }], shown } })).toMatchObject({ clubVersion: 4 });
    expect((await read(null, { view: "club", clubId })).photos).toMatchObject([{ mediaId: uuid(802), description: "A table" }]);
    const many = Array.from({ length: MEDIA_MAX_PER_ITEM }, (_, n) => ({ mediaId: uuid(820 + n), description: null }));
    for (const { mediaId } of many) clubs.photos.set(mediaId, { accountId: ana, width: 40, height: 30 });
    expect(await send(ana, { ...save, expectedVersion: 4, photos: { photos: many, shown: [] } })).toBe("MEDIA_ITEM_FULL");
    // Whether the club can be changed comes before its photos.
    await send(ana, close(clubId));
    expect(await send(ana, add(uuid(899), 5))).toBe("CLUBS_UNAVAILABLE");
  });
});

describe("who is asking, and lists", () => {
  it("shows a visitor a club and its number of members, and no person", async () => {
    const clubId = await crowd("request");
    expect((await read(cy, { view: "club", clubId })).me?.memberId).toBe(member(cy));
    expect(await read(null, { view: "club", clubId })).toMatchObject({ name: "Tuesday Tasters", members: 3, organisers: null, me: null });
    for (const query of [{ view: "mine" }, { view: "people", clubId, list: "members" }] as const) expect(await refusalOf(null, query)).toBe("SETUP_AUTH_REQUIRED");
    expect(await clubs.as(null).run(request(ana, leave(clubId)))).toEqual({ ok: false, refusal: "SETUP_AUTH_REQUIRED" });
  });

  it("stops each person who may not act now, and never stops anyone from leaving or saying no", async () => {
    const clubId = await crowd(), other = await start("public");
    for (const [change, refusal] of [
      [{ disabled: true }, "SETUP_ACTOR_DISABLED"], [{ closed: true }, "PEOPLE_NOT_JOINED"], [{ ageConfirmed: false }, "PEOPLE_AGE_NEEDED"],
      [{ consent: "outdated" }, "PEOPLE_CONSENT_NEEDED"], [{ suspended: true }, "SAFETY_SUSPENDED"],
    ] as const) {
      const before = { ...profile(cy) };
      Object.assign(profile(cy), change);
      expect(await send(cy, join(other))).toBe(refusal);
      // An account that hasn't joined or is turned off reads what a visitor reads, and reports nothing. Nor does one whose age isn't known.
      if ("disabled" in change || "closed" in change) for (const query of [{ view: "club", clubId }, { view: "clubs" }] as const) expect(await read(cy, query)).toEqual(await read(null, query));
      expect(clubs.mayReport(cy, clubId)).toBe(!["disabled", "closed", "ageConfirmed"].includes(Object.keys(change)[0])); Object.assign(profile(cy), before);
    }
    clubs.switches.club = false;
    expect(await send(cy, join(other))).toBe("SAFETY_NOT_OPEN");
    Object.assign(profile(bo), { ageConfirmed: false, consent: "withdrawn", suspended: true });
    for (const query of [{ view: "club", clubId }, { view: "clubs" }, { view: "people", clubId, list: "members" }] as const) expect(await refusalOf(bo, query)).toBe("PEOPLE_AGE_NEEDED");
    expect((await read(bo, { view: "mine" })).rows).toHaveLength(1);
    expect((await read(cy, { view: "club", clubId })).organisers).toEqual([expect.objectContaining({ state: "member" }), { state: "hidden", memberId: member(bo) }]);
    expect(await send(bo, role(clubId, bo, "member"))).toMatchObject({ outcome: "done" });
    expect(await send(bo, leave(clubId))).toMatchObject({ outcome: "done" });
  });

  it("uses nothing for a refused command, and counts each kind for one person and one hour", async () => {
    for (let n = 0; n < CLUBS_HOURLY_ALLOWANCES.club; n += 1) {
      expect(await send(ana, rewrite(uuid(999), 1, "public"))).toBe("CLUBS_NOT_FOUND");
      await start("public");
    }
    expect(await send(ana, { kind: "start_club", ...words("public") })).toBe("SAFETY_SLOW_DOWN");
    const clubId = await start("public", bo);
    expect(await send(ana, join(clubId))).toMatchObject({ outcome: "done" });
    pass(HOUR + 1);
    expect(await send(ana, { kind: "start_club", ...words("public") })).toMatchObject({ outcome: "done" });
  });

  it("answers the same key once, and refuses it for another command or another account", async () => {
    const clubId = await start("public"), key = uuid(777);
    const first = await send(bo, join(clubId), key);
    await send(bo, leave(clubId));
    // Before anybody asks whether the person may act.
    profile(bo).suspended = true;
    expect(await send(bo, join(clubId), key)).toEqual({ ...(first as ClubsResult), replayed: true });
    expect(await place(bo, clubId)).toBe("none");
    expect(await send(bo, leave(clubId), key)).toBe("CLUBS_KEY_CONFLICT");
    expect(await send(cy, leave(clubId), key)).toMatchObject({ replayed: false });
    expect(await clubs.as(bo).run(request(cy, join(clubId)))).toEqual({ ok: false, refusal: "ACCOUNT_CHANGED" });
  });

  it("finds clubs by name or area, with % and _ as ordinary characters", async () => {
    await start("public", ana, "Riesling 100% Club");
    await start("request", ana, "Old Vines");
    const medoc = await start("public", bo, "M\u00e9doc Friends");
    const found = async (text?: string) => (await read(null, { view: "clubs", text })).rows.map(({ name }) => name);
    for (const text of ["medoc", "ME\u0301DOC", "m\u00e9doc"]) expect(await found(text)).toEqual(["M\u00e9doc Friends"]);
    expect(await found("\u0301\u0301")).toEqual([]);
    await send(bo, close(medoc));
    expect(await found()).toEqual(["Old Vines", "Riesling 100% Club"]);
    expect(await found("RIES")).toEqual(["Riesling 100% Club"]);
    expect(await found("porto")).toHaveLength(2);
    expect([await found("0%"), await found("%%"), await found("__")]).toEqual([["Riesling 100% Club"], [], []]);
  });

  it("pages through everybody once, also when somebody leaves in between", async () => {
    const clubId = await start("public");
    for (let n = 0; n < 60; n += 1) {
      enter(uuid(200 + n), 200 + n);
      await send(uuid(200 + n), join(clubId));
    }
    const query = { view: "people", clubId, list: "members" } as const;
    const first = await read(ana, query);
    expect(first.rows).toHaveLength(50);
    await send(uuid(200), leave(clubId));
    const second = await read(ana, { ...query, after: first.next! });
    expect(second.next).toBeNull();
    // One person without paging, and nobody for somebody who isn't in.
    expect((await read(ana, { ...query, memberId: member(uuid(259)) })).rows).toMatchObject([{ place: "member", can: ["make_organiser", "remove"] }]);
    expect((await read(ana, { ...query, memberId: member(bo) })).rows).toEqual([]);
    const seen = [...first.rows, ...second.rows].map(({ person }) => (person.state === "former" ? "" : person.memberId));
    expect([seen.length, new Set(seen).size]).toEqual([61, 61]);
    expect(await refusalOf(ana, { ...query, after: "nonsense" })).toBe("CLUBS_REQUEST_INVALID");
  });
});

describe("reports, also by whom an invite brought in", () => {
  const DAY = 24 * HOUR;
  it.each([
    ["were put out", (clubId: string) => send(ana, remove(clubId, cy))],
    ["were blocked by the organiser", async () => clubs.block(ana, cy)],
    ["blocked the organiser", async () => clubs.block(cy, ana)],
  ])("lets a person report a private club for 30 days after they %s", async (_how, end) => {
    const clubId = await crowd("private");
    expect([clubs.mayReport(cy, clubId), clubs.mayReport(di, clubId)]).toEqual([true, false]);
    await end(clubId);
    expect([clubs.sees(cy, clubId), clubs.mayReport(cy, clubId)]).toEqual([false, true]);
    // The club itself tells them only what a stranger hears.
    expect(await refusalOf(cy, { view: "club", clubId })).toBe("CLUBS_NOT_FOUND");
    await knowsNothing(cy, clubId);
    pass(30 * DAY - 1000);
    expect(clubs.mayReport(cy, clubId)).toBe(true);
    pass(2000);
    expect(clubs.mayReport(cy, clubId)).toBe(false);
  });

  it("counts an invite that was taken back or ended with the club, and never a request or a place that the person gave up", async () => {
    const clubId = await crowd("private"), other = await start("private");
    await play([ana, admit(clubId, di)], [ana, remove(clubId, di, "invited")], [cy, leave(clubId)]);
    expect([di, cy].map((who) => clubs.mayReport(who, clubId))).toEqual([true, false]);
    pass(20 * DAY);
    await play([ana, admit(clubId, di)], [ana, remove(clubId, di, "invited")]);
    pass(20 * DAY);
    // From the last time on.
    expect(clubs.mayReport(di, clubId)).toBe(true);
    await play([ana, admit(other, eve)], [ana, close(other)]);
    expect([clubs.sees(eve, other), clubs.mayReport(eve, other)]).toEqual([false, true]);
    clubs.leaveTerroir(eve);
    clubs.join({ accountId: eve, memberId: uuid(905), handle: "eve_again", displayName: "Eve" });
    expect(clubs.mayReport(eve, other)).toBe(false);
    const open = await start("request");
    await play([bo, join(open)], [ana, rewrite(open, 1, "private")]);
    expect(clubs.mayReport(bo, open)).toBe(false);
  });

  it("keeps the right through an invite that does nothing, and through one that the person turns down", async () => {
    const clubId = await crowd("private");
    clubs.block(cy, bo);
    await send(ana, admit(clubId, cy));
    expect([clubs.sees(cy, clubId), clubs.mayReport(cy, clubId)]).toEqual([false, true]);
    clubs.unblock(cy, bo);
    await send(cy, leave(clubId));
    expect(clubs.mayReport(cy, clubId)).toBe(true);
    // Back in, and out by themselves: nobody ended this one.
    await send(ana, admit(clubId, cy));
    for (const kind of ["join_club", "leave_club"] as const) await send(cy, { kind, clubId });
    expect(clubs.mayReport(cy, clubId)).toBe(false);
  });

  it("gives none for an invite that never counted", async () => {
    const clubId = await crowd("private");
    clubs.block(di, bo);
    for (const command of [admit(clubId, di), remove(clubId, di, "invited")]) await send(ana, command);
    expect(clubs.mayReport(di, clubId)).toBe(false);
    // Nor to a member whose answer about their age is gone, who sees nothing of the club until they give it again.
    profile(cy).ageConfirmed = false;
    expect([clubs.sees(cy, clubId), clubs.mayReport(cy, clubId)]).toEqual([false, false]);
  });
});

describe("what is easy to build in another way", () => {
  const told = () => clubs.notices.map(({ to, kind, clubId }) => [to, kind, clubId]);

  it.each([["an open", async () => undefined], ["a closed", (clubId: string) => send(ana, close(clubId))], ["a hidden", async (clubId: string) => clubs.hide(clubId)]])(
    "ends places for good with a block in %s club, for an organiser and for a member", async (_which, change) => {
      const clubId = await crowd("private");
      await change(clubId);
      for (const [by, of] of [[ana, bo], [cy, ana]]) { clubs.block(by, of); clubs.unblock(by, of); }
      expect([ana, bo, cy].map((who) => clubs.placeOf(who, clubId).place)).toEqual(["organiser", "none", "none"]);
      expect(await refusalOf(cy, { view: "club", clubId })).toBe("CLUBS_NOT_FOUND");
    });

  it("counts the block of an organiser whose account is turned off", async () => {
    const clubId = await crowd();
    clubs.block(di, bo);
    profile(bo).disabled = true;
    expect(await send(di, join(clubId))).toBe("CLUBS_UNAVAILABLE");
  });

  it("lets nobody in, invites nobody and offers nobody the role while their account is turned off", async () => {
    const clubId = await crowd("request");
    await send(di, join(clubId));
    for (const who of [cy, di, eve]) profile(who).disabled = true;
    // The number says what the list of those who ask shows, and the club still counts whoever is in.
    expect((await read(ana, { view: "mine" })).rows).toMatchObject([{ waiting: 0, club: { members: 3 } }]);
    expect(await send(ana, admit(clubId, di, "asked"))).toBe("CLUBS_PERSON_MOVED");
    for (const who of [cy, di, eve]) expect(await send(ana, admit(clubId, who))).toBe("CLUBS_PERSON_NOT_FOUND");
    expect(await send(ana, role(clubId, cy, "organiser"))).toBe("CLUBS_UNAVAILABLE");
    // Out they can go.
    expect(await send(ana, remove(clubId, cy))).toMatchObject({ outcome: "done" });
    profile(di).disabled = false;
    expect(await place(di, clubId)).toBe("asked");
  });

  it("says nothing of an invite that does nothing, and lets it stop no yes to the role", async () => {
    const clubId = await crowd("private");
    for (const who of [bo, cy]) clubs.block(di, who);
    await send(ana, admit(clubId, di));
    expect(await send(di, leave(clubId))).toMatchObject({ outcome: "unchanged", place: "none" });
    expect(await promote(clubId, cy)).toMatchObject({ outcome: "done" });
  });

  it("keeps the time since when a club is private through a change of words, and forgets it once the club opens up", async () => {
    const clubId = await start("public");
    const save = (expectedVersion: number, access: ClubAccess, name?: string) => send(ana, { kind: "save_club", clubId, expectedVersion, ...words(access, name) });
    await save(1, "private");
    await play([ana, admit(clubId, bo)], [bo, join(clubId)]);
    await save(2, "private", "New words");
    expect(await save(3, "public")).toBe("CLUBS_STAYS_PRIVATE");
    await send(bo, leave(clubId));
    await save(3, "public");
    await send(bo, join(clubId));
    await save(4, "private");
    expect(await save(5, "public")).toMatchObject({ outcome: "done" });
  });

  it("takes back the notices of this club alone, also when a profile closes, and asks no organiser who is turned off", async () => {
    const [clubId, other] = [await start("private"), await start("private")];
    for (const one of [clubId, other]) await send(ana, admit(one, bo));
    await send(ana, remove(clubId, bo, "invited"));
    expect(told()).toEqual([[member(bo), "club_invited", other]]);
    clubs.leaveTerroir(bo);
    expect(told()).toEqual([]);
    const shared = await crowd("request");
    profile(bo).closed = false;
    profile(ana).disabled = true;
    await send(di, join(shared));
    expect(told()).toEqual([]);
    profile(ana).disabled = false;
    await send(eve, join(shared));
    expect(told()).toEqual([[member(ana), "club_asked", shared]]);
    clubs.leaveTerroir(eve);
    expect(told()).toEqual([]);
  });

  it("stops at ten organisers when the last one says yes, and counts one whose account is turned off", async () => {
    const clubId = await start("public"), last = uuid(29), people = Array.from({ length: 9 }, (_, n) => uuid(20 + n));
    for (const [n, who] of [...people, last].entries()) {
      enter(who, 20 + n);
      await play([who, join(clubId)], [ana, role(clubId, who, "organiser")]);
    }
    for (const who of people) expect(await send(who, role(clubId, who, "organiser"))).toMatchObject({ outcome: "done" });
    profile(people[0]).disabled = true;
    expect(await send(last, role(clubId, last, "organiser"))).toBe("CLUBS_ORGANISERS_FULL");
  });

  it("uses the allowance for an answer of unchanged too, and counts each kind of command by itself", async () => {
    const clubId = await start("public");
    for (let n = 0; n < CLUBS_HOURLY_ALLOWANCES.join_club; n += 1) await send(cy, join(clubId));
    expect(await send(cy, join(clubId))).toBe("SAFETY_SLOW_DOWN");
    expect(await send(cy, { kind: "start_club", ...words("public") })).toMatchObject({ outcome: "done" });
  });

  it("leaves the good news alone, and orders a person's clubs by when they got in", async () => {
    const [clubId, other] = [await start("request"), await start("public")];
    await play([bo, join(clubId)], [bo, join(other)], [ana, admit(clubId, bo, "asked")]);
    expect((await read(bo, { view: "mine" })).rows.map((row) => row.clubId)).toEqual([clubId, other]);
    await send(bo, leave(clubId));
    expect(told()).toEqual([[member(bo), "club_let_in", clubId]]);
  });

  it("keeps the time of a removal, and removes nobody again, by a wrong place or beside a place under a new id", async () => {
    const clubId = await crowd("request"), { since } = (await read(cy, { view: "club", clubId })).me!;
    await send(ana, remove(clubId, cy));
    const rows = async () => (await read(ana, { view: "people", clubId, list: "removed" })).rows, before = await rows();
    expect(before[0].since > since!).toBe(true);
    pass(HOUR);
    expect(await send(ana, remove(clubId, cy))).toMatchObject({ outcome: "unchanged" });
    expect(await rows()).toEqual(before);
    await play([bo, leave(clubId)], [ana, remove(clubId, bo, "invited")]);
    clubs.leaveTerroir(bo);
    clubs.join({ accountId: bo, memberId: uuid(901), handle: "bo_again", displayName: "Bo" });
    expect(await send(bo, join(clubId))).toMatchObject({ place: "asked" });
    await play([ana, remove(clubId, bo)], [bo, leave(clubId)]);
    expect(await send(bo, join(clubId))).toMatchObject({ outcome: "done", place: "asked" });
  });

  it("puts out a later organiser who is suspended, and lets a suspended one close past somebody whose account is turned off", async () => {
    const clubId = await crowd(), other = await crowd();
    profile(bo).suspended = true;
    clubs.block(ana, bo);
    expect([ana, bo].map((who) => clubs.placeOf(who, clubId).place)).toEqual(["organiser", "none"]);
    await promote(other, cy);
    profile(cy).disabled = true;
    profile(ana).suspended = true;
    expect(await send(ana, close(other))).toMatchObject({ outcome: "done" });
  });

  it("starts no right to report with a request, and closes a hidden club that nobody runs any more", async () => {
    const clubId = await start("request");
    await play([cy, join(clubId)], [ana, remove(clubId, cy, "asked")]);
    expect(await send(cy, join(clubId))).toBe("CLUBS_UNAVAILABLE");
    await send(ana, rewrite(clubId, 1, "private"));
    expect(clubs.mayReport(cy, clubId)).toBe(false);
    const shared = await crowd();
    clubs.leaveTerroir(bo);
    clubs.hide(shared);
    clubs.leaveTerroir(ana);
    clubs.hide(shared, false);
    expect((await read(cy, { view: "club", clubId: shared })).closed).toBe(true);
  });
});

describe("a private club, and an organiser who is suspended or turned off", () => {
  it("doesn't open up over the person who started it, or over somebody who took the role while it was private", async () => {
    const clubId = await start("private");
    await play([ana, admit(clubId, bo)], [bo, join(clubId)]);
    await promote(clubId, bo);
    expect(await send(bo, rewrite(clubId, 1, "public"))).toBe("CLUBS_STAYS_PRIVATE");
    const other = await crowd("private"), open = () => send(ana, rewrite(other, 2, "public"));
    await promote(other, cy);
    expect(await open()).toBe("CLUBS_STAYS_PRIVATE");
    await send(cy, role(other, cy, "member"));
    expect(await open()).toMatchObject({ outcome: "done" });
    // Nor does somebody count whose place or role is older than the last time it turned private, whoever started it.
    const third = await start("private"), save = (who: string, expectedVersion: number, access: ClubAccess) => send(who, { kind: "save_club", clubId: third, expectedVersion, ...words(access) });
    await save(ana, 1, "public");
    await send(bo, join(third));
    await promote(third, bo);
    await save(ana, 2, "private");
    expect(await save(bo, 3, "public")).toMatchObject({ outcome: "done" });
  });

  it("doesn't open up while somebody is in who came because it is private", async () => {
    const clubId = await start("private");
    const open = (access: ClubAccess, expectedVersion: number) => send(ana, { kind: "save_club", clubId, expectedVersion, ...words(access) });
    await send(ana, admit(clubId, bo));
    expect(await open("public", 1)).toMatchObject({ outcome: "done", clubVersion: 2 });
    await open("private", 2);
    expect(await place(bo, clubId)).toBe("invited");
    await send(bo, join(clubId));
    for (const access of ["request", "public"] as const) expect(await open(access, 3)).toBe("CLUBS_STAYS_PRIVATE");
    await send(bo, leave(clubId));
    expect(await open("request", 3)).toMatchObject({ outcome: "done" });
  });

  it("can leave, say no and take back, but do nothing to those who are in", async () => {
    const clubId = await crowd("request"), alone = await start("public");
    await play([ana, admit(clubId, di)], [eve, join(clubId)], [ana, role(clubId, cy, "organiser")]);
    profile(ana).suspended = true;
    const adding = [admit(clubId, eve, "asked"), role(clubId, cy, "organiser"), rewrite(clubId, 2, "public", "New words")];
    for (const command of [...adding, remove(clubId, cy), remove(clubId, bo, "organiser"), role(clubId, bo, "member"), close(clubId)]) expect(await send(ana, command)).toBe("SAFETY_SUSPENDED");
    // Nor does a yes to the role count.
    profile(cy).suspended = true;
    expect(await send(cy, role(clubId, cy, "organiser"))).toBe("SAFETY_SUSPENDED");
    for (const command of [remove(clubId, di, "invited"), remove(clubId, eve, "asked"), role(clubId, cy, "member"), role(clubId, ana, "member"), close(alone)]) expect(await send(ana, command)).toMatchObject({ outcome: "done" });
  });

  it("doesn't count while the account is turned off, and counts again after", async () => {
    const clubId = await crowd(), founder = profile(ana);
    founder.disabled = true;
    expect(await read(cy, { view: "club", clubId })).toMatchObject({ members: 3, organisers: [{ memberId: member(bo) }] });
    expect(await listed(cy, clubId)).toEqual([bo, cy].map(member));
    expect(await send(bo, leave(clubId))).toBe("CLUBS_LAST_ORGANISER");
    expect((await read(bo, { view: "club", clubId })).me?.can).toEqual(["edit", "invite", "close"]);
    founder.disabled = false;
    expect((await read(bo, { view: "club", clubId })).me?.can).toEqual(["edit", "invite", "leave"]);
    founder.disabled = true;
    expect(await send(bo, close(clubId))).toMatchObject({ outcome: "done" });
  });
});

describe("leaving Terroir, closing and hiding", () => {
  it("still lets people say no to the role and take it back while the club is hidden", async () => {
    const clubId = await crowd();
    await play([di, join(clubId)], [ana, role(clubId, cy, "organiser")], [ana, role(clubId, di, "organiser")]);
    clubs.hide(clubId);
    expect((await read(cy, { view: "mine" })).rows[0].can).toEqual(["refuse_role", "leave"]);
    for (const [by, who] of [[cy, cy], [ana, di]]) expect(await send(by, role(clubId, who, "organiser"))).toBe("CLUBS_NOT_FOUND");
    for (const [by, who] of [[cy, cy], [ana, di], [ana, bo]]) expect(await send(by, role(clubId, who, "member"))).toMatchObject({ outcome: "done" });
  });

  it("ends every place but a removal, which also holds for the next profile, and says nothing about who it is", async () => {
    const clubId = await crowd();
    await send(ana, remove(clubId, cy));
    clubs.leaveTerroir(cy);
    clubs.join({ accountId: cy, memberId: uuid(900), handle: "new_name", displayName: "New" });
    expect(await send(cy, join(clubId))).toBe("CLUBS_UNAVAILABLE");
    expect(await listed(ana, clubId, "removed")).toEqual([]);
    const invite = { kind: "admit_person", clubId, memberId: uuid(900), from: "none" } as const, page = clubs.members.get(uuid(900))!;
    page.audience = "only_me";
    expect(await send(ana, invite)).toBe("CLUBS_PERSON_NOT_FOUND");
    page.audience = "followers";
    expect(await send(ana, invite)).toMatchObject({ outcome: "done", place: "invited" });
    // Taking the invite back gives nothing away either, and the removal still stands.
    await send(ana, { kind: "remove_person", clubId, memberId: uuid(900), from: "invited" });
    expect(await listed(ana, clubId, "removed")).toEqual([]);
    expect(await send(cy, join(clubId))).toBe("CLUBS_UNAVAILABLE");
    await play([ana, invite], [cy, join(clubId)]);
    // By the old id nothing is known about the new one.
    expect(await send(ana, admit(clubId, cy))).toBe("CLUBS_PERSON_NOT_FOUND");
    expect(await send(ana, remove(clubId, cy))).toMatchObject({ outcome: "unchanged", place: "none" });
    expect(clubs.placeOf(cy, clubId).place).toBe("member");
  });

  it("stays open for a founder whose account is turned off", async () => {
    const clubId = await crowd(), founder = profile(ana);
    founder.disabled = true;
    clubs.leaveTerroir(bo);
    expect(await read(cy, { view: "club", clubId })).toMatchObject({ closed: false, organisers: [] });
    founder.disabled = false;
    expect((await read(ana, { view: "club", clubId })).me?.can).toEqual(["edit", "invite", "close"]);
    clubs.leaveTerroir(ana);
    expect(await read(cy, { view: "club", clubId })).toMatchObject({ closed: true, organisers: [], me: { place: "member", can: ["leave"] } });
  });

  it("closes for good: those who were in still read it and leave, nobody else finds it", async () => {
    const clubId = await crowd("request");
    await play([di, join(clubId)], [ana, admit(clubId, eve)]);
    expect(await send(ana, close(clubId))).toMatchObject({ outcome: "done" });
    expect(await send(ana, close(clubId))).toMatchObject({ outcome: "unchanged" });
    for (const out of [di, eve, null]) expect(await refusalOf(out, { view: "club", clubId })).toBe("CLUBS_NOT_FOUND");
    expect((await read(null, { view: "clubs" })).rows).toEqual([]);
    expect((await read(di, { view: "mine" })).rows).toEqual([]);
    expect(await listed(cy, clubId)).toEqual([ana, bo, cy].map(member));
    for (const command of [rewrite(clubId, 3, "public"), admit(clubId, di), remove(clubId, cy), role(clubId, cy, "organiser")]) expect(await send(ana, command)).toBe("CLUBS_UNAVAILABLE");
    for (const command of [rewrite(clubId, 3, "request"), admit(clubId, cy), remove(clubId, di), role(clubId, cy, "member")]) expect(await send(ana, command)).toMatchObject({ outcome: "unchanged" });
    // The last organiser too, because there is nothing left to run.
    for (const who of [cy, bo, ana]) expect(await send(who, leave(clubId))).toMatchObject({ outcome: "done" });
  });

  it("closes a hidden club to everyone, and still lets people out", async () => {
    const clubId = await crowd("request");
    await send(di, join(clubId)); clubs.hide(clubId);
    for (const who of [ana, cy, null]) expect(await refusalOf(who, { view: "club", clubId })).toBe("CLUBS_NOT_FOUND");
    for (const who of [ana, cy]) expect(await refusalOf(who, { view: "people", clubId, list: "members" })).toBe("CLUBS_NOT_FOUND");
    expect((await read(null, { view: "clubs" })).rows).toEqual([]);
    await knowsNothing(eve, clubId);
    expect((await read(cy, { view: "mine" })).rows).toMatchObject([{ clubId, club: null, place: "member", can: ["leave"] }]);
    expect((await read(ana, { view: "mine" })).rows).toMatchObject([{ clubId, club: null, place: "organiser", can: ["close", "leave"], waiting: 0 }]);
    expect(await send(ana, rewrite(clubId, 1, "public", "New words"))).toBe("CLUBS_NOT_FOUND");
    for (const command of [remove(clubId, bo), join(clubId)]) expect(await send(cy, command)).toBe("CLUBS_NOT_FOUND");
    expect(await send(cy, leave(clubId))).toMatchObject({ outcome: "done" });
    expect(await send(ana, remove(clubId, bo, "organiser"))).toMatchObject({ outcome: "done" });
    clubs.hide(clubId, false);
    expect(await read(null, { view: "club", clubId })).toMatchObject({ members: 1 });
    // The only organiser can't leave, but can still close it.
    clubs.hide(clubId);
    expect(await send(ana, leave(clubId))).toBe("CLUBS_LAST_ORGANISER");
    expect((await read(ana, { view: "mine" })).rows).toMatchObject([{ can: ["close"] }]);
    expect(await send(ana, close(clubId))).toMatchObject({ outcome: "done" });
  });
});
