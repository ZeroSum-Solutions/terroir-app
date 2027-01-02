import { beforeEach, describe, expect, it } from "vitest";

import { CLUB_REPORT_DAYS } from "@/domains/pilot/clubs/port";

import { createInboxWorld, type InboxWorld } from "./fake";
import { hands, refused, type Hands } from "./fake-hands";
import { INBOX_HOURLY_ALLOWANCES, INBOX_PAGE, INBOX_RECEIVED_DAYS } from "./port";

/** The rules of rooms in `rooms.ts`. The live test will run the same ones on the local database. */
function roomRules(createWorld: () => InboxWorld | Promise<InboxWorld>) {
  let world: InboxWorld;
  let [ana, bo, cy, di]: Hands[] = [];
  let [clubId, chatId] = ["", ""];
  /** Ana runs a club, and Bo and Cy are in it. */
  beforeEach(async () => {
    world = await createWorld();
    [ana, bo, cy, di] = await Promise.all(["ana", "bo", "cy", "di"].map(async (displayName) => hands(world, await world.join({ displayName }))));
    clubId = await world.startClub(ana);
    for (const person of [bo, cy]) await world.enterClub(clubId, person);
    ({ chatId } = await ana.room(clubId));
  });
  /** Who wrote each message that somebody finds, and what. */
  const says = async (who: Hands) => (await who.chat(chatId)).messages.map((message) => {
    const by = "by" in message ? message.by : null;
    return `${by?.state === "member" ? by.displayName : by?.state}: ${message.state === "shown" ? message.text : "removed"}`;
  });

  describe("who is in it", () => {
    it("is whoever is in the club, and each message says who wrote it", async () => {
      const room = { chatId, other: { state: "club", clubId, name: "Tuesday Tasters" }, state: "open", unread: 0 };
      expect([await ana.room(clubId), await bo.room(clubId)]).toMatchObject([room, room]);
      const first = await ana.tell(chatId, "Welcome");
      expect(first).toMatchObject({ chatId, state: "open" });
      await bo.tell(chatId, "Thanks");
      expect([await says(cy), await says(ana)]).toEqual([["ana: Welcome", "bo: Thanks"], ["ana: Welcome", "bo: Thanks"]]);
      expect((await bo.chat(chatId)).messages.map(({ mine }) => mine)).toEqual([false, true]);
      expect(await bo.chat(chatId)).toMatchObject({ me: bo.memberId, chat: { ...room, unread: 1 }, seenByOther: null });
    });

    it("isn't there for anybody else, nor by the ways of a chat of two", async () => {
      await ana.tell(chatId, "Welcome");
      for (const work of [di.room(clubId), di.chat(chatId), di.tell(chatId, "Hello"), ana.room(chatId), ana.tell(clubId, "Hello"), ana.reply(chatId, "Hello"), ana.accept(chatId), ana.leave(chatId)]) await refused(work, "INBOX_NOT_FOUND");
      expect([await di.list("chats"), await di.counts(), await di.received()]).toEqual([[], [0, 0, 0], []]);
    });

    it("goes for somebody the moment they are out, and for everybody while a moderator hides the club", async () => {
      await ana.tell(chatId, "Welcome");
      await world.leaveClub(clubId, bo, "others");
      await world.leaveClub(clubId, cy);
      for (const who of [bo, cy]) {
        for (const work of [who.room(clubId), who.chat(chatId), who.tell(chatId, "Hello")]) await refused(work, "INBOX_NOT_FOUND");
        expect([await who.list("chats"), await who.counts()]).toEqual([[], [0, 0, 0]]);
      }
      await world.hide(clubId);
      await refused(ana.chat(chatId), "INBOX_NOT_FOUND");
      await world.hide(clubId, false);
      expect(await says(ana)).toEqual(["ana: Welcome"]);
    });

    it("can be read and not written in once the club is closed", async () => {
      await ana.tell(chatId, "Welcome");
      await world.closeClub(clubId);
      expect([(await bo.room(clubId)).state, await bo.list("chats"), await says(bo)]).toEqual(["closed", ["Welcome closed"], ["ana: Welcome"]]);
      await refused(bo.tell(chatId, "Hello"), "INBOX_CLOSED");
      await refused(di.tell(chatId, "Hello"), "INBOX_NOT_FOUND");
    });

    it("has nobody new in a closed club, nor anybody with a block between them and who runs it", async () => {
      await world.block(ana, di);
      await expect(world.enterClub(clubId, di)).rejects.toThrow();
      await world.block(ana, di, false);
      await world.closeClub(clubId);
      await expect(world.enterClub(clubId, di)).rejects.toThrow();
      await refused(di.room(clubId), "INBOX_NOT_FOUND");
    });

    it("is closed once whoever ran the club has closed their profile, and a block with them then takes nobody out", async () => {
      await ana.tell(chatId, "Welcome");
      await world.close(ana.accountId);
      await world.block(bo, ana);
      expect([(await bo.room(clubId)).state, await says(bo)]).toEqual(["closed", ["former: Welcome"]]);
      await refused(bo.tell(chatId, "Hello"), "INBOX_CLOSED");
    });

    it("goes by a block with whoever runs the club in a closed one too", async () => {
      await world.closeClub(clubId);
      await world.block(ana, bo);
      await world.block(cy, ana);
      for (const who of [bo, cy]) await refused(who.room(clubId), "INBOX_NOT_FOUND");
      expect((await ana.room(clubId)).state).toBe("closed");
    });

    it("stays for those who are in it by a block with somebody who ran the club and has left it since", async () => {
      await cy.tell(chatId, "Hello");
      const { messageId } = await ana.tell(chatId, "Welcome");
      await world.closeClub(clubId);
      await world.leaveClub(clubId, ana);
      await world.block(ana, bo);
      await world.block(cy, ana);
      for (const who of [bo, cy]) expect([(await who.room(clubId)).state, await says(who)]).toEqual(["closed", ["cy: Hello"]]);
      expect([await bo.received(), await cy.received()]).toEqual([[messageId], [messageId]]);
    });

    it("goes for somebody by a block with whoever runs the club, whoever makes it, also on the id of a profile before", async () => {
      await world.block(bo, ana);
      await refused(bo.room(clubId), "INBOX_NOT_FOUND");
      await world.close(cy.accountId);
      const again = hands(world, await world.join({ accountId: cy.accountId, displayName: "cy again" }));
      await world.enterClub(clubId, again);
      expect((await again.room(clubId)).state).toBe("open");
      await world.block(ana, cy);
      await refused(again.room(clubId), "INBOX_NOT_FOUND");
      expect((await ana.room(clubId)).state).toBe("open");
    });
  });

  describe("what somebody finds", () => {
    it("begins when they came in, and again when they come back", async () => {
      await bo.tell(chatId, "Before");
      await world.enterClub(clubId, di);
      expect([await says(di), await di.list("chats"), (await di.room(clubId)).unread]).toEqual([[], [], 0]);
      await bo.tell(chatId, "After");
      expect(await says(di)).toEqual(["bo: After"]);
      await world.leaveClub(clubId, bo);
      await world.enterClub(clubId, bo);
      expect(await says(bo)).toEqual([]);
      // It is theirs all the same: a copy of their own data has it, and they can take it back.
      const { messages } = await bo.read({ view: "records" });
      expect(messages.map(({ text }) => text)).toEqual(["Before", "After"]);
      expect((await bo.drop(messages[0].messageId)).outcome).toBe("done");
      expect(await says(ana)).toEqual(["bo: removed", "bo: After"]);
    });

    it("leaves out a person who is blocked either way, muted or without consent, and says nothing of it", async () => {
      await cy.tell(chatId, "One");
      const before = [await ana.chat(chatId), await bo.list("chats")];
      await world.block(bo, cy);
      const { at } = await bo.room(clubId), two = await cy.tell(chatId, "Two");
      // Neither the time of the room nor an answer about that message tells that there is one.
      expect((await bo.room(clubId)).at).toBe(at);
      await refused(bo.see(chatId, two.messageId), "INBOX_NOT_FOUND");
      await bo.tell(chatId, "Three");
      expect((await bo.room(clubId)).at).toBe((await bo.chat(chatId)).messages.at(-1)!.at);
      expect([await says(ana), await says(bo), await says(cy)]).toEqual([["cy: One", "cy: Two", "bo: Three"], ["bo: Three"], ["cy: One", "cy: Two"]]);
      expect([await bo.list("chats"), (await bo.room(clubId)).unread, (await cy.room(clubId)).unread]).toEqual([["Three open"], 0, 0]);
      await world.block(bo, cy, false);
      await world.mute(bo, cy);
      expect([await says(bo), (await cy.room(clubId)).unread]).toEqual([["bo: Three"], 1]);
      await world.mute(bo, cy, false);
      await world.set(cy.accountId, { consent: "withdrawn" });
      expect([await says(bo), await says(cy)]).toEqual([["bo: Three"], ["hidden: One", "hidden: Two", "bo: Three"]]);
      await world.set(cy.accountId, { consent: "given" });
      expect(before).toEqual([expect.objectContaining({ next: null }), ["One open"]]);
      expect(await says(bo)).toEqual(["cy: One", "cy: Two", "bo: Three"]);
    });

    it("keeps the messages of a profile that has closed, without the name, and what stood between two people then stays", async () => {
      await cy.tell(chatId, "One");
      await world.block(bo, cy);
      await world.close(cy.accountId);
      expect([await says(ana), await says(bo)]).toEqual([["former: One"], []]);
      await world.block(bo, cy, false);
      expect(await says(bo)).toEqual([]);
      // A block that comes later would tell whose profile it was.
      await world.block(ana, cy);
      await world.mute(ana, cy);
      expect([await says(ana), (await ana.room(clubId)).unread]).toEqual([["former: One"], 1]);
    });

    it("names nobody while an account is turned off, and a block or a mute then counts as at any other time", async () => {
      await cy.tell(chatId, "One");
      await world.set(cy.accountId, { turnedOff: true });
      expect([await says(ana), await says(bo)]).toEqual([["former: One"], ["former: One"]]);
      await world.block(ana, cy);
      await world.mute(bo, cy);
      expect([await says(ana), await says(bo)]).toEqual([[], []]);
      await world.mute(bo, cy, false);
      await world.set(cy.accountId, { turnedOff: false });
      expect([await says(ana), await says(bo)]).toEqual([[], ["cy: One"]]);
    });

    it("keeps what was deleted or hidden as removed, with the name", async () => {
      const first = await bo.tell(chatId, "One"), second = await cy.tell(chatId, "Two");
      await bo.drop(first.messageId);
      await world.hide(second.messageId);
      expect([await says(ana), await ana.list("chats"), (await ana.room(clubId)).unread]).toEqual([["bo: removed", "cy: removed"], ["removed open"], 0]);
      await refused(ana.drop(second.messageId), "INBOX_NOT_FOUND");
    });
  });

  describe("writing", () => {
    it("takes photos and a wine at once, and asks the writer's standing first", async () => {
      const wine = await world.addWine(), photos = [{ mediaId: await world.addPhoto(bo.accountId), description: null }];
      await bo.tell(chatId, null, { wine, photos });
      expect((await ana.chat(chatId)).messages).toMatchObject([{ wine: { ...wine, producer: "Clos Exemple" }, photos }]);
      await refused(ana.tell(chatId, null, { photos }), "MEDIA_NOT_FOUND");
      await world.hide(wine.wineId);
      await refused(ana.tell(chatId, null, { wine }), "INBOX_WINE_NOT_FOUND");
      await world.set(di.accountId, { suspended: true });
      await refused(di.tell(chatId, "Hello"), "SAFETY_SUSPENDED");
      await world.switchOn(false);
      for (const who of [ana, cy]) await refused(who.tell(chatId, "Hello"), "SAFETY_NOT_OPEN");
      expect(await says(cy)).toEqual(["bo: null"]);
    });

    it("counts as a message and never as a request, and a key sends once", async () => {
      const key = crypto.randomUUID();
      const first = await bo.tell(chatId, "0", {}, key);
      expect(await bo.tell(chatId, "0", {}, key)).toEqual({ ...first, replayed: true });
      const photos = [{ mediaId: crypto.randomUUID(), description: null }];
      await refused(bo.tell(chatId, null, { photos }), "MEDIA_NOT_FOUND");
      for (let sent = 1; sent < INBOX_HOURLY_ALLOWANCES.message; sent += 1) await bo.tell(chatId, String(sent));
      for (const extras of [{}, { photos }]) await refused(bo.tell(chatId, "More", extras), "SAFETY_SLOW_DOWN");
      await cy.tell(chatId, "Mine");
      const newest = await cy.chat(chatId);
      expect([newest.messages.length, newest.messages.at(-1), newest.chat.unread]).toEqual([INBOX_PAGE, expect.objectContaining({ text: "Mine" }), 100]);
      const older = await cy.chat(chatId, newest.next ?? "");
      expect(older.messages.at(-1)!.at < newest.messages[0].at).toBe(true);
    });

    it("doesn't go out under a new profile", async () => {
      await world.close(bo.accountId);
      const again = hands(world, await world.join({ accountId: bo.accountId, displayName: "bo again" }));
      await world.enterClub(clubId, again);
      await refused(again.run({ kind: "send", to: { kind: "room", chatId, from: bo.memberId }, text: "Hello", wine: null, photos: [] }), "INBOX_PROFILE_CHANGED");
      await again.tell(chatId, "Hello");
      expect(await says(ana)).toEqual(["bo again: Hello"]);
    });
  });

  it("has a mark for each person, and stands in the list by what that person finds", async () => {
    await bo.write(ana, "Hi");
    const { messageId } = await cy.tell(chatId, "One");
    expect([await ana.list("chats"), await ana.counts(), await bo.counts()]).toEqual([["One open"], [1, 1, 0], [1, 0, 0]]);
    expect([(await ana.see(chatId, messageId)).outcome, (await ana.see(chatId, messageId)).outcome]).toEqual(["done", "unchanged"]);
    expect([await ana.counts(), await bo.counts()]).toEqual([[0, 1, 0], [1, 0, 0]]);
    await refused(di.see(chatId, messageId), "INBOX_NOT_FOUND");
    await ana.accept((await ana.read({ view: "requests" })).rows[0].chatId);
    expect(await ana.list("chats")).toEqual(["One open", "Hi open"]);
    await world.block(ana, di);
    await ana.write(bo, "Hello");
    expect(await ana.list("chats")).toEqual(["Hello open", "One open"]);
  });

  describe("what is kept for a report", () => {
    it("is what was taken from somebody, and nothing that they still find or walked away from", async () => {
      const one = await cy.tell(chatId, "One"), own = await bo.tell(chatId, "Two");
      expect(await bo.received()).toEqual([]);
      await world.leaveClub(clubId, bo, "others");
      await world.leaveClub(clubId, cy);
      expect([await bo.received(), await cy.received()]).toEqual([[one.messageId], []]);
      expect((await bo.read({ view: "received" })).rows).toMatchObject([{ memberId: cy.memberId }]);
      // Coming back changes nothing for the time before.
      await world.enterClub(clubId, bo);
      expect(await bo.received()).toEqual([one.messageId]);
      await world.later(24 * CLUB_REPORT_DAYS);
      expect(await bo.received()).toEqual([]);
      expect(own.chatId).toBe(chatId);
    });

    it("has what a block, a withdrawn consent or a hidden club takes away, and nothing that was written after the block", async () => {
      const one = await cy.tell(chatId, "One");
      await world.block(cy, bo);
      const two = await cy.tell(chatId, "Two");
      expect(await bo.received()).toEqual([one.messageId]);
      await world.block(cy, bo, false);
      expect([await bo.received(), await says(bo)]).toEqual([[], ["cy: One", "cy: Two"]]);
      await world.set(cy.accountId, { consent: "withdrawn" });
      expect(await bo.received()).toEqual([two.messageId, one.messageId]);
      await world.set(cy.accountId, { consent: "given" });
      await world.hide(clubId);
      expect(await bo.received()).toEqual([two.messageId, one.messageId]);
      await cy.drop(two.messageId);
      expect(await bo.received()).toEqual([one.messageId]);
    });

    it("goes by the first block that stands, and not by how long somebody was in the club", async () => {
      const one = await cy.tell(chatId, "One");
      await world.block(bo, cy);
      await cy.tell(chatId, "Two");
      await world.block(cy, bo);
      await world.block(bo, cy);
      expect(await bo.received()).toEqual([one.messageId]);
      await world.later(24 * (INBOX_RECEIVED_DAYS + 1));
      const late = await ana.tell(chatId, "Three");
      await world.leaveClub(clubId, bo, "others");
      expect(await bo.received()).toEqual([late.messageId]);
      // A name that a moderator hid can still be reported.
      await world.set(ana.accountId, { nameHidden: true });
      expect((await bo.read({ view: "received" })).rows).toMatchObject([{ memberId: ana.memberId }]);
    });

    it("has what stood before a block with the one who runs the club put them out", async () => {
      const one = await ana.tell(chatId, "One");
      await world.block(ana, bo);
      await ana.tell(chatId, "Two");
      await refused(bo.chat(chatId), "INBOX_NOT_FOUND");
      expect(await bo.received()).toEqual([one.messageId]);
      await world.block(ana, bo, false);
      await refused(bo.chat(chatId), "INBOX_NOT_FOUND");
      expect(await bo.received()).toEqual([one.messageId]);
    });

    it("counts a mute once the profile has closed, because it can't be undone any more", async () => {
      const one = await cy.tell(chatId, "One");
      await world.mute(bo, cy);
      expect(await bo.received()).toEqual([]);
      await world.close(cy.accountId);
      expect((await bo.read({ view: "received" })).rows).toMatchObject([{ messageId: one.messageId, memberId: null }]);
      expect(await ana.received()).toEqual([]);
    });
  });
}

describe("the fake's rooms", () => roomRules(() => createInboxWorld()));
