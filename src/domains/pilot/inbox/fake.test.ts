import { beforeEach, describe, expect, it } from "vitest";

import { createInboxWorld, type InboxWorld } from "./fake";
import { hands, refused, type Hands } from "./fake-hands";
import { INBOX_COUNT_MAX, INBOX_HOURLY_ALLOWANCES, INBOX_PAGE, INBOX_RECEIVED_DAYS } from "./port";

/**
 * The rules of chats in `port.ts`. The real adapter's live test will run the same ones on the local database. They ask for
 * nothing that the port leaves open.
 */
function chatRules(createWorld: () => InboxWorld | Promise<InboxWorld>) {
  let world: InboxWorld;
  let [ana, bo, cy]: Hands[] = [];
  beforeEach(async () => {
    world = await createWorld();
    [ana, bo, cy] = await Promise.all([1, 2, 3].map(async () => hands(world, await world.join())));
  });
  /** A chat where both have said yes. */
  async function talk(one = ana, other = bo): Promise<string> {
    const { chatId } = await one.write(other, "Hello");
    await other.accept(chatId);
    return chatId;
  }

  describe("a first message", () => {
    it("is a request to somebody who doesn't follow the writer, and a chat at once to somebody who does", async () => {
      expect(await ana.with(bo)).toMatchObject({ chatId: null, message: "as_request", other: { state: "member", memberId: bo.memberId } });
      const { chatId, state } = await ana.write(bo, "Hello");
      expect(state).toBe("waiting");
      expect([await ana.list("chats"), await ana.list("requests"), await bo.list("chats"), await bo.list("requests")]).toEqual([["Hello waiting"], [], [], ["Hello request"]]);
      expect([await ana.with(bo), await bo.with(ana)]).toMatchObject([{ chatId, message: "wait" }, { chatId, message: "at_once" }]);

      await world.follow(cy, ana, "asked");
      expect(await ana.with(cy)).toMatchObject({ message: "as_request" });
      await world.follow(cy, ana);
      expect(await ana.with(cy)).toMatchObject({ message: "at_once" });
      const second = await ana.write(cy, "Hi");
      expect(second.state).toBe("open");
      expect([await cy.list("chats"), await cy.list("requests")]).toEqual([["Hi open"], []]);
      // Following somebody doesn't make them take my messages.
      expect((await cy.with(ana)).message).toBe("at_once");
      await world.follow(ana, bo);
      expect((await ana.with(bo)).message).toBe("wait");
      await refused(ana.reply(chatId, "Hello?"), "INBOX_REQUEST_WAITS");
      expect(await ana.list("chats")).toEqual(["Hi open", "Hello waiting"]);
      // Nor does it answer a request that waits already.
      await world.follow(bo, ana);
      expect([await ana.list("chats"), await bo.list("requests")]).toEqual([["Hi open", "Hello waiting"], ["Hello request"]]);
      expect((await ana.with(bo)).message).toBe("wait");
    });

    it("may carry photos to a follower, also one whose page is private once there is a chat", async () => {
      await world.follow(bo, ana);
      const photos = [{ mediaId: await world.addPhoto(ana.accountId), description: null }];
      const { chatId, state } = await ana.write(bo, null, { photos });
      expect(state).toBe("open");
      expect((await bo.chat(chatId)).messages).toMatchObject([{ photos }]);
      await world.follow(cy, ana);
      await world.setAudience(cy, "only_me");
      await refused(ana.write(cy, "Hello"), "INBOX_NOT_FOUND");
      await refused(ana.with(cy), "INBOX_NOT_FOUND");
    });

    it("carries no photo and shows no read mark before a yes", async () => {
      const photos = await Promise.all(["The label", "The cork", "The glass", "The table"].map(async (description) => ({ mediaId: await world.addPhoto(ana.accountId), description })));
      await refused(ana.write(bo, "Look", { photos }), "INBOX_PHOTOS_LATER");
      const { chatId, messageId } = await ana.write(bo, "Hello");
      expect((await bo.see(chatId, messageId)).outcome).toBe("unchanged");
      expect((await ana.chat(chatId)).seenByOther).toBeNull();
      expect((await bo.chat(chatId)).chat).toMatchObject({ state: "request", unread: 0 });
      await bo.accept(chatId);
      expect((await ana.chat(chatId)).seenByOther).toBeNull();
      await bo.see(chatId, messageId);
      expect((await ana.chat(chatId)).seenByOther).toBe(messageId);
      await ana.reply(chatId, null, { photos });
      expect((await bo.chat(chatId)).messages.at(-1)).toMatchObject({ text: null, photos });
    });

    it("leaves the yes to the one who was asked, and holds a replaced first message to every rule of a first one", async () => {
      const photos = [{ mediaId: await world.addPhoto(ana.accountId), description: null }];
      const { chatId, messageId, at } = await ana.write(bo, "Hello");
      await world.follow(ana, bo);
      expect([(await ana.accept(chatId)).outcome, await bo.list("requests")]).toEqual(["unchanged", ["Hello request"]]);
      await ana.drop(messageId);
      expect([await ana.list("chats"), await bo.list("requests"), (await ana.chat(chatId)).chat.at]).toEqual([["removed waiting"], [], at]);
      await refused(ana.write(bo, "Look", { photos }), "INBOX_PHOTOS_LATER");
      await world.setAudience(bo, "only_me");
      await refused(ana.write(bo, "Hello?"), "INBOX_NOT_FOUND");
      await world.setAudience(bo, "members");
      for (let sent = 1; sent < INBOX_HOURLY_ALLOWANCES.message_request; sent += 1) await ana.drop((await ana.write(bo, "Again")).messageId);
      await refused(ana.write(bo, "Again"), "SAFETY_SLOW_DOWN");
      // A chat that needs no yes is no request.
      await world.follow(cy, ana);
      expect((await ana.write(cy, "Hello")).state).toBe("open");
    });

    it("counts writing back as a yes, by either way in", async () => {
      const first = await ana.write(bo, "Hello");
      expect(await bo.write(ana, "Hi")).toMatchObject({ chatId: first.chatId, state: "open" });
      const second = await cy.write(bo, "Hello");
      expect(await bo.reply(second.chatId, "Hi")).toMatchObject({ state: "open" });
      expect([await bo.list("requests"), await bo.list("chats")]).toEqual([[], ["Hi open", "Hi open"]]);
    });

    it("makes one chat when two people write to each other at once", async () => {
      const [one, other] = await Promise.all([ana.write(bo, "Hello"), bo.write(ana, "Hi")]);
      expect(one.chatId).toBe(other.chatId);
      expect((await ana.says(one.chatId)).sort()).toEqual(["Hello", "Hi"]);
      expect((await ana.chat(one.chatId)).chat.state).toBe("open");
    });

    it("goes only to somebody whose page the writer can open, and doesn't say why not", async () => {
      await refused(ana.write({ accountId: "", memberId: crypto.randomUUID() }, "Hello"), "INBOX_NOT_FOUND");
      await refused(ana.write(ana, "Hello"), "INBOX_SELF");
      await refused(ana.with(ana), "INBOX_NOT_FOUND");
      const hide = async () => { await refused(ana.write(bo, "Hello"), "INBOX_NOT_FOUND"); await refused(ana.with(bo), "INBOX_NOT_FOUND"); };
      await world.setAudience(bo, "only_me");
      await hide();
      await world.setAudience(bo, "followers");
      await world.set(bo.accountId, { nameHidden: true });
      await hide();
      await world.set(bo.accountId, { nameHidden: false, consent: "withdrawn" });
      await hide();
      await world.set(bo.accountId, { consent: "outdated" });
      await ana.write(bo, "Hello");
      // A chat that stands goes on, whoever may open the page now.
      await world.set(bo.accountId, { consent: "given" });
      await bo.write(ana, "Hi");
      await world.setAudience(bo, "only_me");
      await world.set(bo.accountId, { nameHidden: true, suspended: true });
      await ana.write(bo, "Still here");
      expect(await ana.list("chats")).toEqual(["Still here open"]);
      await world.set(bo.accountId, { nameHidden: false });
      expect(await ana.with(bo)).toMatchObject({ message: "at_once", other: { state: "member" } });
    });

    it("gives no lasting view of a name: who has not answered shows it only on a page that can be opened", async () => {
      const [toBo, toCy] = [await ana.write(bo, "Hello"), await ana.write(cy, "Hello")];
      await bo.leave(toBo.chatId);
      for (const [to, { chatId }] of [[bo, toBo], [cy, toCy]] as const) {
        expect((await ana.chat(chatId)).chat.other.state).toBe("member");
        await world.setAudience(to, "only_me");
        const hidden = { state: "hidden", memberId: to.memberId };
        expect([(await ana.chat(chatId)).chat, await ana.with(to)]).toMatchObject([{ state: "waiting", other: hidden }, { message: "wait", other: hidden }]);
      }
      // The one who was asked sees who asks.
      await world.setAudience(ana, "only_me");
      expect((await cy.chat(toCy.chatId)).chat.other).toMatchObject({ state: "member", memberId: ana.memberId });
      await cy.accept(toCy.chatId);
      expect((await ana.chat(toCy.chatId)).chat.other.state).toBe("member");
    });
  });

  describe("a no", () => {
    it("is never told to the one who wrote, who sees what they would see without an answer", async () => {
      const [toBo, toCy] = [await ana.write(bo, "Hello"), await ana.write(cy, "Hello")];
      expect((await bo.leave(toBo.chatId)).outcome).toBe("done");
      const seen = async (to: Hands, chatId: string) => {
        const [{ chat, seenByOther }, { message }] = [await ana.chat(chatId), await ana.with(to)];
        return [chat.state, chat.unread, seenByOther, message];
      };
      expect(await seen(bo, toBo.chatId)).toEqual(await seen(cy, toCy.chatId));
      for (const to of [bo, cy]) await refused(ana.write(to, "Hello?"), "INBOX_REQUEST_WAITS");
      expect(await bo.list("requests")).toEqual([]);
      await refused(bo.chat(toBo.chatId), "INBOX_NOT_FOUND");
      await refused(bo.accept(toBo.chatId), "INBOX_NOT_FOUND");
    });

    it("can't be got round by deleting or leaving, and the writer sees no difference", async () => {
      const toBo = await ana.write(bo, "Hello"), toCy = await ana.write(cy, "Hello");
      await bo.leave(toBo.chatId);
      for (const [to, first] of [[bo, toBo], [cy, toCy]] as const) {
        await ana.drop(first.messageId);
        expect(await ana.with(to)).toMatchObject({ chatId: first.chatId, message: "as_request" });
        expect(await ana.write(to, "Hello again")).toMatchObject({ chatId: first.chatId, state: "waiting" });
        expect(await ana.says(first.chatId)).toEqual(["removed", "Hello again"]);
        await refused(ana.write(to, "Hello?"), "INBOX_REQUEST_WAITS");
        // Twice, so that the second no comes from a chat that was never answered itself.
        for (const text of ["Once more", "And again"]) {
          await ana.leave((await ana.read({ view: "chats" })).rows.find(({ other }) => "memberId" in other && other.memberId === to.memberId)!.chatId);
          expect(await ana.with(to)).toMatchObject({ chatId: null, message: "as_request" });
          const { chatId, state } = await ana.write(to, text);
          expect([state, await ana.says(chatId)]).toEqual(["waiting", [text]]);
          expect(await ana.with(to)).toMatchObject({ chatId, message: "wait" });
        }
        await refused(ana.reply(first.chatId, "Hello"), "INBOX_NOT_FOUND");
      }
      expect([await bo.list("requests"), await bo.counts(), await bo.received()]).toEqual([[], [0, 0, 0], []]);
      expect(await cy.list("requests")).toEqual(["And again request"]);
      expect(await bo.write(ana, "Hi")).toMatchObject({ state: "open" });
    });

    it("goes for a newer request too when it was given on an older one", async () => {
      const first = await ana.write(bo, "One");
      await ana.leave(first.chatId);
      const second = await ana.write(bo, "Two");
      expect((await bo.leave(first.chatId)).outcome).toBe("done");
      expect([await bo.list("requests"), await ana.list("chats")]).toEqual([[], ["Two waiting"]]);
      await ana.leave(second.chatId);
      await ana.write(bo, "Three");
      expect(await bo.list("requests")).toEqual([]);
      expect((await bo.leave(first.chatId)).outcome).toBe("unchanged");
      // Leaving a chat that had been said yes to is no such no.
      const ended = await talk(ana, cy);
      await ana.leave(ended);
      await ana.write(cy, "Me again");
      await cy.leave(ended);
      expect(await cy.list("requests")).toEqual(["Me again request"]);
    });

    it("given as a no ends only what has no answer yet: a yes from another device stands, and the no reaches a newer request", async () => {
      const { chatId } = await ana.write(bo, "Hello");
      await bo.accept(chatId);
      await refused(bo.sayNo(chatId), "INBOX_ANSWERED");
      expect([await ana.list("chats"), await bo.list("chats")]).toEqual([["Hello open"], ["Hello open"]]);
      const first = await cy.write(bo, "One");
      await cy.leave(first.chatId);
      const second = await cy.write(bo, "Two");
      const key = crypto.randomUUID();
      expect(await bo.sayNo(first.chatId, key)).toMatchObject({ outcome: "done", replayed: false });
      expect(await bo.sayNo(first.chatId, key)).toMatchObject({ outcome: "done", replayed: true });
      expect(await bo.list("requests")).toEqual([]);
      await refused(bo.chat(second.chatId), "INBOX_NOT_FOUND");
      // The same as before for the one who was refused.
      expect((await cy.chat(second.chatId)).chat.state).toBe("waiting");
    });

    it("says nothing about a chat they had said yes to, and counts once", async () => {
      const first = await ana.write(bo, "One");
      await ana.leave(first.chatId);
      const second = await ana.write(bo, "Two");
      await bo.accept(second.chatId);
      expect((await bo.leave(first.chatId)).outcome).toBe("done");
      expect(await ana.list("chats")).toEqual(["Two open"]);
      await ana.leave(second.chatId);
      await ana.write(bo, "Three");
      // Sent a second time, it doesn't turn down what came since.
      expect((await bo.leave(first.chatId)).outcome).toBe("unchanged");
      expect(await bo.list("requests")).toEqual(["Three request"]);
    });

    it("ends only when that person writes, whoever follows whom before or after", async () => {
      await world.follow(cy, ana);
      const toBo = await ana.write(bo, "Hello");
      await world.follow(bo, ana);
      await bo.leave(toBo.chatId);
      const seen = async () => [await ana.list("chats"), (await ana.with(bo)).message];
      expect(await seen()).toEqual([["Hello waiting"], "wait"]);
      await world.follow(bo, ana, false);
      await world.follow(bo, ana);
      expect(await seen()).toEqual([["Hello waiting"], "wait"]);
      await refused(ana.write(bo, "Hello?"), "INBOX_REQUEST_WAITS");
      expect(await bo.write(ana, "I changed my mind")).toMatchObject({ chatId: toBo.chatId, state: "open" });
      expect(await bo.says(toBo.chatId)).toEqual(["Hello", "I changed my mind"]);
      // From then on it is as if there had been no no.
      await ana.leave(toBo.chatId);
      expect((await ana.write(bo, "Me again")).state).toBe("open");
    });
  });

  describe("leaving", () => {
    it("closes the chat for one and lets the other read on, and a new message starts a new chat", async () => {
      const chatId = await talk();
      await bo.leave(chatId);
      expect((await bo.leave(chatId)).outcome).toBe("unchanged");
      await refused(bo.chat(chatId), "INBOX_NOT_FOUND");
      expect(await bo.list("chats")).toEqual([]);
      expect(await ana.list("chats")).toEqual(["Hello closed"]);
      expect(await ana.says(chatId)).toEqual(["Hello"]);
      await refused(ana.reply(chatId, "Are you there?"), "INBOX_CLOSED");
      const again = await ana.write(bo, "Are you there?");
      expect(again.state).toBe("waiting");
      expect(again.chatId).not.toBe(chatId);
      expect(await bo.says(again.chatId)).toEqual(["Are you there?"]);
      expect(await ana.with(bo)).toMatchObject({ chatId: again.chatId, message: "wait" });
    });

    it("counts for somebody who follows the other too: what comes next is a request", async () => {
      await world.follow(bo, ana);
      const first = await ana.write(bo, "Hello");
      await bo.leave(first.chatId);
      const second = await ana.write(bo, "Hello?");
      expect(second.state).toBe("waiting");
      expect(second.chatId).not.toBe(first.chatId);
      expect([await bo.list("chats"), await bo.list("requests")]).toEqual([[], ["Hello? request"]]);
      // It holds through later chats as well.
      expect((await ana.with(bo)).message).toBe("wait");
    });

    it("takes a request away from the one who was asked, whose own message then starts a new chat", async () => {
      const { chatId } = await ana.write(bo, "Hello");
      await ana.leave(chatId);
      expect(await bo.list("requests")).toEqual([]);
      await refused(bo.accept(chatId), "INBOX_NOT_FOUND");
      const back = await bo.write(ana, "Did you write?");
      expect(back.state).toBe("waiting");
      expect(back.chatId).not.toBe(chatId);
      expect(await ana.says(back.chatId)).toEqual(["Did you write?"]);
    });

    it("never brings back a request that its writer took away, whichever way a chat begins after it", async () => {
      const dee = hands(world, await world.join());
      for (const to of [bo, cy, dee]) await ana.leave((await ana.write(to, "I regret this")).chatId);
      await world.follow(bo, ana);
      const { chatId, state } = await ana.write(bo, "Thanks for the follow");
      expect([state, await bo.says(chatId)]).toEqual(["waiting", ["Thanks for the follow"]]);
      expect(await cy.says(await world.openChat(ana, cy))).toEqual([]);
      expect(await dee.says(await world.openChat(dee, ana))).toEqual([]);
    });

    it("happens to every chat when the profile closes, and joining again brings none back", async () => {
      const chatId = await talk();
      const waiting = await cy.write(bo, "Hello");
      await bo.reply(chatId, "Goodbye");
      await world.close(bo.accountId);
      await refused(bo.read({ view: "chats" }), "PEOPLE_NOT_JOINED");
      for (const id of [chatId, waiting.chatId]) {
        const reader = id === chatId ? ana : cy;
        expect((await reader.chat(id)).chat).toMatchObject({ state: "closed", other: { state: "former" } });
        await refused(reader.reply(id, "Hello?"), "INBOX_CLOSED");
      }
      expect(await ana.says(chatId)).toEqual(["Hello", "Goodbye"]);
      await refused(ana.write(bo, "Hello?"), "INBOX_NOT_FOUND");
      const back = hands(world, await world.join({ accountId: bo.accountId }));
      expect(await back.list("chats")).toEqual([]);
      await refused(back.chat(chatId), "INBOX_NOT_FOUND");
      expect((await ana.write(back, "Welcome back")).chatId).not.toBe(chatId);
    });

    it("leaves nothing behind that tells who a former member is now", async () => {
      const chatId = await talk();
      await bo.see(chatId, (await ana.reply(chatId, "Bye")).messageId);
      await bo.reply(chatId, "Goodbye");
      await world.close(bo.accountId);
      expect((await ana.chat(chatId)).seenByOther).toBeNull();
      const seen = async () => [await ana.chat(chatId), await ana.read({ view: "chats" }), await ana.counts()];
      const before = await seen();
      const back = hands(world, await world.join({ accountId: bo.accountId }));
      for (const [by, of] of [[ana, back], [back, ana]]) {
        for (const act of [world.block, world.mute]) {
          await act(by, of);
          expect(await seen()).toEqual(before);
          await act(by, of, false);
        }
      }
      await world.set(back.accountId, { consent: "withdrawn", nameHidden: true });
      expect(await seen()).toEqual(before);
    });

    it("lets no message of the old profile go out again from the new one, though its key is gone", async () => {
      await world.follow(bo, ana);
      const key = crypto.randomUUID();
      await ana.write(bo, "Hello", {}, key);
      await world.close(ana.accountId);
      const again = hands(world, await world.join({ accountId: ana.accountId }));
      await refused(ana.write(bo, "Hello", {}, key), "INBOX_PROFILE_CHANGED");
      await refused(ana.write(bo, "Hello"), "INBOX_PROFILE_CHANGED");
      expect(await bo.list("chats")).toEqual(["Hello closed"]);
      expect((await again.with(bo)).from).toBe(again.memberId);
      await again.write(bo, "Hello");
      expect([await bo.list("chats"), await bo.list("requests")]).toEqual([["Hello closed"], ["Hello request"]]);
    });

    it("ends a mute and a no in what is left behind: nothing there is new, and a new profile may ask again", async () => {
      const chatId = await talk();
      await world.mute(ana, bo);
      await bo.reply(chatId, "Goodbye");
      const toCy = await bo.write(cy, "Hello");
      await cy.leave(toCy.chatId);
      await world.close(bo.accountId);
      expect((await ana.chat(chatId)).chat).toMatchObject({ state: "closed", unread: 0 });
      const back = hands(world, await world.join({ accountId: bo.accountId }));
      await back.write(cy, "Hello again");
      expect(await cy.list("requests")).toEqual(["Hello again request"]);
    });

    it("keeps a chat away that was blocked when the profile closed, also after an unblock", async () => {
      const chatId = await talk();
      const { messageId } = await bo.reply(chatId, "Goodbye");
      await world.block(bo, ana);
      await world.close(bo.accountId);
      const back = await world.join({ accountId: bo.accountId });
      await world.block(back, ana, false);
      await refused(ana.chat(chatId), "INBOX_NOT_FOUND");
      expect(await ana.list("chats")).toEqual([]);
      expect(await ana.received()).toEqual([messageId]);
    });

    it("ends a request to a profile that is gone, and says so", async () => {
      await ana.write(bo, "Hello");
      await world.close(bo.accountId);
      const back = hands(world, await world.join({ accountId: bo.accountId }));
      await refused(ana.write(bo, "Hello?"), "INBOX_NOT_FOUND");
      expect((await ana.write(back, "Hello again")).state).toBe("waiting");
      // One's own earlier profile is still oneself.
      await refused(back.write(bo, "Hello"), "INBOX_SELF");
      await refused(back.with(bo), "INBOX_NOT_FOUND");
    });
  });

  describe("other people", () => {
    it("get nothing of a chat that isn't theirs, and the same answer as for no chat", async () => {
      const chatId = await talk();
      const { messageId } = await ana.reply(chatId, "Between us");
      for (const id of [chatId, crypto.randomUUID()]) {
        const tries = [() => cy.chat(id), () => cy.reply(id, "Hi"), () => cy.accept(id), () => cy.leave(id), () => cy.see(id, messageId)];
        for (const attempt of tries) await refused(attempt(), "INBOX_NOT_FOUND");
      }
      for (const by of [cy, bo]) await refused(by.drop(messageId), "INBOX_NOT_FOUND");
      expect([await cy.list("chats"), await cy.list("requests"), await cy.counts()]).toEqual([[], [], [0, 0, 0]]);
      expect((await cy.read({ view: "records" })).messages).toEqual([]);
    });

    it("can't mark a chat with a message of another one", async () => {
      const [chatId, elsewhere] = [await talk(), await talk(cy, bo)];
      const { messageId } = await cy.reply(elsewhere, "Hi");
      await refused(bo.see(chatId, messageId), "INBOX_NOT_FOUND");
    });
  });

  describe("a block", () => {
    it("closes the chat to both at once, whoever made it, and an unblock brings it back", async () => {
      const chatId = await talk();
      const { messageId } = await ana.reply(chatId, "One more");
      await bo.write(cy, "Hello");
      for (const [by, of] of [[ana, bo], [bo, ana]]) {
        await world.block(by, of);
        for (const [me, them] of [[ana, bo], [bo, ana]]) {
          const tries = [() => me.chat(chatId), () => me.reply(chatId, "Hi"), () => me.write(them, "Hi"), () => me.with(them), () => me.see(chatId, messageId), () => me.accept(chatId)];
          for (const attempt of tries) await refused(attempt(), "INBOX_NOT_FOUND");
        }
        expect([await ana.list("chats"), await bo.list("chats")]).toEqual([[], ["Hello waiting"]]);
        expect(await bo.counts()).toEqual([0, 0, 0]);
        await world.block(by, of, false);
      }
      expect(await bo.says(chatId)).toEqual(["Hello", "One more"]);
      expect(await bo.counts()).toEqual([1, 0, 0]);
    });

    it("takes a request off the list, and never stops a person from leaving or deleting", async () => {
      const { chatId, messageId } = await ana.write(bo, "Hello");
      await world.block(bo, ana);
      expect([await bo.list("requests"), await bo.counts()]).toEqual([[], [0, 0, 0]]);
      expect((await ana.drop(messageId)).outcome).toBe("done");
      expect((await bo.leave(chatId)).outcome).toBe("done");
    });

    it("ends the follows between the two for good, also on an id that one of them had before", async () => {
      await world.close(bo.accountId);
      const again = hands(world, await world.join({ accountId: bo.accountId }));
      await world.follow(again, ana);
      await world.block(ana, bo);
      await world.block(ana, bo, false);
      await ana.write(again, "Hello");
      expect([await ana.list("chats"), await again.list("requests")]).toEqual([["Hello waiting"], ["Hello request"]]);
    });

    it("and a mute hold for the person, also after they closed their profile and joined again", async () => {
      await world.block(ana, bo);
      await world.mute(ana, cy);
      const [newBo, newCy] = await Promise.all([bo, cy].map(async ({ accountId }) => {
        await world.close(accountId);
        return hands(world, await world.join({ accountId }));
      }));
      await refused(newBo.write(ana, "Hello"), "INBOX_NOT_FOUND");
      await refused(ana.write(newBo, "Hello"), "INBOX_NOT_FOUND");
      await newCy.write(ana, "Hello");
      expect([await ana.list("requests"), await ana.counts()]).toEqual([[], [0, 0, 0]]);
    });
  });

  describe("a mute", () => {
    it("closes nothing, and counts nothing as unread", async () => {
      const chatId = await talk();
      await cy.write(bo, "Hello");
      await world.mute(bo, ana);
      await world.mute(bo, cy);
      await ana.reply(chatId, "Are you there?");
      expect([await bo.list("chats"), await bo.list("requests"), await bo.counts()]).toEqual([["Are you there? open"], [], [0, 0, 0]]);
      await world.mute(bo, cy, false);
      expect(await bo.list("requests")).toEqual(["Hello request"]);
      // It thins out the lists of the one who muted, and nobody else's.
      await bo.reply(chatId, "Later");
      await world.notify({ to: ana, by: bo, kind: "followed" });
      expect(await ana.counts()).toEqual([1, 0, 1]);
    });
  });

  describe("consent, age, suspension and switches", () => {
    it("hides what a person wrote while their consent is withdrawn, and shows it again after a new yes", async () => {
      const chatId = await talk();
      await bo.reply(chatId, "From Bo");
      await world.set(bo.accountId, { consent: "withdrawn" });
      expect(await ana.list("chats")).toEqual(["Hello closed"]);
      await world.set(bo.accountId, { consent: "given" });
      await bo.see(chatId, (await ana.reply(chatId, "From Ana")).messageId);
      await cy.write(ana, "Hello");
      for (const { accountId } of [bo, cy]) await world.set(accountId, { consent: "withdrawn" });
      expect(await ana.chat(chatId)).toMatchObject({ chat: { state: "closed", other: { state: "hidden" }, unread: 0 }, seenByOther: null });
      expect(await ana.says(chatId)).toEqual(["Hello", "From Ana"]);
      expect(await ana.list("requests")).toEqual([]);
      await refused(ana.reply(chatId, "Hello?"), "INBOX_CLOSED");
      await refused(ana.write(bo, "Hello?"), "INBOX_NOT_FOUND");
      await refused(ana.with(bo), "INBOX_NOT_FOUND");
      // They still read, and share nothing new.
      expect(await bo.says(chatId)).toEqual(["Hello", "From Bo", "From Ana"]);
      await refused(bo.reply(chatId, "Hi"), "PEOPLE_CONSENT_NEEDED");
      await world.set(bo.accountId, { consent: "given" });
      expect(await ana.says(chatId)).toEqual(["Hello", "From Bo", "From Ana"]);
      expect((await ana.chat(chatId)).chat.state).toBe("open");
      // For good, once the profile closes like that.
      await world.set(bo.accountId, { consent: "withdrawn" });
      await world.close(bo.accountId);
      expect(await ana.says(chatId)).toEqual(["Hello", "From Ana"]);
    });

    it.each([
      [{ ageConfirmed: false }, "PEOPLE_AGE_NEEDED"], [{ consent: "withdrawn" }, "PEOPLE_CONSENT_NEEDED"],
      [{ consent: "outdated" }, "PEOPLE_CONSENT_NEEDED"], [{ suspended: true }, "SAFETY_SUSPENDED"],
    ] as const)("refuses to send or accept with %o, and never to say no, leave or delete", async (standing, code) => {
      const chatId = await talk();
      const { messageId } = await bo.reply(chatId, "From Bo");
      const [first, second] = [await cy.write(bo, "Hello"), await hands(world, await world.join()).write(bo, "Hello")];
      await world.set(bo.accountId, standing);
      await refused(bo.reply(chatId, "Hi"), code);
      await refused(bo.write(cy, "Hi"), code);
      await refused(bo.accept(first.chatId), code);
      expect((await bo.leave(second.chatId)).outcome).toBe("done");
      expect((await bo.drop(messageId)).outcome).toBe("done");
      // Before anything is said about anybody else: a private page, a person or a chat that isn't there.
      await refused(bo.write(await world.join({ audience: "only_me" }), "Hi"), code);
      await refused(bo.write({ accountId: crypto.randomUUID(), memberId: crypto.randomUUID() }, "Hi"), code);
      await refused(bo.accept(crypto.randomUUID()), code);
      const views = [{ view: "counts" }, { view: "chats" }, { view: "requests" }, { view: "received" }, { view: "notices" }, { view: "with", id: cy.memberId }, { view: "chat", id: chatId }] as const;
      for (const query of views) {
        if ("ageConfirmed" in standing) await refused(bo.read(query), "PEOPLE_AGE_NEEDED");
        else expect((await bo.read(query)).view).toBe(query.view);
      }
      expect((await bo.leave(chatId)).outcome).toBe("done");
    });

    it("ends a chat for as long as the other account is turned off", async () => {
      const chatId = await talk();
      const { messageId, at } = await bo.write(cy, "Hello");
      await world.set(bo.accountId, { turnedOff: true });
      expect(await cy.list("requests")).toEqual([]);
      expect((await cy.read({ view: "received" })).rows).toEqual([{ messageId, at, memberId: null }]);
      expect((await ana.chat(chatId)).chat).toMatchObject({ state: "closed", other: { state: "former" } });
      await refused(ana.reply(chatId, "Hi"), "INBOX_CLOSED");
      for (const by of [ana, cy]) await refused(by.write(bo, "Hi"), "INBOX_NOT_FOUND");
      await world.set(bo.accountId, { turnedOff: false });
      expect((await ana.reply(chatId, "Hi")).state).toBe("open");
    });

    it("lets a chat that is closed be marked as seen, and doesn't offer it for the next message", async () => {
      const chatId = await talk();
      const { messageId } = await bo.reply(chatId, "Goodbye");
      await bo.leave(chatId);
      expect(await ana.counts()).toEqual([1, 0, 0]);
      expect((await ana.see(chatId, messageId)).outcome).toBe("done");
      expect(await ana.counts()).toEqual([0, 0, 0]);
      expect(await ana.with(bo)).toMatchObject({ chatId: null, message: "as_request" });
    });

    it("sends nothing while messages are switched off, and still accepts, reads and leaves", async () => {
      const { chatId } = await ana.write(bo, "Hello");
      await world.switchOn(false);
      // The same for a person who is there, a private page and nobody at all.
      for (const to of [cy, await world.join({ audience: "only_me" }), { accountId: crypto.randomUUID(), memberId: crypto.randomUUID() }]) await refused(ana.write(to, "Hello"), "SAFETY_NOT_OPEN");
      await bo.accept(chatId);
      await refused(bo.reply(chatId, "Hi"), "SAFETY_NOT_OPEN");
      expect(await bo.says(chatId)).toEqual(["Hello"]);
      await bo.leave(chatId);
    });

    it("limits requests by the hour, and a refused one uses nothing", async () => {
      const others = await Promise.all(Array.from({ length: INBOX_HOURLY_ALLOWANCES.message_request + 1 }, () => world.join()));
      const extra = others.pop()!;
      const chatId = await talk(ana, bo);
      for (const other of others.slice(1)) await ana.write(other, "Hello");
      await refused(ana.write(others[1], "Hello?"), "INBOX_REQUEST_WAITS");
      await refused(ana.write(extra, "Hello"), "SAFETY_SLOW_DOWN");
      // Whoever can't be written to is like nobody then too, so that it doesn't tell who has blocked the writer.
      const [alone, blocker, unnamed] = [await world.join({ audience: "only_me" }), await world.join({ audience: "only_me" }), await world.join()];
      await world.block(blocker, ana);
      await world.set(unnamed.accountId, { nameHidden: true });
      for (const to of [alone, blocker, unnamed, { accountId: crypto.randomUUID(), memberId: crypto.randomUUID() }]) await refused(ana.write(to, "Hello"), "INBOX_NOT_FOUND");
      // An open chat goes on.
      await ana.reply(chatId, "Still here");
    });

    it("limits yeses by the hour too, and a second yes to the same request uses nothing", async () => {
      const chatIds: string[] = [];
      for (let asked = 0; asked <= INBOX_HOURLY_ALLOWANCES.accept_chat; asked += 1) chatIds.push((await hands(world, await world.join()).write(bo, "Hello")).chatId);
      const extra = chatIds.pop()!;
      for (const chatId of chatIds) for (const outcome of ["done", "unchanged"]) expect((await bo.accept(chatId)).outcome).toBe(outcome);
      await refused(bo.accept(extra), "SAFETY_SLOW_DOWN");
      expect((await bo.chat(extra)).chat.state).toBe("request");
    });
  });

  describe("a message", () => {
    it("counts a request as a request alone", async () => {
      const chatId = await world.openChat(ana, bo);
      for (let sent = 0; sent < INBOX_HOURLY_ALLOWANCES.message; sent += 1) await ana.reply(chatId, "Hello");
      await refused(ana.reply(chatId, "Hello"), "SAFETY_SLOW_DOWN");
      expect((await ana.write(cy, "Hello")).state).toBe("waiting");
      // And the other way round: requests use up no messages.
      for (let sent = 0; sent < 5; sent += 1) await bo.write(await world.join(), "Hello");
      for (let sent = 0; sent < INBOX_HOURLY_ALLOWANCES.message; sent += 1) await bo.reply(chatId, "Hello");
      await refused(bo.reply(chatId, "Hello"), "SAFETY_SLOW_DOWN");
      await world.later(1);
      await bo.reply(chatId, "Hello");
    });

    it("is sent once, however often it is sent again, and its key takes no other words", async () => {
      const key = crypto.randomUUID();
      const first = await ana.write(bo, "Hello", {}, key);
      expect(first.replayed).toBe(false);
      const both = await Promise.all([ana.write(bo, "Hello", {}, key), ana.write(bo, "Hello", {}, key)]);
      expect(both).toEqual([{ ...first, replayed: true }, { ...first, replayed: true }]);
      await refused(ana.write(bo, "Something else", {}, key), "INBOX_KEY_CONFLICT");
      await refused(ana.run({ kind: "leave", chatId: first.chatId, onlyRequest: false }, key), "INBOX_KEY_CONFLICT");
      expect(await bo.says(first.chatId)).toEqual(["Hello"]);
      // The same key of somebody else is another key.
      expect((await cy.write(bo, "Hello", {}, key)).replayed).toBe(false);
      // Also after it was deleted: it doesn't come back.
      await ana.drop(first.messageId);
      expect(await ana.write(bo, "Hello", {}, key)).toEqual({ ...first, replayed: true });
      expect(await bo.list("requests")).toEqual(["Hello request"]);
    });

    it("is still known by its key after a block, a suspension or the end of the chat", async () => {
      const key = crypto.randomUUID();
      const chatId = await talk();
      const first = await ana.reply(chatId, "Hello?", {}, key);
      const again = async () => expect(await ana.reply(chatId, "Hello?", {}, key)).toEqual({ ...first, replayed: true });
      await bo.leave(chatId);
      await again();
      await world.block(bo, ana);
      await again();
      await world.set(ana.accountId, { suspended: true, ageConfirmed: false });
      await world.switchOn(false);
      await again();
      await refused(ana.reply(chatId, "Something else"), "PEOPLE_AGE_NEEDED");
    });

    it("loses its words, wine and photos for both when its writer deletes it, and keeps its place", async () => {
      const chatId = await talk();
      const wine = await world.addWine();
      const photos = [{ mediaId: await world.addPhoto(ana.accountId), description: null }];
      const { messageId } = await ana.reply(chatId, "Taste this", { wine, photos });
      await bo.reply(chatId, "Lovely");
      expect((await ana.drop(messageId)).outcome).toBe("done");
      expect((await ana.drop(messageId)).outcome).toBe("unchanged");
      for (const reader of [ana, bo]) {
        const { messages } = await reader.chat(chatId);
        expect(messages[1]).toEqual({ state: "removed", messageId, mine: reader === ana, at: messages[1].at });
        expect(JSON.stringify(messages)).not.toMatch(new RegExp(`Taste|${wine.wineId}|${photos[0].mediaId}`));
      }
      expect(JSON.stringify(await ana.read({ view: "records" }))).not.toContain("Taste");
      // The photo went with its last use.
      await refused(ana.reply(chatId, null, { photos }), "MEDIA_NOT_FOUND");
    });

    it("gives the first answer again for a yes, a leave and a deletion too", async () => {
      const { chatId, messageId } = await ana.write(bo, "Hello");
      for (const [by, command] of [[bo, { kind: "accept", chatId }], [ana, { kind: "delete", messageId }], [ana, { kind: "leave", chatId, onlyRequest: false }]] as const) {
        const key = crypto.randomUUID();
        const first = await by.run(command, key);
        expect(first).toMatchObject({ outcome: "done", replayed: false });
        expect(await by.run(command, key)).toEqual({ ...first, replayed: true });
      }
    });

    it("keeps a photo that another message still shows, and leaves out one that is gone", async () => {
      const chatId = await talk();
      const photos = [{ mediaId: await world.addPhoto(ana.accountId), description: null }];
      const [first, second] = [await ana.reply(chatId, "One", { photos }), await ana.reply(chatId, "Two", { photos })];
      await ana.drop(first.messageId);
      expect((await bo.chat(chatId)).messages.at(-1)).toMatchObject({ messageId: second.messageId, photos });
      expect((await ana.read({ view: "records" })).messages.at(-1)).toMatchObject({ photoIds: [photos[0].mediaId] });
      await world.removePhoto(photos[0].mediaId);
      expect((await bo.chat(chatId)).messages.at(-1)).toMatchObject({ messageId: second.messageId, state: "shown", photos: [] });
      expect((await ana.read({ view: "records" })).messages.at(-1)).toMatchObject({ text: "Two", photoIds: [] });
    });

    it("looks the same when a moderator hid it, to its writer too", async () => {
      const chatId = await talk();
      const { messageId } = await ana.reply(chatId, "Rude");
      await world.hide(messageId);
      for (const reader of [ana, bo]) expect(await reader.says(chatId)).toEqual(["Hello", "removed"]);
      expect((await ana.read({ view: "records" })).messages.map(({ text }) => text)).toEqual(["Hello", "Rude"]);
      expect((await bo.chat(chatId)).chat.unread).toBe(1);
      const taken = await ana.reply(chatId, "Never mind");
      await ana.drop(taken.messageId);
      expect((await bo.chat(chatId)).chat).toMatchObject({ unread: 1, at: taken.at });
      const request = await ana.write(cy, "Rude too");
      await world.hide(request.messageId);
      expect([await cy.list("requests"), await cy.counts()]).toEqual([[], [0, 0, 0]]);
      // Nobody says yes to nothing.
      for (const no of [cy.chat(request.chatId), cy.accept(request.chatId), cy.reply(request.chatId, "Yes?")]) await refused(no, "INBOX_NOT_FOUND");
      expect((await ana.chat(request.chatId)).chat.state).toBe("waiting");
      await refused(ana.write(cy, "Rude again"), "INBOX_REQUEST_WAITS");
      expect(await cy.with(ana)).toMatchObject({ chatId: null, message: "at_once" });
      expect(await cy.write(ana, "Who are you?")).toMatchObject({ chatId: request.chatId, state: "open" });
      expect((await ana.drop(request.messageId)).outcome).toBe("done");
    });

    it("shares a wine by its page, and leaves the wine out once the page can't be seen", async () => {
      const chatId = await talk();
      const wine = await world.addWine({ name: "Les Terrasses", vintage: 2019 });
      await ana.reply(chatId, null, { wine });
      expect((await bo.chat(chatId)).messages[1]).toMatchObject({ state: "shown", text: null, wine: { ...wine, name: "Les Terrasses", vintage: 2019 } });
      await ana.reply(chatId, null, { wine: { ...wine, editionId: null } });
      expect((await bo.chat(chatId)).messages[2]).toMatchObject({ wine: { wineId: wine.wineId, editionId: null, vintage: null } });
      const other = await world.addWine();
      for (const wrong of [{ ...wine, wineId: crypto.randomUUID() }, { ...wine, editionId: other.editionId }]) await refused(ana.reply(chatId, "This", { wine: wrong }), "INBOX_WINE_NOT_FOUND");
      await world.hide(wine.wineId);
      await refused(ana.reply(chatId, "This", { wine }), "INBOX_WINE_NOT_FOUND");
      expect((await bo.chat(chatId)).messages).toMatchObject([{ text: "Hello" }, ...[1, 2].map(() => ({ state: "shown", text: null, wine: null }))]);
    });

    it("takes only the writer's own photos, and sends nothing when one is refused", async () => {
      const chatId = await talk();
      const [mine, theirs] = await Promise.all([ana, bo].map(async ({ accountId }) => ({ mediaId: await world.addPhoto(accountId), description: null })));
      await refused(ana.reply(chatId, "Look", { photos: [mine, theirs] }), "MEDIA_NOT_FOUND");
      await refused(ana.reply(chatId, "Look", { photos: [{ ...mine, mediaId: crypto.randomUUID() }] }), "MEDIA_NOT_FOUND");
      // With a wine that is not there either, it is the wine that they hear of.
      await refused(ana.reply(chatId, "Look", { wine: { wineId: crypto.randomUUID(), editionId: null }, photos: [theirs] }), "INBOX_WINE_NOT_FOUND");
      expect(await ana.says(chatId)).toEqual(["Hello"]);
    });
  });

  describe("read marks and counts", () => {
    it("move forward only, and tell the other person how far", async () => {
      const chatId = await talk();
      const sent = [];
      for (const text of ["One", "Two", "Three"]) sent.push((await ana.reply(chatId, text)).messageId);
      expect((await bo.chat(chatId)).chat.unread).toBe(4);
      expect(await bo.counts()).toEqual([1, 0, 0]);
      expect((await bo.see(chatId, sent[1])).outcome).toBe("done");
      expect((await bo.chat(chatId)).chat.unread).toBe(1);
      expect((await bo.see(chatId, sent[0])).outcome).toBe("unchanged");
      expect((await bo.see(chatId, sent[1])).outcome).toBe("unchanged");
      expect((await ana.chat(chatId)).seenByOther).toBe(sent[1]);
      // One's own messages are never unread, and seeing them tells nobody anything new.
      expect((await ana.chat(chatId)).chat.unread).toBe(0);
      const own = await bo.reply(chatId, "Four");
      expect((await bo.chat(chatId)).chat.unread).toBe(1);
      await bo.see(chatId, own.messageId);
      expect((await ana.chat(chatId)).seenByOther).toBe(sent[2]);
      expect(await bo.counts()).toEqual([0, 0, 0]);
      expect((await ana.chat(chatId)).chat.unread).toBe(1);
    });

    it("stop at the most a count can say", async () => {
      const chatId = await talk();
      for (let sent = 0; sent <= INBOX_COUNT_MAX; sent += 1) await ana.reply(chatId, `Message ${sent}`);
      expect((await bo.chat(chatId)).chat.unread).toBe(INBOX_COUNT_MAX);
      const others = await Promise.all(Array.from({ length: INBOX_COUNT_MAX + 1 }, () => world.join()));
      for (const by of others) await world.notify({ to: bo, by, kind: "followed" });
      for (const by of others) await hands(world, by).write(bo, "Hello");
      expect(await bo.counts()).toEqual([1, INBOX_COUNT_MAX, INBOX_COUNT_MAX]);
      const all = [];
      for (let page = await bo.read({ view: "notices" }); ; page = await bo.read({ view: "notices", after: page.next })) {
        all.push(...page.rows);
        if (page.next === null) break;
      }
      expect(new Set(all.map(({ noticeId }) => noticeId)).size).toBe(others.length);
      expect(all).toHaveLength(others.length);
    });
  });

  describe("paging", () => {
    it("loses and repeats no message, also when new ones come in between", async () => {
      const chatId = await talk();
      const sent = ["Hello"];
      const say = async (text: string) => { sent.push(text); await (sent.length % 2 ? ana : bo).reply(chatId, text); };
      for (let index = 0; index < INBOX_PAGE * 2 + 5; index += 1) await say(`Message ${index}`);
      const newest = await ana.chat(chatId);
      expect(newest.messages).toHaveLength(INBOX_PAGE);
      const found = [newest.messages];
      const asOf = [...sent];
      await say("In between");
      for (let next = newest.next; next !== null;) {
        const older = await ana.chat(chatId, next);
        found.unshift(older.messages);
        next = older.next;
      }
      expect(found.flat().map((message) => (message.state === "shown" ? message.text : null))).toEqual(asOf);
      const times = found.flat().map(({ at }) => at);
      expect(new Set(times).size).toBe(times.length);
      expect(times).toEqual([...times].sort());
      await refused(ana.chat(chatId, "yesterday"), "INBOX_REQUEST_INVALID");
    });

    it("lists every chat once, the one with the newest message first", async () => {
      const others = await Promise.all(Array.from({ length: INBOX_PAGE + 2 }, async () => hands(world, await world.join())));
      for (const other of others) await other.write(ana, "Hello");
      const first = await ana.read({ view: "requests" });
      const second = await ana.read({ view: "requests", after: first.next! });
      expect([first.rows.length, second.rows.length, second.next]).toEqual([INBOX_PAGE, 2, null]);
      expect(new Set([...first.rows, ...second.rows].map(({ chatId }) => chatId)).size).toBe(others.length);
      expect((await ana.counts())[1]).toBe(others.length);
      for (const { chatId } of [...first.rows, ...second.rows]) await ana.accept(chatId);
      const [one, two] = [await ana.read({ view: "chats" }), await ana.read({ view: "chats", after: first.next! })];
      expect([...one.rows, ...two.rows].map(({ chatId }) => chatId)).toEqual([...first.rows, ...second.rows].map(({ chatId }) => chatId));
      for (const { chatId } of first.rows.slice(0, 3)) await ana.leave(chatId);
      expect(await ana.list("chats")).toHaveLength(others.length - 3);
      await others[0].write(ana, "Me again");
      expect((await ana.list("chats")).slice(0, 2)).toEqual(["Me again open", "Hello open"]);
    });
  });

  describe("a copy of one's own messages", () => {
    it("comes in pages, and holds what was written before the profile closed and after joining again", async () => {
      const chatId = await world.openChat(ana, bo);
      const sent = Array.from({ length: INBOX_PAGE + 1 }, (_, index) => `Message ${index}`);
      for (const text of sent) await ana.reply(chatId, text);
      await world.close(ana.accountId);
      await hands(world, await world.join({ accountId: ana.accountId })).write(bo, "Back again");
      const first = await ana.read({ view: "records" });
      const second = await ana.read({ view: "records", after: first.next! });
      expect(second.next).toBeNull();
      expect([...first.messages, ...second.messages].map(({ text }) => text)).toEqual([...sent, "Back again"]);
    });

    it("holds everything the person wrote, also in chats they left and under a closed profile, and nobody else's words", async () => {
      const chatId = await talk();
      const wine = await world.addWine();
      await bo.reply(chatId, "First", { wine });
      await bo.drop((await bo.reply(chatId, "Never mind")).messageId);
      await bo.leave(chatId);
      await bo.write(cy, "Second");
      const copy = async () => (await bo.read({ view: "records" })).messages.map(({ text }) => text);
      expect(await copy()).toEqual(["First", "Second"]);
      expect((await bo.read({ view: "records" })).messages[0]).toMatchObject({ chatId, wine, photoIds: [] });
      await world.set(bo.accountId, { ageConfirmed: false, consent: "outdated", suspended: true });
      await world.close(bo.accountId);
      expect(await copy()).toEqual(["First", "Second"]);
      const [{ messageId }] = (await bo.read({ view: "records" })).messages;
      expect((await bo.drop(messageId)).outcome).toBe("done");
      expect(await copy()).toEqual(["Second"]);
      expect(await ana.says(chatId)).toEqual(["Hello", "removed", "removed"]);
      expect((await hands(world, { accountId: await world.addAccount(), memberId: crypto.randomUUID() }).read({ view: "records" })).messages).toEqual([]);
    });
  });

  describe("who is asking", () => {
    it("is the signed-in account, never the one a request names", async () => {
      const chatId = await talk();
      const request = { version: 1 as const, accountId: bo.accountId, operationKey: crypto.randomUUID(), command: { kind: "leave" as const, chatId, onlyRequest: false } };
      expect(await world.reader(ana.accountId).run(request)).toEqual({ ok: false, refusal: "ACCOUNT_CHANGED" });
      expect(await world.reader(null).run(request)).toEqual({ ok: false, refusal: "SETUP_AUTH_REQUIRED" });
      expect(await world.reader(null).read({ view: "counts" })).toEqual({ ok: false, refusal: "SETUP_AUTH_REQUIRED" });
      expect(await world.reader(bo.accountId).run({ ...request, version: 2 } as never)).toEqual({ ok: false, refusal: "INBOX_REQUEST_INVALID" });
      expect((await ana.chat(chatId)).chat.state).toBe("open");
    });

    it("needs a membership, and an account that is on", async () => {
      const outsider = hands(world, { accountId: await world.addAccount(), memberId: crypto.randomUUID() });
      for (const view of ["counts", "chats", "requests", "notices"] as const) await refused(outsider.read({ view }), "PEOPLE_NOT_JOINED");
      await refused(outsider.write(ana, "Hello"), "PEOPLE_NOT_JOINED");
      await world.set(ana.accountId, { turnedOff: true });
      await refused(ana.read({ view: "counts" }), "SETUP_ACTOR_DISABLED");
      await refused(ana.write(bo, "Hello"), "SETUP_ACTOR_DISABLED");
    });
  });

  describe("a chat that another lane opens", () => {
    it("is the pair's newest chat with a yes from both, or a new one when that is over, and writes nothing", async () => {
      const opened = await world.openChat(ana, bo);
      expect(await world.openChat(bo, ana)).toBe(opened);
      expect((await ana.read({ view: "chats" })).rows).toMatchObject([{ chatId: opened, state: "open", last: null, unread: 0 }]);
      // The same for the one who asked, whether there was no answer or a no. There is never a second chat that goes on.
      const [toBo, toCy] = [await cy.write(bo, "Hello"), await ana.write(cy, "Hello")];
      await bo.leave(toBo.chatId);
      const { at } = (await ana.chat(toCy.chatId)).chat;
      expect([await world.openChat(bo, cy), await world.openChat(ana, cy)]).toEqual([toBo.chatId, toCy.chatId]);
      expect((await ana.chat(toCy.chatId)).chat).toMatchObject({ at, state: "open" });
      expect(await bo.list("chats")).toEqual(["Hello open", "null open"]);
      // Neither the page nor the switch is asked, as somebody has just answered them.
      await world.setAudience(bo, "only_me");
      await world.switchOn(false);
      await bo.leave(opened);
      const next = await world.openChat(ana, bo);
      expect(next).not.toBe(opened);
      expect((await ana.chat(opened)).chat.state).toBe("closed");
      await bo.leave(next);
      await world.close(bo.accountId);
      await world.join({ accountId: bo.accountId });
      await expect(world.openChat(ana, bo)).rejects.toThrow("INBOX_NOT_FOUND");
    });
  });

  describe("what others wrote and no view shows any more", () => {
    it("can be reported and its writer blocked, however the writer took it away", async () => {
      const chatId = await talk();
      const { messageId } = await ana.reply(chatId, "Abuse");
      const deleted = await ana.reply(chatId, "Never mind");
      await ana.drop(deleted.messageId);
      expect(await bo.received()).toEqual([]);
      const mine = [messageId, (await bo.chat(chatId)).messages[0].messageId];
      const takeAway: [() => Promise<unknown>, () => Promise<unknown>][] = [
        [() => world.block(ana, bo), () => world.block(ana, bo, false)],
        [() => world.set(ana.accountId, { consent: "withdrawn" }), () => world.set(ana.accountId, { consent: "given" })],
      ];
      for (const [away, back] of takeAway) {
        await away();
        expect((await bo.read({ view: "received" })).rows).toMatchObject(mine.map((id) => ({ messageId: id, memberId: ana.memberId })));
        await back();
        expect(await bo.received()).toEqual([]);
      }
      const request = await cy.write(bo, "Abuse");
      await cy.leave(request.chatId);
      expect(await bo.received()).toEqual([request.messageId]);
      await world.close(cy.accountId);
      expect((await bo.read({ view: "received" })).rows).toMatchObject([{ messageId: request.messageId, memberId: null }]);
    });

    it("holds what the reader turned down or blocked, for a month, in pages", async () => {
      const { chatId, messageId } = await ana.write(bo, "Abuse");
      await bo.leave(chatId);
      expect(await bo.received()).toEqual([messageId]);
      const open = await talk(cy, bo);
      for (let sent = 0; sent < INBOX_PAGE; sent += 1) await cy.reply(open, "Abuse");
      await world.block(bo, cy);
      const first = await bo.read({ view: "received" });
      const second = await bo.read({ view: "received", after: first.next! });
      expect([first.rows.length, second.rows.length, second.rows.at(-1)?.messageId, second.next]).toEqual([INBOX_PAGE, 2, messageId, null]);
      await world.later(INBOX_RECEIVED_DAYS * 24 - 1);
      expect(await bo.received()).toHaveLength(INBOX_PAGE);
      await world.later(2);
      expect(await bo.received()).toEqual([]);
    });

    it("holds what the reader left, up to then, and never their own words or anybody else's chat", async () => {
      const chatId = await talk();
      const { messageId } = await bo.reply(chatId, "From Bo");
      await world.hide((await bo.reply(chatId, "Hidden")).messageId);
      await ana.leave(chatId);
      expect([await ana.received(), await bo.received(), await cy.received()]).toEqual([[messageId], [], []]);
    });
  });
}

describe("chats in memory", () => {
  chatRules(() => createInboxWorld());

  it("hands out copies", async () => {
    const world = createInboxWorld();
    const [ana, bo] = await Promise.all([1, 2].map(async () => hands(world, await world.join())));
    const { chatId } = await ana.write(bo, "Hello");
    Object.assign((await bo.chat(chatId)).messages[0], { text: "Changed" });
    expect(await ana.says(chatId)).toEqual(["Hello"]);
  });
});
