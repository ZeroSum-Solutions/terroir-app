import { beforeEach, describe, expect, it } from "vitest";

import type { ItemKind } from "@/domains/pilot/safety/port";

import { createInboxWorld, type InboxWorld, type Joined } from "./fake";
import { hands, refused, type Hands } from "./fake-hands";
import { NOTICE_KINDS, noticeKindSchema, type NoticeKind } from "./port";

/**
 * The rules of notices in `port.ts`. They need no chats, because the notices come first. The database runs them as well, and
 * skips by name what is about a thing that has no table yet.
 */
function noticeRules(createWorld: () => InboxWorld | Promise<InboxWorld>) {
  let world: InboxWorld;
  let [ana, bo, cy]: Hands[] = [];
  beforeEach(async () => {
    world = await createWorld();
    [ana, bo, cy] = await Promise.all([1, 2, 3].map(async () => hands(world, await world.join())));
  });
  const thing = async (kind: ItemKind, skip: (why: string) => never) => await world.addThing(kind) ?? skip(`No ${kind} here yet`);
  const rows = async (by: Hands) => (await by.read({ view: "notices" })).rows;
  const kinds = async (by: Hands): Promise<[NoticeKind, boolean][]> => (await rows(by)).map(({ kind, isNew }) => [kind, isNew]);
  const see = async (by: Hands) => by.run({ kind: "notices_seen", until: (await rows(by))[0].at });

  it("say who did it, newest first, and are new until they are seen", async () => {
    await world.notify({ to: ana, by: bo, kind: "followed" });
    await world.notify({ to: ana, by: cy, kind: "follow_asked" });
    const [newest, first] = await rows(ana);
    expect([newest, first]).toMatchObject([
      { kind: "follow_asked", by: { memberId: cy.memberId }, aboutId: null, opensId: null, isNew: true }, { kind: "followed", by: { memberId: bo.memberId }, isNew: true },
    ]);
    expect((await ana.run({ kind: "notices_seen", until: first.at })).outcome).toBe("done");
    expect(await kinds(ana)).toEqual([["follow_asked", true], ["followed", false]]);
    await see(ana);
    expect((await ana.run({ kind: "notices_seen", until: first.at })).outcome).toBe("unchanged");
    expect([await kinds(ana), await kinds(bo)]).toEqual([[["follow_asked", false], ["followed", false]], []]);
  });

  it("can be marked as seen by any joined member, whatever else stands against them", async () => {
    await world.notify({ to: ana, by: bo, kind: "followed" });
    const { at } = (await rows(ana))[0];
    await world.set(ana.accountId, { ageConfirmed: false, consent: "withdrawn", suspended: true });
    expect((await ana.run({ kind: "notices_seen", until: at })).outcome).toBe("done");
    await world.close(ana.accountId);
    await refused(ana.run({ kind: "notices_seen", until: at }), "PEOPLE_NOT_JOINED");
  });

  it("can't be marked as seen ahead of time", async () => {
    await ana.run({ kind: "notices_seen", until: "2199-01-01T00:00:00.000000Z" });
    await world.notify({ to: ana, by: bo, kind: "followed" });
    expect(await kinds(ana)).toEqual([["followed", true]]);
  });

  it.for(noticeKindSchema.options)("go by the table of kinds: %s", async (kind, { skip }) => {
    const rule = NOTICE_KINDS[kind];
    const about = rule.about === null ? undefined : await thing(rule.about, skip);
    const opens = rule.opens === null ? undefined : await thing(rule.opens, skip);
    const notice = { to: ana, by: rule.by === "nobody" ? undefined : bo, kind, about, opens };
    const listed = async () => (await rows(ana)).map(({ by, aboutId, opensId, isNew, ...row }) => [row.kind, by?.state === "member" ? by.memberId : by, aboutId, opensId, isNew]);
    const row = [kind, rule.by === "named" ? bo.memberId : null, about ?? null, opens ?? null];
    await world.notify(notice);
    expect(await listed()).toEqual([[...row, true]]);
    await see(ana);
    await world.notify(notice);
    expect(await listed()).toEqual([[...row, rule.again === "always"]]);
    // Taken back in between and given again, it is no newer than that.
    if (rule.again !== "always") {
      await world.forgetNotice(notice);
      expect(await listed()).toEqual([]);
      await world.notify(notice);
      expect(await listed()).toEqual([[...row, false]]);
    }
    await world.later(1);
    await world.notify(notice);
    expect(await listed()).toEqual([[...row, rule.again !== "never"]]);
  });

  it("are new when they were taken back before anybody saw them and are given again", async () => {
    const follow = { to: ana, by: bo, kind: "followed" } as const;
    await world.notify(follow);
    await world.forgetNotice(follow);
    await world.notify({ ...follow, by: cy });
    await see(ana);
    await world.notify(follow);
    expect(await kinds(ana)).toEqual([["followed", true], ["followed", false]]);
  });

  it("are one for each reader, person, kind and thing, and only that one is taken back", async ({ skip }) => {
    const [about, opens, other] = [await thing("comment", skip), await thing("post", skip), await thing("post", skip)];
    const likes = [{ by: bo, about: opens }, { by: bo, about: other }, { by: cy, about: opens }].map((like) => ({ to: ana, kind: "post_liked", opens: like.about, ...like }) as const);
    const replies = { to: ana, by: bo, kind: "comment_replied", about, opens } as const;
    for (const notice of [...likes, replies, { ...replies, kind: "post_commented" } as const]) await world.notify(notice);
    for (const to of [ana, ana, cy]) await world.notify({ to, by: bo, kind: "followed" });
    const listed = async () => (await rows(ana)).map(({ kind, by, aboutId }) => [kind, by?.state === "member" && by.memberId, aboutId]);
    const all = [["followed", bo.memberId, null], ["post_commented", bo.memberId, about], ["comment_replied", bo.memberId, about], ["post_liked", cy.memberId, opens], ["post_liked", bo.memberId, other], ["post_liked", bo.memberId, opens]];
    expect(await listed()).toEqual(all);
    await world.forgetNotice(likes[0]);
    await world.forgetNotice({ to: cy, by: bo, kind: "followed" });
    await world.forgetNotice(replies);
    expect(await listed()).toEqual([all[0], all[1], all[3], all[4]]);
    expect(await kinds(cy)).toEqual([]);
  });

  it("are a fault when their ids don't fit the kind, and leave the list as it was", async ({ skip }) => {
    const opens = await thing("post", skip);
    const wrong = [
      { by: bo, kind: "offer_accepted", about: opens, opens }, { kind: "post_liked", about: opens, opens }, { kind: "club_asked", about: opens, opens },
      { by: bo, kind: "followed", about: opens, opens }, { by: bo, kind: "post_liked", opens }, { by: bo, kind: "post_liked", about: opens },
    ] as const;
    for (const notice of wrong) await expect(world.notify({ to: ana, ...notice })).rejects.toThrow();
    expect(await kinds(ana)).toEqual([]);
  });

  it("don't tell who it was where the reader is not told, whomever they block or mute, with one for each person", async ({ skip }) => {
    const club = await thing("club", skip);
    const asks = (by: Joined) => world.notify({ to: ana, by, kind: "club_asked", about: club, opens: club });
    await asks(bo);
    await asks(cy);
    expect((await rows(ana)).map(({ by, kind }) => [by, kind])).toEqual([[null, "club_asked"], [null, "club_asked"]]);
    expect(JSON.stringify(await rows(ana))).not.toContain(bo.memberId);
    await world.forgetNotice({ to: ana, by: bo, kind: "club_asked", about: club });
    expect(await kinds(ana)).toHaveLength(1);
    for (const act of [world.mute, world.block]) {
      await act(ana, cy);
      expect(await kinds(ana)).toHaveLength(1);
      // But nothing new comes from them.
      await world.forgetNotice({ to: ana, by: cy, kind: "club_asked", about: club });
      await asks(cy);
      expect(await kinds(ana)).toEqual([]);
      await act(ana, cy, false);
      await asks(cy);
    }
  });

  it("leave the list for good when the person behind them closes their profile, named or not", async ({ skip }) => {
    const club = await thing("club", skip);
    await world.notify({ to: ana, by: bo, kind: "club_asked", about: club, opens: club });
    await world.notify({ to: ana, by: bo, kind: "followed" });
    await world.close(bo.accountId);
    expect(await kinds(ana)).toEqual([]);
    await world.join({ accountId: bo.accountId });
    expect(await kinds(ana)).toEqual([]);
  });

  it("are not made for oneself, across a block, or for somebody who muted the other", async () => {
    await world.block(ana, bo);
    await world.mute(ana, cy);
    for (const by of [ana, bo, cy]) await world.notify({ to: ana, by, kind: "followed" });
    await world.notify({ to: bo, by: ana, kind: "followed" });
    await world.block(ana, bo, false);
    await world.mute(ana, cy, false);
    expect([await kinds(ana), await kinds(bo)]).toEqual([[], []]);
  });

  it("leave the list while the person can't be named, and come back after", async () => {
    await world.notify({ to: ana, by: bo, kind: "followed" });
    const gone = async (on: () => Promise<void>, off: () => Promise<void>) => {
      await on();
      expect(await kinds(ana)).toEqual([]);
      await off();
      expect(await kinds(ana)).toEqual([["followed", true]]);
    };
    await gone(() => world.mute(ana, bo), () => world.mute(ana, bo, false));
    await gone(() => world.set(bo.accountId, { consent: "withdrawn" }), () => world.set(bo.accountId, { consent: "given" }));
    await gone(() => world.set(bo.accountId, { nameHidden: true }), () => world.set(bo.accountId, { nameHidden: false }));
    await gone(() => world.set(bo.accountId, { turnedOff: true }), () => world.set(bo.accountId, { turnedOff: false }));
  });

  it("of a follow are forgotten by a block, which ends the follow. The others only wait for the unblock", async ({ skip }) => {
    const before = bo;
    await world.close(bo.accountId);
    bo = hands(world, await world.join({ accountId: bo.accountId }));
    for (const [by, of] of [[ana, bo], [bo, ana], [ana, before]]) {
      await world.notify({ to: ana, by: bo, kind: "followed" });
      await world.notify({ to: bo, by: ana, kind: "follow_asked" });
      await world.notify({ to: ana, by: bo, kind: "follow_accepted" });
      await world.notify({ to: ana, by: cy, kind: "followed" });
      await world.block(by, of);
      await world.block(by, of, false);
      expect([await kinds(ana), await kinds(bo)]).toEqual([[["followed", true]], []]);
    }
    const post = await thing("post", skip);
    await world.notify({ to: ana, by: bo, kind: "post_liked", about: post, opens: post });
    await world.block(bo, ana);
    expect(await kinds(ana)).toEqual([["followed", true]]);
    await world.block(bo, ana, false);
    expect(await kinds(ana)).toEqual([["post_liked", true], ["followed", true]]);
  });

  it("leave the list while the thing they are about can't be seen", async ({ skip }) => {
    const [about, opens] = [await thing("comment", skip), await thing("post", skip)];
    await world.notify({ to: ana, by: bo, kind: "post_commented", about, opens });
    await world.hide(about);
    expect(await kinds(ana)).toEqual([]);
    await world.hide(about, false);
    expect(await kinds(ana)).toEqual([["post_commented", true]]);
  });
}

describe("notices in memory", () => { noticeRules(() => createInboxWorld()); });
