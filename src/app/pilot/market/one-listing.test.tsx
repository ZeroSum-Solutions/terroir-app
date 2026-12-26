// @vitest-environment happy-dom
import { act, useState } from "react";
import { describe, expect, it } from "vitest";

import { FORMER_MEMBER, NAME_HIDDEN } from "@/domains/pilot/people/port";
import { cleanup, click, mount } from "@/test/render";

import { openListing, past, type Context } from "./listing-test-helpers";
import { PersonName } from "./market-parts";
import { agree, alertOf, askAndOffer, back, bea, buttons, cutOff, dialog, elsewhere, focused, holdAccount, later, named, onScreens, press, pretendMarket, refusal, run, sam, settle, show, terrasses, type, uuid, ways } from "./market-test-helpers";
import { historyWords, whenWords } from "./market-words";
import { OneListing } from "./one-listing";

onScreens();

describe("somebody else's listing", () => {
  it("shows the bottle, the seller's price and note, who sells it and until when", async () => {
    const { page, listingId } = await openListing({ reader: bea });
    for (const words of ["Les Terrasses", "Clos Exemple, 2019, 750 ml", "EUR 180.00", "What the seller asks. Terroir doesn’t check it.", "Sam Sample", "One of three.", "On show until January 25, 2027.", "Terroir takes no money"]) {
      expect(page.textContent).toContain(words);
    }
    expect(page.querySelector('a[href^="/pilot/people?id="]')?.textContent).toMatch(/^Sam Sample@/);
    expect(named(page, "See the wine’s page").getAttribute("href")).toBe(`/pilot/wines?id=${terrasses.wineId}&vintage=${terrasses.editionId}`);
    expect(buttons(page)).toEqual(["Send", "Report"]);
    expect(page.textContent).not.toContain(listingId);
  });

  it("tells what Terroir recorded from what the seller says, line by line", async () => {
    const { page } = await openListing({ reader: bea, history: past });
    const lines = [...page.querySelectorAll("ol li")];
    expect(lines.map((line) => line.querySelector("p")?.textContent)).toEqual(["May 2019 · The seller says so", "November 2, 2026 · Recorded by Terroir"]);
    expect(lines[0].textContent).toContain("Six bottles.\nI have the receipt.How they know: a receipt or other paper. They are sure.");
    expect(lines[1].querySelector("h3")?.textContent).toBe("Added to the seller’s collection");
    expect(lines.map((line) => line.className.includes("border-dashed"))).toEqual([true, false]);
  });

  it("never lets an empty past look like a clean one", async () => {
    const { page } = await openListing({ reader: bea });
    expect(page.textContent).toContain("The seller shows no history of this bottle. There may still be something to know, so ask.");
    await elsewhere();
    // Whoever has asked can't ask again, and nobody can once it is off show.
    const asked = await openListing({ reader: bea, prepare: ({ server: { world }, listingId }) => run(world, bea, { kind: "enquire", listingId, words: "Hello" }) });
    expect(asked.page.textContent).toContain("There may still be something to know.");
    expect(asked.page.textContent).not.toContain("so ask");
  });

  it("says that the seller waits for offers when there is no price", async () => {
    const { page } = await openListing({ reader: bea, price: null, note: null });
    expect(page.textContent).toContain("No price givenThe seller waits for offers.");
    expect(page.textContent).not.toContain("The seller’s note");
  });

  it("never says that anybody waits for offers once the listing takes none", async () => {
    for (const reader of [bea, sam]) {
      const { page } = await openListing({ reader, price: null, prepare: agree });
      expect(page.textContent).toContain("No price given");
      expect(page.textContent).not.toMatch(/waits? for offers/);
      await cleanup();
      window.dispatchEvent(new Event("terroir:session-changed"));
    }
  });

  it("names a seller who left or whose name is hidden without a way to them, and a wine whose page was taken away", async () => {
    const { page } = await openListing({ reader: bea, prepare: async ({ server: { world }, listingId }) => {
      await run(world, bea, { kind: "enquire", listingId, words: "Hello" });
      await world.hide("wine_page", terrasses.wineId);
    } });
    expect(page.textContent).toContain("A bottle without a wine page750 ml. The page of this wine was taken away.");
    expect(named(page, "See the wine’s page")).toBeUndefined();
    const hidden = await mount(<><PersonName person={{ state: "hidden", memberId: sam }} /><PersonName person={{ state: "former" }} /></>);
    expect(hidden.textContent).toBe(NAME_HIDDEN + FORMER_MEMBER);
    expect(hidden.querySelector("a")).toBeNull();
  });

  it.each([
    ["taken down", async ({ server, listingId }: Context) => { await run(server.world, bea, { kind: "enquire", listingId, words: "Hello" }); await run(server.world, sam, { kind: "end_listing", listingId, outcome: "taken_down" }); }, "The seller ended this listing.", "No history of this bottle is shown here."],
    ["run out", async ({ server, listingId }: Context) => { await run(server.world, bea, { kind: "enquire", listingId, words: "Hello" }); await server.world.expire(listingId); }, "This listing has run out.", "The seller shows no history"],
    ["opened", async ({ server, listingId, bottleId }: Context) => { await run(server.world, bea, { kind: "enquire", listingId, words: "Hello" }); await server.world.useBottle(bottleId); }, "The bottle was opened or taken out of the seller’s collection, so this is off show.", "The seller shows no history"],
    ["agreed, then opened", async (context: Context) => { await agree(context); await context.server.world.useBottle(context.bottleId); }, "nobody else can make one now. The bottle was opened or taken out of the seller’s collection.", "The seller shows no history"],
  ])("tells a member who asked what became of one that was %s", async (_, prepare, state, history) => {
    const { page } = await openListing({ reader: bea, prepare });
    expect(page.textContent).toContain(state);
    expect(page.textContent).toContain(history);
  });

  it("has one answer for a listing that is gone, hidden or another person's to see", async () => {
    const { page } = await openListing({ reader: bea, prepare: ({ server, listingId }) => server.world.hide("listing", listingId) });
    expect(alertOf(page)).toBe("We can't find that. It may have been removed.");
    expect(page.textContent).not.toContain("Terrasses");
    expect(named(page, "See all listings").getAttribute("href")).toBe("/pilot/market");
  });

  it("takes the listing away when it is hidden while somebody reads it, and keeps it when only the answer is lost", async () => {
    const { page, server, listingId } = await openListing({ reader: bea });
    server.nextRead = ["lost"];
    await back();
    expect(page.textContent).toContain("EUR 180.00");
    expect(alertOf(page)).toContain("What you see below may be old.");
    await press(page, "Try again");
    expect(alertOf(page)).toBeUndefined();
    await server.world.hide("listing", listingId);
    await back();
    expect(page.textContent).not.toContain("EUR 180.00");
    expect(focused()).toContain("We can't find that.");
  });

  it("gives a refusal the focus only when nobody went elsewhere, and only once the page shows", async () => {
    const gone = await openListing({ reader: bea });
    const outside = document.body.appendChild(document.createElement("button"));
    outside.focus();
    await gone.server.world.hide("listing", gone.listingId);
    await back();
    expect(alertOf(gone.page)).toContain("We can't find that.");
    expect(document.activeElement).toBe(outside);
    outside.remove();
    await elsewhere();
    const { server, listingId } = await openListing({ reader: bea });
    const { answer, come } = later();
    server.nextRead = [answer];
    await back();
    await server.world.hide("listing", listingId);
    const confirm = holdAccount();
    await back();
    await come(null);
    await confirm(bea);
    expect(focused()).toContain("We can't find that.");
  });

  it("says that it is loading, and asks once more who is signed in when a read was made for somebody else", async () => {
    const { page, server, listingId } = await openListing({ reader: bea });
    const others = { version: 1, accountId: sam, view: "listing", body: (await (await fetch(`/api/pilot/market?view=listing&id=${listingId}`)).json()).body };
    server.nextRead = [Response.json(others)];
    await back();
    expect(alertOf(page)).toBeUndefined();
    expect(page.textContent).toContain("EUR 180.00");
    await cleanup();
    const { answer, come } = later();
    server.nextRead = [answer];
    const slow = await show(<OneListing listingId={listingId} />);
    expect(slow.querySelector("[role=status]")?.textContent).toBe("Loading…");
    await come(null);
    expect(slow.textContent).toContain("EUR 180.00");
  });

  it("asks before it goes to the seller while a question is typed", async () => {
    const { page } = await openListing({ reader: bea });
    await type(page, "words", "Was it kept cool?");
    const link = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => { page.querySelector('a[href^="/pilot/people?id="]')!.dispatchEvent(link); });
    expect(link.defaultPrevented).toBe(true);
  });

  it("never shows one member's question to the next one who signs in", async () => {
    const { page, server } = await openListing({ reader: bea });
    await type(page, "words", "Was it kept cool?");
    await server.world.addMember("Carl Sample", uuid(3));
    server.signedIn = uuid(3);
    await back();
    expect(page.textContent).toContain("EUR 180.00");
    expect(page.querySelector("textarea")?.value).toBe("");
  });

  it("starts anew for another listing, and shows nothing of the first one under it", async () => {
    const server = await pretendMarket(bea);
    const list = async (name: string) => {
      const { bottleId } = await server.world.addBottle(sam, { wine: { ...terrasses, name } });
      return (await run(server.world, sam, { kind: "create_listing", bottleId, price: null, note: null, historyIds: [] })).listingId;
    };
    const first = await list("Les Terrasses"), other = await list("Another");
    function Two() {
      const [shown, setShown] = useState(first);
      return <><button onClick={() => setShown(other)}>The other one</button><OneListing listingId={shown} /></>;
    }
    const page = await mount(<Two />);
    await settle();
    await type(page, "words", "For the first");
    const { answer, come } = later();
    server.nextRead = [answer];
    await press(page, "The other one");
    expect(page.textContent).not.toContain("Les Terrasses");
    await come(null);
    expect(page.querySelector("h2")?.textContent).toBe("Another");
    expect(page.querySelector("textarea")?.value).toBe("");
  });

  it("drops a report that was begun, together with everything else that was typed", async () => {
    const { page } = await openListing({ reader: bea });
    await press(page, "Report");
    const note = () => dialog().querySelector("textarea")!;
    note().name = "report";
    await type(document, "report", "They threatened me");
    await press(dialog(), "Not now");
    await press(page, "Report");
    expect(note().value).toBe("They threatened me");
    await press(dialog(), "Not now");
    const connect = cutOff();
    await back();
    await press(page, "Clear what I typed");
    connect();
    await press(page, "Try again");
    await press(page, "Report");
    expect(note().value).toBe("");
  });

  it("puts an open report away while the sign-in has ended, or it would block the way to sign in, and brings it back", async () => {
    const { page, server } = await openListing({ reader: bea });
    await press(page, "Report");
    dialog().querySelector("textarea")!.name = "report";
    await type(document, "report", "They threatened me");
    server.signedIn = null;
    await back();
    expect(document.querySelector("dialog[open]")).toBeNull();
    expect(ways(page)).toContain("Sign in in another tab");
    server.signedIn = bea;
    await back();
    expect(dialog().querySelector("textarea")!.value).toBe("They threatened me");
    // A browser gives the focus back to what had it as the sheet was shown.
    expect(document.activeElement).toBe(named(page, "Report"));
    // A short check on the way back takes nothing away, not even for a moment.
    const show = holdAccount();
    await back();
    expect(document.querySelector("dialog[open]")).not.toBeNull();
    await show(bea);
    expect(document.querySelector("dialog[open]")).not.toBeNull();
  });

  it("puts an open report away while the listing is gone and words stay, or it would block the way to drop them", async () => {
    const { page, server, listingId } = await openListing({ reader: bea });
    await type(page, "words", "Is it still there?");
    await press(page, "Report");
    dialog().querySelector("textarea")!.name = "report";
    await type(document, "report", "They threatened me");
    await server.world.hide("listing", listingId);
    await back();
    expect(document.querySelector("dialog[open]")).toBeNull();
    expect(focused()).toContain("We can't find that.");
    // The connection goes too, and comes back first. The report waits for the listing.
    const connect = cutOff();
    await back();
    connect();
    await press(page, "Try again");
    expect(document.querySelector("dialog[open]")).toBeNull();
    await server.world.hide("listing", listingId, false);
    await back();
    expect(dialog().querySelector("textarea")!.value).toBe("They threatened me");
  });

  it("lets a report that was put away go with everything that was typed", async () => {
    const { page, server, listingId } = await openListing({ reader: bea });
    await type(page, "words", "Is it still there?");
    await press(page, "Report");
    await server.world.hide("listing", listingId);
    await back();
    await press(page, "Drop what I typed");
    await server.world.hide("listing", listingId, false);
    await back();
    expect(named(page, "Report")).toBeDefined();
    expect(document.querySelector("dialog[open]")).toBeNull();
  });

  it("lets go of a question that is open when the listing goes and words stay", async () => {
    const { page, server, listingId } = await openListing({ prepare: askAndOffer });
    await press(page, "Change it");
    await type(page, "note", "My new words");
    await press(page, "Decline");
    await server.world.hide("listing", listingId);
    await back();
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    expect(ways(page)).toContain("Drop what I typed");
  });

  it("puts a report away while it is being sent and nobody can say who is signed in, and shows its answer after that", async () => {
    const { page, server } = await openListing({ reader: bea });
    await press(page, "Report");
    await click(dialog().querySelector("input")!);
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(dialog(), "Send report");
    server.signedIn = null;
    await back();
    expect(document.querySelector("dialog[open]")).toBeNull();
    await come(refusal("not_ready", 503));
    expect(document.querySelector("dialog[open]")).toBeNull();
    server.signedIn = bea;
    await back();
    expect(alertOf(dialog())).toBe("This part of Terroir is not ready yet.");
    expect(focused()).toBe("This part of Terroir is not ready yet.");
    // It came back once, and takes the focus from nobody after that.
    const field = dialog().querySelector("textarea")!;
    field.focus();
    await back();
    expect(document.activeElement).toBe(field);
    // It closes as ever.
    await press(dialog(), "Not now");
    expect(document.querySelector("dialog")).toBeNull();
  });

  it("leads to the profile when the age answer is missing", async () => {
    const { page } = await openListing({ reader: bea, prepare: ({ server }) => server.world.set(bea, { ageConfirmed: false }) });
    expect(named(page, "Open your profile").getAttribute("href")).toBe("/pilot/people/me");
  });

  it("asks the server nothing about an address that names no listing", async () => {
    const server = await pretendMarket();
    for (const listingId of [null, "listing-1"]) {
      const page = await mount(<OneListing listingId={listingId} />);
      expect(page.textContent).toContain("This address doesn’t name a listing.");
      expect(named(page, "See all listings").getAttribute("href")).toBe("/pilot/market");
    }
    expect(server.reads).toEqual([]);
  });
});

describe("the words for a past", () => {
  it("writes a date as exactly as it is known", () => {
    expect([null, "2019", "2019-05", "2019-05-17"].map((when) => whenWords(when, "en"))).toEqual(["Date not known", "2019", "May 2019", "May 17, 2019"]);
  });

  it("has words for a kind, a source or a certainty that it doesn't know", () => {
    expect(historyWords({ kind: "toString", source: "constructor", when: null, words: " ", confidence: "valueOf" })).toEqual({
      said: true, title: "Something else", date: "Date not known", who: "The seller says so", details: ["How they know: they can’t say."],
    });
    expect(historyWords({ kind: "count", source: "ledger", when: "2026-01-02", words: null, confidence: null })).toMatchObject({ said: false, title: "Something else", details: [] });
    expect(historyWords({ kind: "gift", source: "unknown", when: null, words: null, confidence: "unsure" }).details).toEqual(["How they know: they can’t say. They are not sure."]);
  });
});
