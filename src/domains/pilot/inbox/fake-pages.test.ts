import { beforeEach, describe, expect, it } from "vitest";

import { createInboxWorld, type InboxWorld } from "./fake";
import { hands, refused, type Hands } from "./fake-hands";
import { INBOX_HOURLY_ALLOWANCES, INBOX_PAGE, INBOX_RECEIVED_DAYS } from "./port";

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

  describe("who is on the team", () => {
    it("is asked each time: who leaves finds nothing, and who comes finds all of it", async () => {
      const chatId = await answered();
      await world.leaveTeam(pageId, cy);
      await isGone(cy, chatId);
      await refused(cy.ofPage(pageId), "PRODUCER_NOT_ON_TEAM");
      expect(await cy.pages()).toEqual([]);
      await world.joinTeam(pageId, di);
      expect([await says(di, chatId), await di.ofPage(pageId), await di.pages()]).toEqual([["the person: Do you ship?", "bo: We do"], ["We do open"], [1]]);
    });

    it("closes the chat for good when the team ends, and a later team never learns of it", async () => {
      const chatId = await answered();
      await world.leaveTeam(pageId, bo);
      await isGone(cy, chatId);
      for (const later of [false, true]) {
        if (later) await world.joinTeam(pageId, di);
        expect([await says(ana, chatId), await ana.list("chats")]).toEqual([["me: Do you ship?", "the page: We do"], ["We do closed"]]);
        await refused(ana.reply(chatId, "Hello"), "PRODUCER_NO_TEAM");
      }
      await isGone(di, chatId);
      expect([await di.ofPage(pageId), await di.pages(), await di.received()]).toEqual([[], [0], []]);
      // What the person writes now goes to the team that is there now.
      const next = await ana.ask(pageId, "Anybody new?");
      expect(next).toMatchObject({ state: "waiting" });
      expect(next.chatId).not.toBe(chatId);
      expect(await di.ofPage(pageId)).toEqual(["Anybody new? waiting"]);
      // And goes on there, in the newer of the two.
      expect(await ana.ask(pageId, "Hello?")).toMatchObject({ chatId: next.chatId });
    });

    it("closes a chat with somebody who has joined the team since, and opens it again when they leave", async () => {
      const chatId = await answered();
      await world.joinTeam(pageId, ana);
      expect(await ana.chat(chatId)).toMatchObject({ chat: { other: { state: "page" }, state: "closed" } });
      await refused(ana.reply(chatId, "Hello"), "INBOX_CLOSED");
      await refused(ana.answer(chatId, "To myself"), "INBOX_NOT_FOUND");
      expect([await ana.ofPage(pageId), await bo.ofPage(pageId)]).toEqual([[], ["We do closed"]]);
      await refused(bo.answer(chatId, "Hello"), "INBOX_CLOSED");
      await world.leaveTeam(pageId, ana);
      expect(await ana.reply(chatId, "Back")).toMatchObject({ state: "open" });
    });

    it("is by person: who began a chat under an earlier profile doesn't find it on the team", async () => {
      const chatId = await answered();
      await world.close(ana.accountId);
      const again = hands(world, await world.join({ accountId: ana.accountId }));
      await world.joinTeam(pageId, again);
      await isGone(again, chatId);
      expect([await again.ofPage(pageId), await bo.ofPage(pageId)]).toEqual([[], ["We do closed"]]);
    });

    it("ends with a profile, and keeps the place of an account that is turned off", async () => {
      const chatId = await answered();
      await world.close(cy.accountId);
      const again = hands(world, await world.join({ accountId: cy.accountId }));
      await isGone(again, chatId);
      await world.set(bo.accountId, { turnedOff: true });
      expect((await ana.chat(chatId)).chat.state).toBe("open");
      await world.set(bo.accountId, { turnedOff: false });
      expect(await bo.ofPage(pageId)).toEqual(["We do open"]);
      await world.close(bo.accountId);
      expect((await ana.chat(chatId)).chat.state).toBe("closed");
    });
  });

  describe("a page that is hidden or was claimed falsely", () => {
    it("takes the answers from the person while it is hidden, and gives them back", async () => {
      const chatId = await answered();
      await world.hide(pageId);
      expect(await ana.chat(chatId)).toMatchObject({ chat: { other: { state: "hidden_page", pageId }, state: "closed", unread: 0 } });
      expect([await says(ana, chatId), await ana.list("chats"), await ana.counts()]).toEqual([["me: Do you ship?", "the page: removed"], ["removed closed"], [0, 0, 0]]);
      await refused(ana.reply(chatId, "Hello"), "PRODUCER_NO_TEAM");
      expect([await says(bo, chatId), await bo.ofPage(pageId)]).toEqual([["the person: Do you ship?", "bo: We do"], ["We do closed"]]);
      expect((await bo.chat(chatId)).chat).toMatchObject({ as: { name: "Bodega Uno", hidden: true }, state: "closed" });
      await refused(bo.answer(chatId, "Hello"), "PRODUCER_HIDDEN");
      await refused(di.ofPage(pageId), "PRODUCER_NOT_FOUND");
      await world.hide(pageId, false);
      expect(await says(ana, chatId)).toEqual(["me: Do you ship?", "the page: We do"]);
    });

    it("leaves them to somebody who is on the team by then, as to any of the team who isn't suspended", async () => {
      const chatId = await answered(), here = ["me: Do you ship?", "the page: We do"], gone = ["me: Do you ship?", "the page: removed"];
      await world.joinTeam(pageId, ana);
      await world.hide(pageId);
      expect(await ana.chat(chatId)).toMatchObject({ chat: { other: { state: "hidden_page", pageId }, state: "closed", unread: 1 } });
      expect([await says(ana, chatId), await ana.list("chats"), await ana.received()]).toEqual([here, ["We do closed"], []]);
      await world.set(ana.accountId, { suspended: true });
      expect(await says(ana, chatId)).toEqual(gone);
      await world.set(ana.accountId, { suspended: false });
      await world.leaveTeam(pageId, ana);
      expect([await says(ana, chatId), await ana.received()]).toEqual([gone, [(await ana.chat(chatId)).messages[1].messageId]]);
    });

    it("never gives back what a false team wrote", async () => {
      const chatId = await answered();
      await world.takePage(pageId);
      await isGone(bo, chatId);
      await world.joinTeam(pageId, di);
      expect(await ana.chat(chatId)).toMatchObject({ chat: { other: { state: "page", name: "Bodega Uno" }, state: "closed", unread: 0 } });
      expect(await says(ana, chatId)).toEqual(["me: Do you ship?", "the page: removed"]);
    });

    it("takes what a false team wrote also when that had ended before it was found", async () => {
      const chatId = await answered();
      await world.leaveTeam(pageId, bo);
      expect(await says(ana, chatId)).toEqual(["me: Do you ship?", "the page: We do"]);
      await world.takePage(pageId);
      expect(await says(ana, chatId)).toEqual(["me: Do you ship?", "the page: removed"]);
    });

    it("can be left while it is hidden", async () => {
      const chatId = await answered();
      await world.hide(pageId);
      expect(await ana.leave(chatId)).toMatchObject({ outcome: "done" });
    });
  });

  describe("blocks, mutes and consent", () => {
    it("takes the chat from the one with the block, and nobody else notices", async () => {
      const chatId = await answered();
      for (const [by, of] of [[ana, bo], [bo, ana]]) {
        await world.block(by, of);
        await isGone(bo, chatId);
        expect([await bo.ofPage(pageId), await bo.pages()]).toEqual([[], [0]]);
        expect([(await ana.chat(chatId)).chat.state, await cy.ofPage(pageId), await cy.pages()]).toEqual(["open", ["We do open"], [1]]);
        expect(await ana.withPage(pageId)).toMatchObject({ chatId, message: "at_once" });
        await world.block(by, of, false);
        expect(await bo.ofPage(pageId)).toEqual(["We do open"]);
      }
    });

    it("keeps a block that stood when the person closed their profile", async () => {
      const chatId = await answered();
      await world.block(bo, ana);
      await world.close(ana.accountId);
      await world.block(bo, ana, false);
      await isGone(bo, chatId);
      expect(await cy.ofPage(pageId)).toEqual(["We do closed"]);
    });

    it("leaves what a muted person writes uncounted, and a chat that nobody answered out of the list", async () => {
      const chatId = await asked();
      await world.mute(bo, ana);
      expect([await bo.ofPage(pageId), await bo.pages(), await cy.ofPage(pageId), await cy.pages()]).toEqual([[], [0], ["Do you ship? waiting"], [1]]);
      // It closes nothing.
      expect(await says(bo, chatId)).toEqual(["the person: Do you ship?"]);
      await cy.answer(chatId, "We do");
      await ana.reply(chatId, "Good");
      expect([await bo.ofPage(pageId), await bo.pages(), await cy.pages()]).toEqual([["Good open"], [0], [1]]);
      expect((await bo.chat(chatId)).chat.unread).toBe(0);
    });

    it("keeps an unanswered chat of a muted person out of the list once it is closed", async () => {
      await asked();
      await world.mute(bo, ana);
      await world.close(ana.accountId);
      expect([await bo.ofPage(pageId), await cy.ofPage(pageId)]).toEqual([[], ["Do you ship? closed"]]);
    });

    it("takes what somebody wrote from the team while their consent is withdrawn", async () => {
      const waits = (await di.ask(pageId, "Open on Sunday?")).chatId, chatId = await answered();
      await ana.see(chatId, (await ana.chat(chatId)).messages[1].messageId);
      for (const who of [ana, di]) await world.set(who.accountId, { consent: "withdrawn" });
      expect(await bo.chat(chatId)).toMatchObject({ chat: { other: { state: "hidden" }, state: "closed" }, seenByOther: null });
      expect([await says(bo, chatId), await bo.ofPage(pageId)]).toEqual([["bo: We do"], ["We do closed"]]);
      await refused(bo.answer(chatId, "Hello"), "INBOX_CLOSED");
      await isGone(bo, waits);
      for (const who of [ana, di]) await world.set(who.accountId, { consent: "given" });
      expect([await says(bo, chatId), await bo.ofPage(pageId)]).toEqual([["the person: Do you ship?", "bo: We do"], ["We do open", "Open on Sunday? waiting"]]);
    });

    it("leaves the person their own chats, and the page's answers, while they withdrew consent", async () => {
      const chatId = await answered();
      await world.set(ana.accountId, { consent: "withdrawn" });
      expect([(await ana.chat(chatId)).chat.state, await says(ana, chatId), await ana.list("chats")]).toEqual(["open", ["me: Do you ship?", "the page: We do"], ["We do open"]]);
    });

    it("closes the chat of somebody whose account is turned off, and doesn't name them", async () => {
      const chatId = await answered();
      await world.set(ana.accountId, { turnedOff: true });
      expect((await bo.chat(chatId)).chat).toMatchObject({ state: "closed", other: { state: "former" } });
      await refused(bo.answer(chatId, "Hello"), "INBOX_CLOSED");
    });

    it("has no chat for the team in which nobody answered and nothing is left to read", async () => {
      const hidden = await di.ask(pageId, "Open on Sunday?");
      await world.hide(hidden.messageId);
      await isGone(bo, hidden.chatId);
      const { chatId, messageId } = await ana.ask(pageId, "Do you ship?");
      await ana.drop(messageId);
      await isGone(bo, chatId);
      expect([await bo.ofPage(pageId), await bo.pages(), await ana.list("chats")]).toEqual([[], [0], ["removed waiting"]]);
      await ana.reply(chatId, "To Porto?");
      expect(await says(bo, chatId)).toEqual(["the person: removed", "the person: To Porto?"]);
    });
  });

  describe("leaving", () => {
    it("is for the person, and the team goes on reading", async () => {
      const chatId = await answered();
      await refused(bo.leave(chatId), "INBOX_NOT_FOUND");
      await refused(ana.sayNo(chatId), "INBOX_ANSWERED");
      expect([await ana.leave(chatId), await ana.leave(chatId)]).toMatchObject([{ outcome: "done" }, { outcome: "unchanged" }]);
      await refused(ana.chat(chatId), "INBOX_NOT_FOUND");
      expect([await ana.list("chats"), await says(bo, chatId), await bo.ofPage(pageId)]).toEqual([[], ["the person: Do you ship?", "bo: We do"], ["We do closed"]]);
      await refused(bo.answer(chatId, "Hello"), "INBOX_CLOSED");
      expect(await ana.withPage(pageId)).toMatchObject({ chatId: null, message: "as_request" });
      const next = await ana.ask(pageId, "Once more");
      expect(next.chatId).not.toBe(chatId);
      expect(await ana.list("chats")).toEqual(["Once more waiting"]);
    });

    it("comes with closing a profile, and joining again brings nothing back", async () => {
      const chatId = await answered();
      await world.close(ana.accountId);
      const again = hands(world, await world.join({ accountId: ana.accountId }));
      await refused(again.chat(chatId), "INBOX_NOT_FOUND");
      expect(await again.list("chats")).toEqual([]);
      expect(await bo.chat(chatId)).toMatchObject({ chat: { other: { state: "former" }, state: "closed", unread: 1 }, seenByOther: null });
    });
  });

  describe("marks and lists", () => {
    it("has one mark for the whole team, and tells the person nothing of it", async () => {
      const chatId = await asked();
      const [{ messageId }] = (await bo.chat(chatId)).messages;
      expect([await bo.pages(), await cy.pages()]).toEqual([[1], [1]]);
      expect([await bo.see(chatId, messageId), await cy.see(chatId, messageId)]).toMatchObject([{ outcome: "done" }, { outcome: "unchanged" }]);
      expect([await bo.pages(), await cy.pages(), (await ana.chat(chatId)).seenByOther]).toEqual([[0], [0], null]);
      const { messageId: answer } = await cy.answer(chatId, "We do");
      expect([(await bo.chat(chatId)).seenByOther, await ana.counts()]).toEqual([null, [1, 0, 0]]);
      await ana.see(chatId, answer);
      expect([(await bo.chat(chatId)).seenByOther, await ana.counts()]).toEqual([answer, [0, 0, 0]]);
      await refused(di.see(chatId, answer), "INBOX_NOT_FOUND");
      await refused(ana.see(chatId, chatId), "INBOX_NOT_FOUND");
    });

    it("has marks that never move back, and that move before anybody has answered", async () => {
      const first = await ana.ask(pageId, "Do you ship?");
      expect(await ana.see(first.chatId, first.messageId)).toMatchObject({ outcome: "done" });
      const second = await ana.ask(pageId, "To Porto");
      await bo.see(first.chatId, second.messageId);
      expect(await cy.see(first.chatId, first.messageId)).toMatchObject({ outcome: "unchanged" });
      expect(await bo.pages()).toEqual([0]);
    });

    it("tells the team which of its answers the person has seen, and not while that has no name", async () => {
      const chatId = await asked(), { messageId } = await bo.answer(chatId, "We do");
      const later = await ana.reply(chatId, "Good");
      await ana.see(chatId, later.messageId);
      expect((await bo.chat(chatId)).seenByOther).toBe(messageId);
      await world.set(ana.accountId, { nameHidden: true });
      expect((await bo.chat(chatId)).seenByOther).toBeNull();
    });

    it("counts nothing that was removed as unread, and goes on counting in a chat that closed", async () => {
      const first = await ana.ask(pageId, "Do you ship?"), { chatId } = first;
      const { messageId } = await bo.answer(chatId, "We do");
      const unread = async () => [(await ana.chat(chatId)).chat.unread, (await bo.chat(chatId)).chat.unread, await bo.pages(), await ana.counts()];
      expect(await unread()).toEqual([1, 1, [1], [1, 0, 0]]);
      await world.joinTeam(pageId, ana);
      expect((await ana.chat(chatId)).chat.state).toBe("closed");
      expect(await unread()).toEqual([1, 1, [1], [1, 0, 0]]);
      await bo.drop(messageId);
      await world.hide(first.messageId);
      expect(await unread()).toEqual([0, 0, [0], [0, 0, 0]]);
    });

    it("has the time of its newest message, whatever became of that, for both sides", async () => {
      const chatId = await answered(), last = await ana.reply(chatId, "Good");
      const times = async () => [(await ana.chat(chatId)).chat.at, (await bo.chat(chatId)).chat.at];
      await ana.drop(last.messageId);
      expect(await times()).toEqual([last.at, last.at]);
      await world.set(ana.accountId, { consent: "withdrawn" });
      expect(await times()).toEqual([last.at, last.at]);
    });

    it("stands between the person's other chats, newest first", async () => {
      await ana.write(di, "Hello");
      const chatId = await answered();
      const { chatId: ofTwo } = await di.write(ana, "Hi");
      expect((await ana.read({ view: "chats" })).rows.map((row) => [row.chatId, row.other.state])).toEqual([[ofTwo, "member"], [chatId, "page"]]);
      expect(await ana.counts()).toEqual([2, 0, 0]);
    });

    it("turns the pages of a long chat and of a long list", async () => {
      const chatId = await answered();
      for (let n = 0; n < INBOX_PAGE; n += 1) await bo.answer(chatId, `Answer ${n}`);
      const newest = await ana.chat(chatId), older = await ana.chat(chatId, newest.next ?? "");
      expect([newest.messages.length, older.messages.length, older.next]).toEqual([INBOX_PAGE, 2, null]);
      for (let n = 0; n < INBOX_PAGE; n += 1) await (await person(`p${n}`)).ask(pageId, `Question ${n}`);
      const first = await bo.read({ view: "page_chats", pageId }), rest = await bo.read({ view: "page_chats", pageId, after: first.next ?? "" });
      expect([first.rows.length, first.rows[0].last, rest.rows.map((row) => row.chatId), rest.next]).toMatchObject([INBOX_PAGE, { text: "Question 49" }, [chatId], null]);
      expect(await bo.pages()).toEqual([INBOX_PAGE + 1]);
    });

    it("names every page whose team they are on, in order of name, and no other", async () => {
      const [other, first] = [await world.addPage("Casa Dos"), await world.addPage("Álamo Tres")];
      for (const one of [other, first]) await world.joinTeam(one, bo);
      await asked();
      await world.hide(other);
      expect((await bo.read({ view: "counts" })).pages).toEqual([{ pageId: first, name: "Álamo Tres", hidden: false, chats: 0 }, { pageId, name: "Bodega Uno", hidden: false, chats: 1 }, { pageId: other, name: "Casa Dos", hidden: true, chats: 0 }]);
      expect((await ana.read({ view: "counts" })).pages).toEqual([]);
      await refused(ana.ofPage(pageId), "PRODUCER_NOT_ON_TEAM");
      await refused(ana.ofPage(other), "PRODUCER_NOT_FOUND");
      await refused(ana.ofPage(ana.memberId), "PRODUCER_NOT_FOUND");
    });

    it("gives somebody who is suspended nothing of a team, and their own chats as before", async () => {
      const chatId = await answered(), other = await world.addPage("Casa Dos");
      await world.joinTeam(other, di);
      const { chatId: own } = await bo.ask(other, "Hello");
      await world.set(bo.accountId, { suspended: true });
      const [{ messageId }, answer] = (await ana.chat(chatId)).messages;
      for (const work of [bo.ofPage(pageId), bo.chat(chatId), bo.see(chatId, messageId), bo.answer(chatId, "Hello")]) await refused(work, "SAFETY_SUSPENDED");
      expect([await bo.pages(), await says(bo, own)]).toEqual([[], ["me: Hello"]]);
      await refused(ana.ofPage(pageId), "PRODUCER_NOT_ON_TEAM");
      // Who may not read a team hears that first, also of one that they are not on.
      await world.set(ana.accountId, { suspended: true });
      for (const one of [pageId, ana.memberId]) await refused(ana.ofPage(one), "SAFETY_SUSPENDED");
      expect(await ana.list("chats")).toEqual(["We do open"]);
      await ana.leave(chatId);
      expect(await ana.received()).toEqual([answer.messageId]);
    });
  });

  describe("what is kept for a report", () => {
    const rows = async (who: Hands) => (await who.read({ view: "received" })).rows;

    it("is every answer in a chat that the person left, and every one that went with its page or its team, and never who wrote it", async () => {
      const chatId = await answered(), { messageId } = (await ana.chat(chatId)).messages[1];
      expect(await rows(ana)).toEqual([]);
      await world.hide(pageId);
      expect(await rows(ana)).toMatchObject([{ messageId, memberId: null, page: { state: "hidden_page", pageId } }]);
      await world.hide(pageId, false);
      expect(await rows(ana)).toEqual([]);
      await world.takePage(pageId);
      expect(await rows(ana)).toMatchObject([{ messageId, memberId: null, page: { state: "page", pageId, name: "Bodega Uno" } }]);
      await bo.drop(messageId);
      expect(await rows(ana)).toEqual([]);
      await world.joinTeam(pageId, di);
      const left = await ana.ask(pageId, "Hello"), last = await di.answer(left.chatId, "Hi");
      await ana.leave(left.chatId);
      expect(await rows(ana)).toMatchObject([{ messageId: last.messageId }]);
      await world.later(24 * INBOX_RECEIVED_DAYS + 1);
      expect(await rows(ana)).toEqual([]);
    });

    it("is what a block or a withdrawn consent takes from somebody on the team, and nothing that they never had", async () => {
      const { chatId, messageId } = await ana.ask(pageId, "Do you ship?");
      await bo.answer(chatId, "We do");
      await world.block(bo, ana);
      const later = await ana.reply(chatId, "Good");
      expect([await rows(bo), await rows(cy)]).toMatchObject([[{ messageId, memberId: ana.memberId }], []]);
      expect((await rows(bo))[0]).not.toHaveProperty("page");
      await world.set(ana.accountId, { consent: "withdrawn" });
      // Who joins now never had any of it.
      await world.joinTeam(pageId, di);
      expect([await bo.received(), await cy.received(), await di.received()]).toEqual([[messageId], [later.messageId, messageId], []]);
      // A second block or withdrawal counts from the first.
      await world.block(bo, ana);
      await world.set(ana.accountId, { consent: "withdrawn" });
      expect([await bo.received(), await cy.received(), await di.received()]).toEqual([[messageId], [later.messageId, messageId], []]);
      await world.set(cy.accountId, { suspended: true });
      expect([await bo.received(), await cy.received()]).toEqual([[messageId], []]);
      await world.set(cy.accountId, { suspended: false });
      await world.leaveTeam(pageId, bo);
      expect([await bo.received(), await cy.received(), await ana.received()]).toEqual([[], [], []]);
    });

    it("says of a profile that has closed since, or whose account is turned off, only that there is none", async () => {
      await asked();
      await world.set(ana.accountId, { consent: "withdrawn", turnedOff: true });
      expect(await rows(bo)).toMatchObject([{ memberId: null }]);
      await world.set(ana.accountId, { turnedOff: false });
      expect(await rows(bo)).toMatchObject([{ memberId: ana.memberId }]);
      await world.close(ana.accountId);
      expect(await rows(bo)).toMatchObject([{ memberId: null }]);
    });

    it("holds nothing for a later team, or for somebody who comes back to the team after a block", async () => {
      const chatId = await answered();
      await world.leaveTeam(pageId, cy);
      await ana.reply(chatId, "While Cy is away");
      await world.block(cy, ana);
      await world.joinTeam(pageId, cy);
      expect(await cy.received()).toEqual([]);
      await world.leaveTeam(pageId, bo);
      // Bo was on the team that had the chat, and di wasn't.
      for (const one of [bo, di]) await world.joinTeam(pageId, one);
      for (const one of [bo, di]) await world.block(one, ana);
      expect([await bo.received(), await di.received()]).toEqual([[], []]);
    });

    it("goes by the block that stands now, and not by one that was lifted", async () => {
      const chatId = await answered();
      await world.block(bo, ana);
      const { messageId } = await ana.reply(chatId, "Good");
      await world.block(ana, bo);
      expect(await bo.received()).not.toContain(messageId);
      await world.block(bo, ana, false);
      expect(await bo.received()).toContain(messageId);
    });
  });
}

describe("the chats with producers' pages in memory", () => {
  pageRules(() => createInboxWorld());
});
