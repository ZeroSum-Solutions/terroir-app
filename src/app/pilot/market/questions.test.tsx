// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { cleanup, click } from "@/test/render";

import { openAsked } from "./listing-test-helpers";
import { back, bea, dialog, elsewhere, later, named, onScreens, pretendMarket, press, primaries, run, sam, section, show, terrasses, uuid, type Server } from "./market-test-helpers";
import { OneListing } from "./one-listing";
import { MyQuestions } from "./questions";

/** Sam's listing, and Bea's question about it unless `words` is null. */
async function listed(server: Server, words: string | null = "Is the label clean?") {
  const { bottleId } = await server.world.addBottle(sam, { wine: terrasses });
  const { listingId } = await run(server.world, sam, { kind: "create_listing", bottleId, price: { amountMinor: "18000", currency: "EUR" }, note: null, historyIds: [] });
  const enquiryId = words === null ? "" : (await run(server.world, bea, { kind: "enquire", listingId, words })).enquiryId;
  return { bottleId, listingId, enquiryId };
}
/** Bea's offer in her question, and Sam's yes to it. */
async function agreeOn({ world }: Server, enquiryId: string) {
  const { offerId } = await run(world, bea, { kind: "make_offer", enquiryId, seenVersion: 1, price: { amountMinor: "15000", currency: "EUR" }, terms: "market-terms-test-1" });
  return run(world, sam, { kind: "accept_offer", offerId, terms: "market-terms-test-1" });
}

onScreens();

describe("what members asked the seller", () => {
  it("shows who asked what, and opens a chat to answer", async () => {
    const server = await pretendMarket(sam);
    const { listingId, enquiryId } = await listed(server);
    const page = await show(<OneListing listingId={listingId} />);
    const questions = section(page, "Questions about it");
    expect(questions.textContent).toContain("Bea Sample");
    expect(questions.textContent).toContain("Is the label clean?");
    expect(questions.textContent).toContain("December 26, 2026");
    expect(questions.textContent).not.toContain("can’t be shown now");
    expect(named(questions, "Answer in a chat").getAttribute("aria-label")).toBe("Answer in a chat, Bea Sample");
    await press(questions, "Answer in a chat");
    expect(server.sent.map(({ command }) => command)).toEqual([{ kind: "answer_enquiry", enquiryId }]);
    const link = named(questions, "Open the chat");
    expect(link.getAttribute("href")).toMatch(/^\/pilot\/inbox\/chat\?id=[0-9a-f-]{36}$/);
    expect(link.getAttribute("aria-label")).toBe("Open the chat, Bea Sample");
    expect(document.activeElement).toBe(link);
    expect(questions.textContent).toContain("Your answer goes in your chat with them, unless one of you left it.");
    expect(named(questions, "Answer in a chat")).toBeUndefined();
  });

  it.each([[sam, "listing_enquiry"], [bea, "listing"]])("reports the very item that stands beside the button (%#)", async (reader, kind) => {
    const server = await pretendMarket(reader);
    const { listingId, enquiryId } = await listed(server);
    const page = await show(<OneListing listingId={listingId} />);
    await press(page, "Report");
    await click(dialog().querySelector("[type=radio]")!);
    await press(dialog(), "Send report");
    expect(server.sent[0].command).toMatchObject({ kind: "report", item: { kind, id: kind === "listing" ? listingId : enquiryId } });
  });

  it("takes the focus from nobody who went on while the chat was being opened", async () => {
    const server = await pretendMarket(sam);
    const page = await show(<OneListing listingId={(await listed(server)).listingId} />);
    const { answer, come } = later();
    server.next = [answer];
    await press(page, "Answer in a chat");
    const link = named(page, "See the wine’s page");
    link.focus();
    await come(null);
    expect(named(page, "Open the chat")).toBeDefined();
    expect(document.activeElement).toBe(link);
  });

  it.each([
    ["the question is hidden", (server: Server, enquiryId: string) => server.world.hide("listing_enquiry", enquiryId)],
    ["the buyer hid their name", (server: Server) => server.world.set(bea, { consent: "withdrawn" })],
  ])("says where to go on when the offer was accepted and %s", async (_, change) => {
    const server = await pretendMarket(sam);
    const { listingId, enquiryId } = await listed(server);
    await agreeOn(server, enquiryId);
    const page = await show(<OneListing listingId={listingId} />);
    expect(page.textContent).not.toContain("can’t be shown now");
    await change(server, enquiryId);
    await back();
    const questions = section(page, "Questions about it");
    expect(questions.textContent).toContain("There are no questions to show.");
    expect(questions.textContent).toContain("The question of the buyer whose offer you accepted can’t be shown now. Your chat with them is in your inbox.");
    expect(named(questions, "Open your inbox").getAttribute("href")).toBe("/pilot/inbox");
  });

  it("names no missing buyer while the list isn't new, isn't whole, or shows them", async () => {
    const server = await pretendMarket(sam);
    const { listingId, enquiryId } = await listed(server);
    const { offerId } = await run(server.world, bea, { kind: "make_offer", enquiryId, seenVersion: 1, price: { amountMinor: "15000", currency: "EUR" }, terms: "market-terms-test-1" });
    const page = await show(<OneListing listingId={listingId} />);
    const claims = () => page.textContent!.includes("can’t be shown now");
    await run(server.world, sam, { kind: "accept_offer", offerId, terms: "market-terms-test-1" });
    const { answer, come } = later<"lost">();
    // On a return the questions are asked for first.
    server.nextRead = [answer, null];
    await back();
    expect(page.textContent).toContain("You accepted an offer");
    expect(claims()).toBe(false);
    await come("lost");
    expect(page.textContent).toContain("Offers EUR 150.00");
    expect(claims()).toBe(false);
    await back();
    // The buyer takes it back, and only the listing isn't read again.
    await run(server.world, bea, { kind: "withdraw_offer", offerId });
    server.nextRead = [null, "lost"];
    await back();
    expect(page.textContent).toContain("Took back an offer of EUR 150.00.");
    expect(claims()).toBe(false);
    await cleanup();
    // The rest of the list may hold the question.
    await agreeOn(server, enquiryId);
    server.nextRead = [null, Response.json({ version: 1, accountId: sam, view: "enquiries", body: { rows: [], next: uuid(77) } })];
    const parts = await show(<OneListing listingId={listingId} />);
    expect(parts.textContent).not.toContain("can’t be shown now");
  });

  it("has no doubt about an answer any more once the page has shown that it was saved, also when the question goes after that", async () => {
    const { page, server } = await openAsked({ reader: sam, offer: { amountMinor: "15000", currency: "EUR" } });
    const questions = section(page, "Questions about it");
    await press(page, "Accept");
    server.next = ["saved but lost"];
    await press(dialog(), "Accept");
    expect(questions.textContent).toContain("You accepted EUR 150.00.");
    await server.world.set(bea, { consent: "withdrawn" });
    await press(page, "The sale is done");
    expect(questions.textContent).toContain("The question of the buyer whose offer you accepted can’t be shown now.");
    expect(questions.textContent).not.toContain("That question can’t be shown any more.");
  });

  it("names the missing buyer also when another one's closed offer stands there", async () => {
    const server = await pretendMarket(sam);
    const { listingId, enquiryId } = await listed(server);
    await server.world.addMember("Carl Sample", uuid(3));
    const other = await run(server.world, uuid(3), { kind: "enquire", listingId, words: "Hello" });
    await run(server.world, uuid(3), { kind: "make_offer", enquiryId: other.enquiryId, seenVersion: 1, price: { amountMinor: "14000", currency: "EUR" }, terms: "market-terms-test-1" });
    await agreeOn(server, enquiryId);
    await server.world.set(bea, { consent: "withdrawn" });
    const page = await show(<OneListing listingId={listingId} />);
    expect(page.textContent).toContain("The offer of EUR 140.00 is closed.");
    expect(page.textContent).toContain("The question of the buyer whose offer you accepted can’t be shown now.");
  });

  it("goes on in the row when the chat turns out to be open already", async () => {
    const server = await pretendMarket(sam);
    const { listingId, enquiryId } = await listed(server);
    const page = await show(<OneListing listingId={listingId} />);
    named(page, "Answer in a chat").focus();
    await run(server.world, sam, { kind: "answer_enquiry", enquiryId });
    await back();
    expect(named(page, "Open the chat")).toBeDefined();
    expect(document.activeElement).toBe(section(page, "Questions about it").querySelector("li"));
  });

  it("asks for a missing age answer without a second main button", async () => {
    const server = await pretendMarket(sam);
    const { listingId, enquiryId } = await listed(server);
    await agreeOn(server, enquiryId);
    await server.world.set(sam, { ageConfirmed: false });
    const page = await show(<OneListing listingId={listingId} />);
    expect(named(page, "Open your profile")).toBeDefined();
    expect(primaries(page)).toEqual(["The sale is done"]);
  });

  it("says why the chat wasn't opened, and lets the seller try again", async () => {
    const server = await pretendMarket(sam);
    const page = await show(<OneListing listingId={(await listed(server)).listingId} />);
    server.next = ["lost"];
    await press(page, "Answer in a chat");
    expect(document.activeElement?.getAttribute("role")).toBe("alert");
    await press(page, "Answer in a chat");
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(named(page, "Open the chat")).toBeDefined();
  });

  it.each([["blocked the seller", ({ world }: Server) => world.block(bea, sam)], ["hid their name", ({ world }: Server) => world.set(bea, { consent: "withdrawn" })]])(
    "takes a question away that can't be answered any more, because the buyer %s", async (_, go) => {
      const server = await pretendMarket(sam);
      const page = await show(<OneListing listingId={(await listed(server)).listingId} />);
      await go(server);
      await press(page, "Answer in a chat");
      const questions = section(page, "Questions about it");
      expect(named(questions, "Answer in a chat")).toBeUndefined();
      expect(questions.textContent).toBe("Questions about itThat question can’t be shown any more. Nothing was saved.There are no questions to show.");
      expect(document.activeElement?.getAttribute("role")).toBe("alert");
    });

  it("shows the chat that was opened although its answer got lost, and has no doubt about it later", async () => {
    const server = await pretendMarket(sam);
    const page = await show(<OneListing listingId={(await listed(server)).listingId} />);
    server.next = ["saved but lost"];
    await press(page, "Answer in a chat");
    const questions = section(page, "Questions about it");
    expect(named(questions, "Open the chat")).toBeDefined();
    expect(named(questions, "Answer in a chat")).toBeUndefined();
    expect(document.activeElement).toBe(questions.querySelector("li"));
    await server.world.set(bea, { consent: "withdrawn" });
    await press(page, "Take it down");
    await press(dialog(), "Take it down");
    expect(questions.textContent).not.toContain("That question can’t be shown any more.");
  });

  it("claims nothing when there are none, and never shows one listing's questions on another", async () => {
    const server = await pretendMarket(sam);
    await listed(server);
    const { listingId } = await listed(server, null);
    const questions = section(await show(<OneListing listingId={listingId} />), "Questions about it");
    expect(questions.textContent).toContain("There are no questions to show.");
    expect(questions.textContent).not.toContain("can’t be shown now");
  });

  it("leaves one main button at most, for each side", async () => {
    const server = await pretendMarket(sam);
    const { listingId, enquiryId } = await listed(server);
    expect(primaries(await show(<OneListing listingId={listingId} />))).toEqual([]);
    await run(server.world, sam, { kind: "answer_enquiry", enquiryId });
    server.signedIn = bea;
    await elsewhere();
    expect(primaries(await show(<OneListing listingId={listingId} />))).toEqual(["Open the chat"]);
  });
});

describe("everything the reader asked", () => {
  it("shows each with its listing, also one that they can't see any more", async () => {
    const server = await pretendMarket(bea);
    const first = await listed(server, "The first");
    server.time.now += 1000;
    const second = await listed(server, "The second");
    server.time.now += 1000;
    const third = await listed(server, "The third");
    const { chatId } = await run(server.world, sam, { kind: "answer_enquiry", enquiryId: second.enquiryId });
    const other = await agreeOn(server, third.enquiryId);
    await run(server.world, sam, { kind: "end_listing", listingId: second.listingId, outcome: "taken_down" });
    await server.world.hide("listing", first.listingId);
    await server.world.hide("listing_enquiry", third.enquiryId);
    const page = await show(<MyQuestions />);
    const [hidden, answered, unseen] = page.querySelectorAll("li");
    expect(hidden.textContent).toContain("A moderator hid your question");
    expect(hidden.textContent).not.toContain("The third");
    expect(named(hidden, "See the decision").getAttribute("href")).toBe("/pilot/safety");
    // The sale goes on in the chat, also when the question is hidden.
    expect(named(hidden, "Open the chat").getAttribute("href")).toBe(`/pilot/inbox/chat?id=${other.chatId}`);
    expect(named(hidden, "Take it back").getAttribute("aria-label")).toBe("Take it back, Les Terrasses, EUR 150.00");
    for (const row of [hidden, answered]) expect(named(row, "Open the chat").getAttribute("aria-label")).toBe("Open the chat, Les Terrasses");
    expect(answered.textContent).toContain("The second");
    expect(answered.textContent).toContain("The seller ended this listing.");
    expect([...answered.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual([`/pilot/market/listing?id=${second.listingId}`, `/pilot/inbox/chat?id=${chatId}`]);
    expect(unseen.textContent).toContain("You can’t see this listing now.");
    expect(unseen.textContent).toContain("The first");
    // Its page says what is missing, such as an age answer.
    expect([...unseen.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")])).toEqual([["Look it up", `/pilot/market/listing?id=${first.listingId}`]]);
    expect(named(unseen, "Look it up").getAttribute("aria-label")).toBe("Look it up, asked on December 26, 2026");
  });

  it("leads to the listings when there is none", async () => {
    await pretendMarket(bea);
    expect(named(await show(<MyQuestions />), "See all listings").getAttribute("href")).toBe("/pilot/market");
  });
});
