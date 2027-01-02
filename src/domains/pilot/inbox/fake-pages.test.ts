import { beforeEach, describe, expect, it } from "vitest";

import { createInboxWorld, type InboxWorld } from "./fake";
import { hands, refused, type Hands } from "./fake-hands";
import { INBOX_HOURLY_ALLOWANCES } from "./port";

/** The rules of chats with a producer's page in `pages.ts`. The live test will run the same ones on the local database. */
function pageRules(createWorld: () => InboxWorld | Promise<InboxWorld>) {
  let world: InboxWorld;
  let [ana, bo, cy, di]: Hands[] = [];
  let pageId = "";
  const person = async (displayName: string) => hands(world, await world.join({ displayName }));
  /** Bo manages a page and Cy writes for it. Ana and Di are on no team. */
  beforeEach(async () => {
    world = await createWorld();
    [ana, bo, cy, di] = await Promise.all(["ana", "bo", "cy", "di"].map(person));
    pageId = await world.addPage();
    for (const one of [bo, cy]) await world.joinTeam(pageId, one);
  });
  /** What somebody finds in a chat: who wrote it, where that is told, and the words. */
  const says = async (who: Hands, chatId: string) => (await who.chat(chatId)).messages.map((message) => {
    const by = "by" in message ? message.by === null ? "the person" : message.by.state === "member" ? message.by.displayName : message.by.state : message.mine ? "me" : "the page";
    return `${by}: ${message.state === "shown" ? message.text : "removed"}`;
  });
  const asked = async () => (await ana.ask(pageId, "Do you ship?")).chatId;
  const answered = async () => {
    const chatId = await asked();
    await bo.answer(chatId, "We do");
    return chatId;
  };
  const photo = async (who: Hands) => ({ photos: [{ mediaId: await world.addPhoto(who.accountId), description: null }] });
  /** How many photos somebody finds in each message. */
  const photosFor = async (who: Hands, chatId: string) => (await who.chat(chatId)).messages.map((message) => message.state === "shown" && message.photos.length);
  const isGone = async (who: Hands, chatId: string) => {
    for (const work of [who.chat(chatId), who.answer(chatId, "Hello"), who.reply(chatId, "Hello")]) await refused(work, "INBOX_NOT_FOUND");
  };

  describe("writing to a page", () => {
    it("starts a chat that waits, and the person can add to it. The first answer opens it", async () => {
      expect(await ana.withPage(pageId)).toMatchObject({ from: ana.memberId, other: { state: "page", pageId, name: "Bodega Uno" }, chatId: null, message: "as_request" });
      const first = await ana.ask(pageId, "Do you ship?");
      expect(first.state).toBe("waiting");
      expect(await ana.withPage(pageId)).toMatchObject({ chatId: first.chatId, message: "as_request" });
      expect([await ana.ask(pageId, "To Porto"), await ana.reply(first.chatId, "In May")]).toMatchObject([{ chatId: first.chatId, state: "waiting" }, { chatId: first.chatId, state: "waiting" }]);
      expect(await cy.answer(first.chatId, "We do")).toMatchObject({ chatId: first.chatId, state: "open" });
      expect(await ana.withPage(pageId)).toMatchObject({ chatId: first.chatId, message: "at_once" });
      expect(await ana.reply(first.chatId, "Good")).toMatchObject({ state: "open" });
      expect(await says(ana, first.chatId)).toEqual(["me: Do you ship?", "me: To Porto", "me: In May", "the page: We do", "me: Good"]);
      expect(await says(bo, first.chatId)).toEqual(["the person: Do you ship?", "the person: To Porto", "the person: In May", "cy: We do", "the person: Good"]);
    });

    it("takes photos from the person once it is answered, and with an answer at once", async () => {
      const own = await photo(ana);
      await refused(ana.ask(pageId, null, own), "INBOX_PHOTOS_LATER");
      const chatId = await asked();
      await refused(ana.reply(chatId, null, own), "INBOX_PHOTOS_LATER");
      await bo.answer(chatId, null, await photo(bo));
      await ana.reply(chatId, null, own);
      expect(await photosFor(ana, chatId)).toEqual([0, 1, 1]);
      await refused(ana.reply(chatId, null, await photo(bo)), "MEDIA_NOT_FOUND");
    });

    it("counts as a request until the answer, and as a message after it", async () => {
      const chatId = await asked();
      for (let sent = 1; sent < INBOX_HOURLY_ALLOWANCES.message_request; sent += 1) await ana.ask(pageId, "And?");
      await refused(ana.ask(pageId, "And?"), "SAFETY_SLOW_DOWN");
      // Asked before the photos are.
      await refused(ana.ask(pageId, null, await photo(ana)), "SAFETY_SLOW_DOWN");
      await bo.answer(chatId, "Patience");
      expect(await ana.reply(chatId, "Sorry")).toMatchObject({ state: "open" });
    });

    it("counts no answer as a request, not even the first", async () => {
      for (let asks = 0; asks <= INBOX_HOURLY_ALLOWANCES.message_request; asks += 1) {
        const { chatId } = await (await person(`p${asks}`)).ask(pageId, "Do you ship?");
        expect(await bo.answer(chatId, "We do")).toMatchObject({ state: "open" });
      }
    });

    it("counts each answer as a message, also the first", async () => {
      const [one, two] = [await asked(), (await di.ask(pageId, "And to Porto?")).chatId];
      for (let sent = 0; sent < INBOX_HOURLY_ALLOWANCES.message; sent += 1) await bo.answer(one, "We do");
      for (const chatId of [one, two]) await refused(bo.answer(chatId, "We do"), "SAFETY_SLOW_DOWN");
      expect(await cy.answer(two, "We do")).toMatchObject({ state: "open" });
    });

    it("is sent once, however often it is sent again, and so is an answer", async () => {
      const [asks, answers] = [crypto.randomUUID(), crypto.randomUUID()];
      const first = await ana.ask(pageId, "Do you ship?", {}, asks), { chatId } = first;
      expect(await ana.ask(pageId, "Do you ship?", {}, asks)).toEqual({ ...first, replayed: true });
      const answer = await bo.answer(chatId, "We do", {}, answers);
      expect(await bo.answer(chatId, "We do", {}, answers)).toEqual({ ...answer, replayed: true });
      await refused(ana.ask(pageId, "To Porto?", {}, asks), "INBOX_KEY_CONFLICT");
      await refused(bo.answer(chatId, "We don't", {}, answers), "INBOX_KEY_CONFLICT");
      // The first answer is given again also after the page is hidden and its writer has left the team.
      await world.hide(pageId);
      await world.leaveTeam(pageId, bo);
      expect([await ana.ask(pageId, "Do you ship?", {}, asks), await bo.answer(chatId, "We do", {}, answers)]).toEqual([{ ...first, replayed: true }, { ...answer, replayed: true }]);
      await world.hide(pageId, false);
      expect(await says(ana, chatId)).toEqual(["me: Do you ship?", "the page: We do"]);
    });

    it("needs a page that shows, with a team that the person isn't on", async () => {
      for (const work of [ana.ask(ana.memberId, "Hello"), ana.withPage(ana.memberId)]) await refused(work, "PRODUCER_NOT_FOUND");
      const empty = await world.addPage("Nobody's");
      for (const work of [ana.ask(empty, "Hello"), ana.withPage(empty)]) await refused(work, "PRODUCER_NO_TEAM");
      for (const who of [bo, cy]) for (const work of [who.ask(pageId, "Hello"), who.withPage(pageId)]) await refused(work, "INBOX_SELF");
      for (const one of [pageId, empty]) await world.hide(one);
      for (const who of [ana, bo]) for (const work of [who.ask(pageId, "Hello"), who.withPage(pageId)]) await refused(work, "PRODUCER_NOT_FOUND");
      for (const work of [ana.ask(empty, "Hello"), ana.withPage(empty)]) await refused(work, "PRODUCER_NOT_FOUND");
    });

    it("goes by both switches, by the writer's standing and by the profile it is from", async () => {
      const chatId = await asked();
      for (const kind of ["message", "producer_page"] as const) {
        await world.switchOn(false, kind);
        for (const work of [ana.ask(pageId, "Hello"), ana.reply(chatId, "Hello"), bo.answer(chatId, "Hello")]) await refused(work, "SAFETY_NOT_OPEN");
        // Reading goes on.
        expect(await says(bo, chatId)).toHaveLength(1);
        await world.switchOn(true, kind);
      }
      await world.switchOn(false, "producer_page");
      expect(await ana.write(di, "Hello")).toMatchObject({ state: "waiting" });
      await world.switchOn(true, "producer_page");
      await world.set(ana.accountId, { suspended: true });
      await refused(ana.ask(pageId, "Hello"), "SAFETY_SUSPENDED");
      await refused(di.run({ kind: "send", to: { kind: "page", pageId, from: ana.memberId }, text: "Hello", wine: null, photos: [] }), "INBOX_PROFILE_CHANGED");
      await refused(cy.run({ kind: "send", to: { kind: "as_page", chatId, from: bo.memberId }, text: "Hello", wine: null, photos: [] }), "INBOX_PROFILE_CHANGED");
      // That comes before the writer's standing.
      await refused(ana.run({ kind: "send", to: { kind: "page", pageId, from: di.memberId }, text: "Hello", wine: null, photos: [] }), "INBOX_PROFILE_CHANGED");
    });

    it("needs no yes, and is no chat with the one who answers", async () => {
      const chatId = await asked();
      for (const who of [ana, bo]) await refused(who.accept(chatId), "INBOX_NOT_FOUND");
      expect([await bo.list("requests"), await bo.list("chats"), await bo.counts()]).toEqual([[], [], [0, 0, 0]]);
      await bo.answer(chatId, "We do");
      expect((await ana.with(bo)).chatId).toBeNull();
    });
  });

  describe("answering as a page", () => {
    it("is for everybody on its team, and never by accident", async () => {
      const chatId = await asked();
      for (const who of [bo, cy]) {
        await refused(who.reply(chatId, "As myself"), "INBOX_NOT_FOUND");
        expect(await who.answer(chatId, "We do")).toMatchObject({ state: "open" });
      }
      await refused(ana.answer(chatId, "As the page"), "INBOX_NOT_FOUND");
      await isGone(di, chatId);
      const { chatId: ofTwo } = await ana.write(bo, "Hello");
      await refused(bo.answer(ofTwo, "As the page"), "INBOX_NOT_FOUND");
    });

    it("tells the person nothing of who it was, and the team everything", async () => {
      const chatId = await answered();
      await cy.answer(chatId, "And by boat");
      const persons = await ana.chat(chatId);
      expect(persons).toMatchObject({ me: ana.memberId, chat: { chatId, other: { state: "page", pageId, name: "Bodega Uno" }, state: "open", unread: 2 }, seenByOther: null });
      for (const who of [bo, cy]) expect(JSON.stringify(persons)).not.toContain(who.memberId);
      const teams = await bo.chat(chatId);
      expect(teams).toMatchObject({ me: bo.memberId, chat: { chatId, other: { memberId: ana.memberId }, as: { pageId, name: "Bodega Uno", hidden: false }, state: "open" } });
      expect(teams.messages.map(({ mine }) => mine)).toEqual([false, true, false]);
      expect(await says(bo, chatId)).toEqual(["the person: Do you ship?", "bo: We do", "cy: And by boat"]);
    });

    it("stands for the person whatever becomes of its writer, and goes only when it is deleted or hidden itself", async () => {
      const chatId = await answered();
      const same = async () => { expect(await says(ana, chatId)).toEqual(["me: Do you ship?", "the page: We do"]); };
      await world.joinTeam(pageId, di, "manager");
      await world.block(ana, bo);
      await same();
      await world.mute(ana, bo);
      expect((await ana.chat(chatId)).chat.unread).toBe(1);
      await world.set(bo.accountId, { consent: "withdrawn" });
      await same();
      expect(await says(cy, chatId)).toEqual(["the person: Do you ship?", "hidden: We do"]);
      await world.leaveTeam(pageId, bo);
      await world.close(bo.accountId);
      await same();
      expect(await says(cy, chatId)).toEqual(["the person: Do you ship?", "former: We do"]);
      const { messageId } = await cy.answer(chatId, "By boat");
      await world.hide(messageId);
      expect(await says(ana, chatId)).toEqual(["me: Do you ship?", "the page: We do", "the page: removed"]);
      expect(await says(cy, chatId)).toEqual(["the person: Do you ship?", "former: We do", "cy: removed"]);
    });

    it("loses its photos for others while its writer's consent is withdrawn", async () => {
      const chatId = await asked();
      await bo.answer(chatId, "Look", await photo(bo));
      const seen = async () => [await photosFor(ana, chatId), await photosFor(cy, chatId), await photosFor(bo, chatId)];
      expect(await seen()).toEqual([[0, 1], [0, 1], [0, 1]]);
      await world.set(bo.accountId, { consent: "withdrawn" });
      expect(await seen()).toEqual([[0, 0], [0, 0], [0, 1]]);
      await world.set(bo.accountId, { consent: "given" });
      expect(await seen()).toEqual([[0, 1], [0, 1], [0, 1]]);
    });

    it("has its photos go by the newest consent of their owner, also after the profile that answered has closed", async () => {
      const chatId = await asked();
      await cy.answer(chatId, "Look", await photo(cy));
      await world.close(cy.accountId);
      await world.join({ accountId: cy.accountId });
      expect(await photosFor(ana, chatId)).toEqual([0, 1]);
      await world.set(cy.accountId, { consent: "withdrawn" });
      expect(await photosFor(ana, chatId)).toEqual([0, 0]);
    });

    it("keeps its photos for their owner, who withdrew consent and has another profile by now", async () => {
      const chatId = await asked();
      await cy.answer(chatId, "Look", await photo(cy));
      await world.close(cy.accountId);
      const again = hands(world, await world.join({ accountId: cy.accountId }));
      await world.joinTeam(pageId, again);
      await world.set(cy.accountId, { consent: "withdrawn" });
      expect([await photosFor(again, chatId), await photosFor(bo, chatId)]).toEqual([[0, 1], [0, 0]]);
    });

    it("has photos with no other use, which would tell whose they are", async () => {
      const chatId = await asked(), two = (await ana.write(bo, "Hello")).chatId, [answers, own] = [await photo(bo), await photo(bo)];
      await bo.accept(two);
      await bo.answer(chatId, null, answers);
      await bo.reply(two, null, own);
      await bo.reply(two, "Again", own);
      for (const work of [bo.reply(two, null, answers), bo.answer(chatId, null, answers), bo.answer(chatId, null, own)]) await refused(work, "MEDIA_NOT_FOUND");
    });

    it("has been given for good: the chat stays open when it is deleted or hidden", async () => {
      const chatId = await asked();
      const { messageId } = await bo.answer(chatId, "We do");
      await bo.drop(messageId);
      expect([(await ana.chat(chatId)).chat.state, (await cy.chat(chatId)).chat.state]).toEqual(["open", "open"]);
    });

    it("is somebody former's once its writer comes back under a new profile, who can still delete it", async () => {
      const chatId = await asked();
      const { messageId } = await cy.answer(chatId, "We do");
      await world.close(cy.accountId);
      const again = hands(world, await world.join({ accountId: cy.accountId }));
      await world.joinTeam(pageId, again);
      expect((await again.chat(chatId)).messages[1]).toMatchObject({ messageId, mine: false, by: { state: "former" } });
      expect((await again.read({ view: "records" })).messages).toMatchObject([{ messageId }]);
      expect(await again.drop(messageId)).toMatchObject({ outcome: "done" });
    });

    it("can be deleted by its writer, also after they left the team, and by no colleague", async () => {
      const chatId = await answered();
      const { messageId } = await cy.answer(chatId, "By boat");
      await refused(bo.drop(messageId), "INBOX_NOT_FOUND");
      await world.leaveTeam(pageId, cy);
      expect(await says(bo, chatId)).toEqual(["the person: Do you ship?", "bo: We do", "cy: By boat"]);
      expect(await cy.drop(messageId)).toMatchObject({ outcome: "done" });
      expect(await says(ana, chatId)).toEqual(["me: Do you ship?", "the page: We do", "the page: removed"]);
      expect((await cy.read({ view: "records" })).messages).toEqual([]);
      expect((await bo.read({ view: "records" })).messages).toMatchObject([{ chatId, text: "We do" }]);
    });
  });
}

describe("the chats with producers' pages in memory", () => {
  pageRules(() => createInboxWorld());
});
