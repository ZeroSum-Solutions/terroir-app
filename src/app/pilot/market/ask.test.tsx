// @vitest-environment happy-dom
import { act } from "react";
import { describe, expect, it } from "vitest";

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";

import { openListing } from "./listing-test-helpers";
import { alertOf, back, bea, cutOff, elsewhere, focused, later, named, onScreens, pretendMarket, press, run, sam, section, show, terrasses, type, uuid, ways, type Server } from "./market-test-helpers";
import { OneListing } from "./one-listing";

/** Sam's listing, and Bea's question about it unless `words` is null. */
async function listed(server: Server, words: string | null = "Is the label clean?") {
  const { bottleId } = await server.world.addBottle(sam, { wine: terrasses });
  const { listingId } = await run(server.world, sam, { kind: "create_listing", bottleId, price: { amountMinor: "18000", currency: "EUR" }, note: null, historyIds: [] });
  const enquiryId = words === null ? "" : (await run(server.world, bea, { kind: "enquire", listingId, words })).enquiryId;
  return { bottleId, listingId, enquiryId };
}

onScreens();

describe("asking about a listing", () => {
  it("sends the question once, and then shows it with what came of it", async () => {
    const server = await pretendMarket(bea);
    const { listingId } = await listed(server, null);
    const page = await show(<OneListing listingId={listingId} />);
    await type(page, "words", "  Is the label clean?\t ");
    await press(page, "Send");
    expect(server.sent.map(({ command }) => command)).toEqual([{ kind: "enquire", listingId, words: "Is the label clean?" }]);
    const asked = section(page, "Your question");
    expect(asked.textContent).toContain("Sent.");
    expect(asked.textContent).toContain("Is the label clean?");
    expect(asked.textContent).toContain("The seller hasn’t answered yet.");
    expect(asked.textContent).toContain("December 26, 2026");
    expect(document.activeElement?.textContent).toBe("Your question");
    expect(page.querySelector("textarea")).toBeNull();
  });

  it("leads to the chat once the seller opened it", async () => {
    const server = await pretendMarket(bea);
    const { listingId, enquiryId } = await listed(server);
    const page = await show(<OneListing listingId={listingId} />);
    expect(named(page, "Open the chat")).toBeUndefined();
    const { chatId } = await run(server.world, sam, { kind: "answer_enquiry", enquiryId });
    await back();
    expect(section(page, "Your question").textContent).toContain("The seller opened a chat with you.");
    expect(named(page, "Open the chat").getAttribute("href")).toBe(`/pilot/inbox/chat?id=${chatId}`);
  });

  it("promises no answer, which not every seller can give", async () => {
    const server = await pretendMarket(bea);
    const page = await show(<OneListing listingId={(await listed(server, null)).listingId} />);
    const hint = document.getElementById(page.querySelector("textarea")!.getAttribute("aria-describedby")!)!;
    expect(hint.textContent).toContain("An answer comes in a chat with them, but not every seller answers.");
  });

  it("says what is missing, and sends nothing", async () => {
    const server = await pretendMarket(bea);
    const page = await show(<OneListing listingId={(await listed(server, null)).listingId} />);
    await type(page, "words", " \n ");
    await press(page, "Send");
    const field = page.querySelector("textarea")!;
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)?.textContent)).toContain("Write your question first.");
    expect(document.activeElement).toBe(field);
    expect(server.sent).toEqual([]);
  });

  it("asks before it lets go of words that weren't sent", async () => {
    const server = await pretendMarket(bea);
    const page = await show(<OneListing listingId={(await listed(server, null)).listingId} />);
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
    await type(page, "words", "Is the label");
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false); });
  });

  it("keeps the words when no answer comes, and doesn't ask twice when they are sent again", async () => {
    const server = await pretendMarket(bea);
    const { listingId } = await listed(server, null);
    const page = await show(<OneListing listingId={listingId} />);
    await type(page, "words", "Is it still there?");
    server.next = ["saved but lost"];
    server.nextRead = ["lost"];
    await press(page, "Send");
    expect(page.querySelector("textarea")!.value).toBe("Is it still there?");
    expect(page.querySelector("[role=alert]")).not.toBeNull();
    await press(page, "Send again");
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(section(page, "Your question").textContent).toContain("Is it still there?");
  });

  it("doesn't throw the words away when it was asked already on another page", async () => {
    const server = await pretendMarket(bea);
    const { listingId } = await listed(server, null);
    const page = await show(<OneListing listingId={listingId} />);
    await run(server.world, bea, { kind: "enquire", listingId, words: "The first one" });
    await type(page, "words", "The second one");
    await press(page, "Send");
    expect(page.querySelector("textarea")!.value).toBe("The second one");
    await back();
    expect(page.querySelector("textarea")!.value).toBe("The second one");
    await press(page, "See what you asked");
    expect(section(page, "Your question").textContent).toContain("The first one");
    expect(section(page, "Your question").textContent).not.toContain("Sent.");
    expect(document.activeElement?.textContent).toBe("Your question");
  });

  it("keeps what is being typed when a return to the tab shows that it was asked elsewhere, and says why it can't be sent", async () => {
    const server = await pretendMarket(bea);
    const { listingId } = await listed(server, null);
    const page = await show(<OneListing listingId={listingId} />);
    await type(page, "words", "Where was it kept?");
    await run(server.world, bea, { kind: "enquire", listingId, words: "Hello" });
    await back();
    expect(page.querySelector("textarea")!.value).toBe("Where was it kept?");
    expect(page.querySelector("[role=alert]")?.textContent).toBe("You already asked about this listing, so this can’t be sent.");
    expect(named(page, "Send")).toBeUndefined();
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false); });
    expect(page.querySelector("form")!.textContent).toContain("Look at what you asked, or clear this, before you leave this page.");
    // Nothing goes away under somebody who types.
    await type(page, "words", "");
    expect(page.querySelector("textarea")).not.toBeNull();
    await press(page, "See what you asked");
    expect(section(page, "Your question").textContent).toContain("Hello");
    expect(focused()).toBe("Your question");
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
  });

  it("goes on to the question by itself when it is the one that was sent, and only its answer got lost", async () => {
    const server = await pretendMarket(bea);
    const page = await show(<OneListing listingId={(await listed(server, null)).listingId} />);
    await type(page, "words", "Is it still there?");
    server.next = ["saved but lost"];
    await press(page, "Send");
    expect(page.querySelector("textarea")).toBeNull();
    expect(section(page, "Your question").textContent).toContain("Is it still there?");
    expect(focused()).toBe("Your question");
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
  });

  it("keeps what was added to a question whose answer got lost, and doesn't ask for it to be sent again", async () => {
    const server = await pretendMarket(bea);
    const page = await show(<OneListing listingId={(await listed(server, null)).listingId} />);
    await type(page, "words", "Is it still there?");
    server.next = ["saved but lost"];
    server.nextRead = ["lost"];
    await press(page, "Send");
    await type(page, "words", "Is it still there? And is the capsule whole?");
    expect(named(page, "Send again")).toBeUndefined();
    await back();
    expect(page.querySelector("textarea")!.value).toBe("Is it still there? And is the capsule whole?");
    expect(alertOf(page)).toBe("You already asked about this listing, so this can’t be sent.");
    expect(page.textContent).not.toContain("send it again");
  });

  it("keeps a question whose answer got lost when another one was sent before it, because nobody can tell which was saved", async () => {
    const server = await pretendMarket(bea);
    const page = await show(<OneListing listingId={(await listed(server, null)).listingId} />);
    await type(page, "words", "Is it still there?");
    server.next = ["saved but lost", "lost"];
    server.nextRead = ["lost", "lost"];
    await press(page, "Send");
    await type(page, "words", "Is it still there, and is the label clean?");
    await press(page, "Send");
    await back();
    expect(page.querySelector<HTMLTextAreaElement>("[name=words]")?.value).toBe("Is it still there, and is the label clean?");
    expect(page.textContent).toContain("You already asked about this listing, so this can’t be sent.");
    await press(page, "See what you asked");
    expect(page.textContent).toContain("Is it still there?");
  });

  it("keeps what is being typed in sight when the listing goes off show, and in its field once it is back", async () => {
    const server = await pretendMarket(bea);
    const { listingId } = await listed(server, null);
    await server.world.addMember("Carl Sample", uuid(3));
    const { enquiryId } = await run(server.world, uuid(3), { kind: "enquire", listingId, words: "Hello" });
    const page = await show(<OneListing listingId={listingId} />);
    await type(page, "words", "Where was it kept?");
    page.querySelector("textarea")!.focus();
    const { offerId } = await run(server.world, uuid(3), { kind: "make_offer", enquiryId, seenVersion: 1, price: { amountMinor: "15000", currency: "EUR" }, terms: "market-terms-test-1" });
    await run(server.world, sam, { kind: "accept_offer", offerId, terms: "market-terms-test-1" });
    await back();
    expect(alertOf(page)).toBe("We can't find that. It may have been removed.");
    expect(page.textContent).toContain("This wasn’t saved:Where was it kept?");
    expect(ways(page)).toEqual(["See all listings", "Drop what I typed"]);
    // The field had the focus, and nobody sees it now.
    expect(focused()).toContain("This wasn’t saved:");
    await run(server.world, sam, { kind: "reopen_listing", listingId });
    await back();
    expect(page.querySelector("textarea")!.value).toBe("Where was it kept?");
    await press(page, "Send");
    expect(section(page, "Your question").textContent).toContain("Where was it kept?");
  });

  it("goes on somewhere on the page when an empty field goes, because it was asked elsewhere", async () => {
    const server = await pretendMarket(bea);
    const { listingId } = await listed(server, null);
    const page = await show(<OneListing listingId={listingId} />);
    page.querySelector("textarea")!.focus();
    await run(server.world, bea, { kind: "enquire", listingId, words: "Hello" });
    await back();
    expect(page.querySelector("textarea")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("says nothing wrong about a field that was cleared or is being typed in", async () => {
    const server = await pretendMarket(bea);
    const page = await show(<OneListing listingId={(await listed(server, null)).listingId} />);
    const wrong = () => [page.querySelector("textarea")!.hasAttribute("aria-invalid"), page.textContent!.includes("Write your question first.")];
    await press(page, "Send");
    expect(wrong()).toEqual([true, true]);
    await type(page, "words", "W");
    expect(wrong()).toEqual([false, false]);
    await type(page, "words", " ");
    await press(page, "Send");
    const connect = cutOff();
    await back();
    await press(page, "Clear what I typed");
    connect();
    await press(page, "Try again");
    expect(wrong()).toEqual([false, false]);
    // A pasted question that is too long isn't cut without a word.
    await type(page, "words", "x".repeat(1001));
    await press(page, "Send");
    expect(page.textContent).toContain("Shorten your question to 1000 characters.");
    expect(page.querySelector("textarea")!.hasAttribute("maxlength")).toBe(false);
  });

  it("is still while it is being sent, and empties on request while the page is hidden", async () => {
    const server = await pretendMarket(bea);
    const page = await show(<OneListing listingId={(await listed(server, null)).listingId} />);
    await type(page, "words", " ");
    await press(page, "Send");
    await type(page, "words", "Is it still there?");
    const { answer, come } = later<"lost">();
    server.next = [answer];
    await press(page, "Send");
    expect(page.querySelector("textarea")!.disabled).toBe(true);
    await come("lost");
    const connect = cutOff();
    await back();
    await press(page, "Clear what I typed");
    connect();
    await press(page, "Try again");
    expect(page.querySelector("textarea")!.value).toBe("");
    expect(page.querySelector("textarea")!.hasAttribute("aria-invalid")).toBe(false);
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
  });

  it("shows the question also when the listing can't be read again after it was sent", async () => {
    const server = await pretendMarket(bea);
    const page = await show(<OneListing listingId={(await listed(server, null)).listingId} />);
    await type(page, "words", "Is it still there?");
    server.nextRead = ["lost", "lost"];
    await press(page, "Send");
    expect(page.querySelector("textarea")).toBeNull();
    expect(section(page, "Your question").textContent).toContain("Sent.");
    await press(section(page, "Your question"), "Try again");
    expect(section(page, "Your question").textContent).toContain("Is it still there?");
  });

  it("says that a question a moderator hid can't be opened, and where to see more", async () => {
    const server = await pretendMarket(bea);
    const { listingId, enquiryId } = await listed(server);
    await server.world.hide("listing_enquiry", enquiryId);
    const page = await show(<OneListing listingId={listingId} />);
    expect(section(page, "Your question").textContent).toContain("It can’t be opened now.");
    expect(named(page, "See all your questions").getAttribute("href")).toBe("/pilot/market?show=asked");
  });

  it("leads to the listings, and not to an empty list, when a question was refused because the listing is gone", async () => {
    const { page, server, listingId } = await openListing({ reader: bea });
    await type(page, "words", "Is it clean?");
    await server.world.hide("listing", listingId);
    await press(page, "Send");
    expect(alertOf(page)).toContain("We can't find that.");
    expect(ways(page)).toEqual(["See all listings", "Drop what I typed"]);
  });

  it("leads to one's own questions when the answer got lost and the listing is gone", async () => {
    const { page, server, listingId } = await openListing({ reader: bea });
    await type(page, "words", "Is it clean?");
    await server.world.hide("listing", listingId);
    server.next = ["lost"];
    await press(page, "Send");
    expect(ways(page)).toEqual(["See all your questions", "Drop what I typed"]);
  });

  it("offers no question to the seller, and none on a listing that is off show", async () => {
    const server = await pretendMarket(sam);
    const { listingId } = await listed(server);
    expect((await show(<OneListing listingId={listingId} />)).querySelector("textarea")).toBeNull();
    server.signedIn = bea;
    await elsewhere();
    await run(server.world, sam, { kind: "end_listing", listingId, outcome: "taken_down" });
    const page = await show(<OneListing listingId={listingId} />);
    expect(page.querySelector("textarea")).toBeNull();
    expect(section(page, "Your question").textContent).toContain("Is the label clean?");
  });
});
