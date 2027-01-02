// @vitest-environment happy-dom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup } from "@/test/render";

import { ListBottle } from "./list-bottle";
import { alertOf, back, bea, cutOff, elsewhere, focused, holdAccount, later, named, onScreens, press, pretendMarket, refusal, run, sam, settle, show, terrasses, type, uuid, ways, type Server } from "./market-test-helpers";

const bottleId = uuid(30);

/** Sam's sealed bottle on the page that lists it. */
async function open(prepare: (server: Server) => unknown = () => null, bottle: object = {}) {
  const server = await pretendMarket();
  await server.world.addBottle(sam, { bottleId, wine: terrasses, ...bottle });
  await prepare(server);
  return { server, page: await show(<ListBottle bottleId={bottleId} />) };
}
const send = (page: Element, words = "List this bottle") => press(page, words);
const links = (page: Element) => [...page.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")]);
const note = (page: Element) => page.querySelector<HTMLTextAreaElement>("[name=note]");
/** Takes down whatever Sam lists, as on another device. */
async function takeDown({ world }: Server) {
  const mine = await world.reader(sam).read({ view: "mine" });
  await run(world, sam, { kind: "end_listing", listingId: mine.ok ? mine.value.rows[0].listingId : "", outcome: "taken_down" });
}

onScreens();

describe("what the form for a bottle keeps and says after a send, a lost answer or a return", () => {
  it("shows the listing when it was saved and only the answer got lost, and holds nothing back", async () => {
    const { page } = await open((pretend) => { pretend.next = ["saved but lost"]; });
    await type(page, "note", "Kept cool");
    await send(page);
    expect(focused()).toBe("Your bottle is listed. We didn’t get a clear answer before, so look at the listing to see your price and note.");
    expect(links(page)[0]).toEqual(["See the listing", expect.stringMatching(/^\/pilot\/market\/listing\?id=[0-9a-f-]{36}$/)]);
    expect(page.textContent).not.toContain("wasn’t saved");
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
  });

  it("keeps what was typed after a send whose answer got lost, and says that it wasn't saved", async () => {
    const { page, server } = await open((pretend) => { pretend.next = ["saved but lost"]; });
    await type(page, "note", "Kept cool");
    server.nextRead = ["lost"];
    await send(page);
    await type(page, "note", "Kept cool, and lying down");
    expect(named(page, "Send again")).toBeUndefined();
    await back();
    expect(page.textContent).toContain("You already have a listing for this bottle.What you typed is still here, and it wasn’t saved:Kept cool, and lying down");
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false); });
    await send(page, "Drop what I typed");
    expect(focused()).toBe("You already have a listing for this bottle.");
    expect(page.textContent).not.toContain("lying down");
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
  });

  it("keeps what was typed when the answers to two tries got lost, because nobody can tell which was saved", async () => {
    const { page, server } = await open();
    await type(page, "note", "Kept cool");
    server.next = ["saved but lost", "lost"];
    server.nextRead = ["lost", "lost"];
    await send(page);
    await type(page, "note", "Kept cool, and the label is torn");
    await send(page);
    await back();
    expect(page.textContent).toContain("You already have a listing for this bottle.We don’t know if this was saved:Kept cool, and the label is torn");
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false); });
  });

  it("doesn't claim that a listing wasn't saved when the bottle was opened after a lost answer", async () => {
    const { page, server } = await open();
    await type(page, "note", "Kept cool");
    server.next = ["saved but lost"];
    server.nextRead = ["lost"];
    await send(page);
    await server.world.useBottle(bottleId);
    await back();
    expect(page.textContent).toContain("so it can’t be listed.We don’t know if this was saved:Kept cool");
    expect(page.textContent).not.toContain("wasn’t saved");
    expect(links(page)).toContainEqual(["See all your listings", "/pilot/market?show=mine"]);
  });

  it.each(["before", "after"])("says that it is listed, and why nothing can be read, when the read is refused %s the answer", async (when) => {
    const { page, server } = await open();
    const { answer, come } = later();
    server.next = [answer];
    await send(page);
    const refuse = () => { server.nextRead = [refusal("PEOPLE_NOT_JOINED", 403)]; };
    refuse();
    if (when === "before") {
      await back();
      expect(page.textContent).not.toContain("is listed");
      refuse();
    }
    await come(null);
    expect(page.textContent).toContain("Your bottle is listedMembers can see it until January 25, 2027.");
    expect(ways(page)).toEqual(["See the listing", "Go to your collection", "Join"]);
    server.nextRead = ["lost"];
    await back();
    expect(alertOf(page)).toBeUndefined();
    await back();
    expect(alertOf(page)).toBeUndefined();
    expect(page.textContent).toContain("Your bottle is listed");
  });

  it("keeps the doubt about the first try when a changed one is refused before anything was looked at", async () => {
    const { page, server } = await open();
    await type(page, "note", "Kept cool");
    server.next = ["saved but lost", refusal("SAFETY_SLOW_DOWN", 429)];
    server.nextRead = ["lost", "lost"];
    await send(page);
    await type(page, "note", "Kept cool, and lying down");
    await send(page);
    expect(alertOf(page.querySelector("form")!)).toContain("we still don’t know if the first one was saved");
  });

  it("says only what stands when the first try is answered late, after the listing was taken down", async () => {
    const { server, page } = await open((pretend) => { pretend.next = ["saved but lost"]; });
    await type(page, "note", "Kept cool");
    server.nextRead = ["lost"];
    await send(page);
    await takeDown(server);
    await send(page, "Send again");
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(page.textContent).not.toContain("Your bottle is listed");
    expect(focused()).toBe("You listed this bottle here, and that listing has ended. To sell it here, you need a new one.");
    expect(named(page, "See that listing").getAttribute("href")).toMatch(/^\/pilot\/market\/listing\?id=/);
    expect(note(page)?.value).toBe("Kept cool");
    await send(page);
    expect(server.sent[2].operationKey).not.toBe(server.sent[0].operationKey);
    expect(page.textContent).toContain("Your bottle is listed");
  });

  it("says only that it is listed when nothing can be read after the first send", async () => {
    const { server, page } = await open();
    server.nextRead = ["lost"];
    await send(page);
    expect(focused()).toBe("Your bottle is listed");
    expect(page.textContent).toContain("Members can see it until January 25, 2027.");
    expect(page.textContent).not.toContain("first try");
  });

  it("says that it is listed after a late answer too, when the listing still stands", async () => {
    const { server, page } = await open((pretend) => { pretend.next = ["saved but lost"]; });
    server.nextRead = ["lost"];
    await send(page);
    await send(page, "Send again");
    expect(focused()).toBe("Your bottle is listed");
    expect(page.textContent).not.toContain("until");
  });

  it("says that an earlier try was saved also when nothing can be read after it", async () => {
    const { server, page } = await open((pretend) => { pretend.next = ["saved but lost"]; });
    server.nextRead = ["lost", "lost"];
    await send(page);
    await send(page, "Send again");
    expect(focused()).toBe("Your bottle was listed");
    expect(page.textContent).toContain("Your first try was saved. The listing shows how it stands now.");
    expect(alertOf(page)).toBeUndefined();
    expect(named(page, "See the listing")).toBeDefined();
  });

  it("doesn't go on saying that it is listed once a return to the tab shows otherwise", async () => {
    const ended = await open();
    await type(ended.page, "note", "Kept cool");
    await send(ended.page);
    named(ended.page, "See the listing").focus();
    await back();
    expect(ended.page.querySelector("h2")?.textContent).toBe("Your bottle is listed");
    // It can be off show by now, or changed.
    expect(ended.page.textContent).toContain("The listing shows how it stands now.");
    expect(ended.page.textContent).not.toContain("until");
    expect(focused()).toBe("See the listing");
    await takeDown(ended.server);
    await back();
    expect(ended.page.textContent).toContain("You listed this bottle here, and that listing has ended.");
    expect(ended.page.textContent).not.toContain("Members can see it");
    expect(note(ended.page)?.value).toBe("");
    await cleanup();
    window.dispatchEvent(new Event("terroir:session-changed"));
    const opened = await open();
    await send(opened.page);
    await opened.server.world.useBottle(bottleId);
    await back();
    expect(opened.page.textContent).not.toContain("Members can see it");
  });

  /** The bottle was listed here, that was taken down elsewhere, and a note for the next listing is typed. */
  async function again() {
    const opened = await open();
    await send(opened.page);
    await takeDown(opened.server);
    await back();
    expect(opened.page.textContent).toContain("that listing has ended");
    await type(opened.page, "note", "My new words");
    return opened;
  }

  it("keeps the words for another listing in sight when the bottle can't be read, and says nothing of the one that ended", async () => {
    const { page, server } = await again();
    server.nextRead = [refusal("PEOPLE_NOT_JOINED", 403)];
    await back();
    expect(page.textContent).not.toContain("Your bottle is listed");
    expect(page.textContent).toContain("This wasn’t saved:My new words");
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/market")).toBe(false); });
    await back();
    expect(note(page)?.value).toBe("My new words");
    server.next = ["lost"];
    server.nextRead = [refusal("PEOPLE_NOT_JOINED", 403)];
    await send(page);
    expect(page.textContent).toContain("We don’t know if this was saved:My new words");
  });

  it.each(["listed again", "opened"])("keeps them too when the bottle was %s elsewhere", async (how) => {
    const { page, server } = await again();
    if (how === "opened") await server.world.useBottle(bottleId);
    else await run(server.world, sam, { kind: "create_listing", bottleId, price: null, note: null, historyIds: [] });
    await back();
    expect(page.textContent).toContain(how === "opened" ? "was opened or taken out" : "You already have a listing for this bottle.");
    expect(page.textContent).toContain("What you typed is still here, and it wasn’t saved:My new words");
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/market")).toBe(false); });
  });

  it("fills the form again with what was listed at an earlier try, but not when that was cleared since", async () => {
    for (const isCleared of [false, true]) {
      const { page, server } = await open();
      await type(page, "note", "My words");
      server.next = ["saved but lost"];
      server.nextRead = ["lost"];
      await send(page);
      await send(page, "Send again");
      expect(page.textContent).toContain("Your bottle is listed");
      if (isCleared) {
        const connect = cutOff();
        await back();
        await press(page, "Clear what I typed");
        connect();
      }
      await takeDown(server);
      await back();
      expect(note(page)?.value).toBe(isCleared ? "" : "My words");
      await elsewhere();
    }
  });

  it("brings back no words that were cleared while the answer was on its way", async () => {
    const { page, server } = await open();
    await type(page, "note", "My words");
    server.next = ["saved but lost"];
    server.nextRead = ["lost"];
    await send(page);
    await takeDown(server);
    const { answer, come } = later();
    server.next = [answer];
    await send(page, "Send again");
    const connect = cutOff();
    await back();
    await press(page, "Clear what I typed");
    connect();
    await come(null);
    await back();
    expect(page.textContent).toContain("that listing has ended");
    expect(note(page)?.value).toBe("");
  });

  it("claims nothing unsaved when the listing that was made here has ended and the bottle is gone", async () => {
    const { page, server } = await open();
    await type(page, "note", "My words");
    server.next = ["saved but lost"];
    server.nextRead = ["lost"];
    await send(page);
    await send(page, "Send again");
    expect(page.textContent).toContain("Your bottle is listed");
    await server.world.useBottle(bottleId);
    await takeDown(server);
    await back();
    expect(page.textContent).toContain("was opened or taken out");
    expect(page.textContent).not.toContain("My words");
    expect(requestWorkspaceNavigation("/pilot/market")).toBe(true);
  });

  it("stays on the answer when a read from before it comes late", async () => {
    const { server, page } = await open();
    const answer = later(), old = later<Response>();
    const ready = await (await fetch(`/api/pilot/market?view=bottle&id=${bottleId}`)).text();
    server.next = [answer.answer];
    await send(page);
    server.nextRead = [old.answer];
    await back();
    await answer.come(null);
    await old.come(new Response(ready));
    expect(page.querySelector("h2")?.textContent).toBe("Your bottle is listed");
  });

  it("keeps the words and the way to sign in when the sign-in ended, also until the same person is back", async () => {
    const { server, page } = await open();
    await type(page, "note", "Kept cool");
    server.signedIn = null;
    await send(page);
    expect(named(page, "Sign in in another tab").getAttribute("href")).toMatch(/^\/login\?next=/);
    expect(note(page)?.value).toBe("Kept cool");
    // Also when they look at this tab before they have signed in.
    await back();
    expect(page.querySelector("form")?.closest("[hidden]")).not.toBeNull();
    expect(alertOf(page)).toBe("You’re signed out. Sign in again in another tab, then come back here. Anything you typed is still here.");
    expect(ways(page)).toEqual(["Try again", "Clear what I typed", "Sign in in another tab"]);
    expect([...page.querySelectorAll("a")].at(-1)?.getAttribute("target")).toBe("_blank");
    server.signedIn = sam;
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await settle();
    expect(page.querySelector("form")?.closest("[hidden]")).toBeNull();
    expect(note(page)?.value).toBe("Kept cool");
    // They are signed in again, so nothing asks for it any more.
    expect(alertOf(page)).toBeUndefined();
    await send(page);
    expect(page.textContent).toContain("Your bottle is listed");
  });

  it("drops the words with a sign-out, and never says after that that they are still here", async () => {
    const { server, page } = await open();
    await type(page, "note", "Kept cool");
    server.signedIn = null;
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await settle();
    expect(page.textContent).toContain("Sign in to list a bottle from your collection.");
    expect(page.querySelector("form")).toBeNull();
    const connect = cutOff();
    await back();
    expect(alertOf(page)).toBe("We can’t show which account is signed in right now.");
    connect();
    server.signedIn = sam;
    await send(page, "Try again");
    expect(note(page)?.value).toBe("");
  });

  it("keeps the words while the bottle gets its wine page", async () => {
    const { server, page } = await open();
    await type(page, "note", "Kept cool");
    await server.world.linkWine(bottleId, null);
    await send(page);
    expect(page.textContent).toContain("Link it to one first");
    expect(page.textContent).toContain("What you typed is still here, and it wasn’t saved:Kept cool");
    const way = named(page, "Open the bottle in another tab");
    expect([way.getAttribute("href"), way.getAttribute("target")]).toEqual([`/pilot/bottles?id=${bottleId}`, "_blank"]);
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false); });
    expect(alertOf(page)).toBe("This page still holds what you typed. Drop it before you leave.");
    await server.world.linkWine(bottleId, terrasses);
    await back();
    expect(note(page)?.value).toBe("Kept cool");
    await server.world.linkWine(bottleId, null);
    await back();
    await send(page, "Drop what I typed");
    expect(focused()).toContain("Link it to one first");
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
    expect(named(page, "Open the bottle")).toBeDefined();
  });

  it("drops the held words also when they are cleared while the page is hidden", async () => {
    const { server, page } = await open();
    await type(page, "note", "Kept cool");
    await server.world.linkWine(bottleId, null);
    await back();
    const connect = cutOff();
    await back();
    await send(page, "Clear what I typed");
    connect();
    await send(page, "Try again");
    expect(page.textContent).toContain("Link it to one first");
    expect(page.textContent).not.toContain("Kept cool");
  });

  it("keeps the words in sight when the bottle can't be read any more, until the person drops them or it can", async () => {
    const { server, page } = await open();
    await type(page, "amount", "180");
    await type(page, "currency", "EUR");
    await type(page, "note", "Kept cool");
    const refuse = async () => { server.nextRead = [refusal("PEOPLE_NOT_JOINED", 403)]; await back(); };
    await refuse();
    const why = alertOf(page)!;
    expect(page.textContent).toContain("This wasn’t saved:180 EUR\nKept cool");
    expect(ways(page)).toEqual(["Join in another tab", "Drop what I typed"]);
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false); });
    expect([...page.querySelectorAll("[role=alert]")].at(-1)?.textContent).toBe("This page still holds what you typed. Drop it before you leave.");
    await back();
    expect(note(page)?.value).toBe("Kept cool");
    expect(page.querySelector("form")?.closest("[hidden]")).toBeNull();
    await refuse();
    await send(page, "Drop what I typed");
    expect(ways(page)).toEqual(["Join"]);
    expect(focused()).toContain(why);
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
    await back();
    expect([...page.querySelectorAll<HTMLInputElement>("form [name]")].map(({ value }) => value)).toEqual(["", "", ""]);
  });

  it("says that nobody knows whether the words were saved when their answer got lost before the bottle did", async () => {
    const { server, page } = await open();
    await type(page, "note", "Kept cool");
    server.next = ["lost"];
    server.nextRead = [refusal("PEOPLE_NOT_JOINED", 403)];
    await send(page);
    expect(page.textContent).toContain("We don’t know if this was saved:Kept cool");
  });

  it("is still while it is being sent, and nobody can leave", async () => {
    const { server, page } = await open();
    const { answer, come } = later();
    server.next = [answer];
    await send(page);
    expect([...page.querySelectorAll<HTMLInputElement>("form [name]")].map(({ disabled }) => disabled)).toEqual([true, true, true]);
    expect(named(page, "Listing…").getAttribute("aria-busy")).toBe("true");
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false); });
    expect(alertOf(page)).toBe("This is being sent. Wait for the answer before you leave this page.");
    await come(null);
    expect(page.textContent).toContain("Your bottle is listed");
  });

  it("drops the words on request while the page is hidden, and still takes the answer to what was sent", async () => {
    const { server, page } = await open();
    await type(page, "note", "Kept cool");
    const { answer, come } = later();
    server.next = [answer];
    await send(page);
    const connect = cutOff();
    await back();
    await send(page, "Clear what I typed");
    expect(note(page)?.value).toBe("");
    connect();
    await come(null);
    await send(page, "Try again");
    expect(page.querySelector("h2")?.textContent).toBe("Your bottle is listed");
  });

  it("says nothing about another listing while its own is on its way", async () => {
    const { server, page } = await open();
    await type(page, "note", "Kept cool");
    const { answer, come } = later<"lost">();
    server.next = [answer];
    await send(page);
    await run(server.world, sam, { kind: "create_listing", bottleId, price: null, note: "Kept cool", historyIds: [] });
    await back();
    expect(note(page)?.value).toBe("Kept cool");
    expect(page.textContent).not.toMatch(/already have a listing|wasn’t saved/);
    await come("lost");
    expect(page.textContent).toContain("Your bottle is listed. We didn’t get a clear answer before");
  });

  it("goes to the answer also when it came while the account was being checked", async () => {
    const { server, page } = await open();
    const { answer, come } = later();
    server.next = [answer];
    await send(page);
    const show = holdAccount();
    await back();
    await come(null);
    expect(page.querySelector("h2")?.closest("[hidden]")).not.toBeNull();
    await show(sam);
    expect(focused()).toBe("Your bottle is listed");
  });

  it("keeps what was typed when the person comes back to the tab, also without a connection, and never shows it to anyone else", async () => {
    const { server, page } = await open();
    await type(page, "note", "Kept cool");
    const answers = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await back();
    expect(page.querySelector("form")?.closest("[hidden]")).not.toBeNull();
    expect(alertOf(page)).toContain("Anything you typed is still here.");
    expect(ways(page)).toEqual(["Try again", "Clear what I typed"]);
    vi.stubGlobal("fetch", answers);
    await send(page, "Try again");
    expect(page.querySelector("form")?.closest("[hidden]")).toBeNull();
    expect(page.querySelector<HTMLTextAreaElement>("[name=note]")?.value).toBe("Kept cool");
    server.signedIn = bea;
    await back();
    expect(page.querySelector("form")).toBeNull();
  });
});
