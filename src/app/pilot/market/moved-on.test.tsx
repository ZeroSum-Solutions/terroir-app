// @vitest-environment happy-dom
import { act } from "react";
import { describe, expect, it } from "vitest";

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";

import { ListBottle } from "./list-bottle";
import { eur, latestOffer, openAsked, openListing, terms } from "./listing-test-helpers";
import { agree, alertOf, back, bea, dialog, holdAccount, later, named, onScreens, press, pretendMarket, run, sam, section, show, terrasses, type, uuid, ways, type Server } from "./market-test-helpers";
import { PanelListings } from "./panel-listings";

const holds = () => act(async () => { expect(requestWorkspaceNavigation("/pilot/market")).toBe(false); });

onScreens();

describe("listings on the page of a wine", () => {
  async function open() {
    const server = await pretendMarket(bea);
    const { bottleId } = await server.world.addBottle(sam, { wine: terrasses });
    await run(server.world, sam, { kind: "create_listing", bottleId, price: eur("18000"), note: null, historyIds: [] });
    const page = await show(<PanelListings of={{ wineId: terrasses.wineId }} title="Offered by members" accountId={bea} />);
    expect(page.textContent).toContain("EUR 180.00");
    return { server, page };
  }

  it("shows none of a seller who blocked the reader, once the reader comes back", async () => {
    const { server, page } = await open();
    await server.world.block(sam, bea);
    await back();
    expect(page.textContent).toBe("");
  });

  it("shows no row on a return until it was read again, also when that fails", async () => {
    const { server, page } = await open();
    const { answer, come } = later<"lost">();
    server.nextRead = [answer];
    await back();
    expect(page.textContent).toBe("");
    await come("lost");
    expect(page.textContent).toBe("");
    await back();
    expect(page.textContent).toContain("EUR 180.00");
  });

  it("shows nothing while it is asked who is signed in, and nothing to somebody else", async () => {
    const { server, page } = await open();
    const name = holdAccount();
    await back();
    expect(page.textContent).toBe("");
    server.signedIn = sam;
    await name(sam);
    expect(page.textContent).toBe("");
  });
});

describe("what was typed for a listing that moved on", () => {
  it("keeps a question when the wine's page is hidden, and lets nobody send it", async () => {
    const { server, page } = await openListing({ reader: bea });
    await type(page, "words", "Where was it kept?");
    await server.world.hide("wine_page", terrasses.wineId);
    await back();
    expect(page.textContent).toContain("Where was it kept?");
    expect(named(page, "Send")).toBeUndefined();
    await holds();
    await press(page, "Drop what I typed");
    expect(page.textContent).not.toContain("Where was it kept?");
    expect(requestWorkspaceNavigation("/pilot/market")).toBe(true);
    expect(server.sent).toEqual([]);
  });

  it("keeps a question when the listing closes and can't be read any more", async () => {
    const { server, bottleId, page } = await openListing({ reader: bea });
    await type(page, "words", "Where was it kept?");
    await server.world.useBottle(bottleId);
    await back();
    expect(ways(page)).not.toContain("Send");
    const shown = [...page.querySelectorAll("p")].filter((one) => !one.closest("[hidden]")).map(({ textContent }) => textContent);
    expect(shown).toContain("Where was it kept?");
    await holds();
    await press(page, "Drop what I typed");
    expect(requestWorkspaceNavigation("/pilot/market")).toBe(true);
  });

  it("keeps an offer when the wine's page is hidden, and takes no new one", async () => {
    const { server, page } = await openAsked();
    await press(page, "Make an offer");
    await type(page, "amount", "150");
    await server.world.hide("wine_page", terrasses.wineId);
    await back();
    expect(named(page, "Send offer")).toBeUndefined();
    expect(named(page, "Make an offer")).toBeUndefined();
    expect(section(page, "Your offer").textContent).toContain("Your offer of 150 EUR");
    await holds();
  });

  it("offers the seller no yes while the wine's page is hidden, and says why", async () => {
    const { server, page } = await openAsked({ reader: sam, offer: eur("15000") });
    expect(named(page, "Accept")).toBeDefined();
    await server.world.hide("wine_page", terrasses.wineId);
    await back();
    expect(named(page, "Accept")).toBeUndefined();
    expect(page.textContent).toContain("You can’t accept this while the wine’s page can’t be shown.");
    expect(named(page, "Decline")).toBeDefined();
  });
});

describe("an agreement that changed after the seller's page was opened", () => {
  it.each(["The sale is done", "Take it down", "Show it again"])("isn't ended from the old page (%s)", async (step) => {
    const { server, listingId, page, saved } = await openListing({ prepare: agree });
    // On another device the sale falls through, and Bea's next offer gets a yes.
    await run(server.world, sam, { kind: "reopen_listing", listingId });
    const asked = await server.world.reader(bea).read({ view: "enquiries", side: "buying" });
    const enquiryId = asked.ok ? asked.value.rows[0].enquiryId : "";
    await run(server.world, bea, { kind: "make_offer", enquiryId, seenVersion: 1, price: eur("14000"), terms });
    const offerId = await latestOffer(server);
    await run(server.world, sam, { kind: "accept_offer", offerId, terms });
    // The page is read again when the question comes up. This is for when that fails.
    server.nextRead = ["lost", "lost"];
    await press(page, step);
    await press(dialog(), step);
    expect(server.sent).toHaveLength(1);
    expect(await saved()).toMatchObject({ state: "agreed", own: { acceptedOfferId: offerId } });
    expect(alertOf(page)).toContain("Nothing was saved.");
    expect(page.textContent).toContain("EUR 140.00");
  });
});

describe("a bottle whose wine was linked anew while its form was open", () => {
  const bottleId = uuid(30);
  const other = { ...terrasses, wineId: uuid(710), editionId: uuid(711), name: "Les Hauts" };
  const wines = ({ sent }: Server) => sent.map(({ command }) => "wine" in command && command.wine.wineId);
  async function open() {
    const server = await pretendMarket();
    await server.world.addBottle(sam, { bottleId, wine: terrasses });
    return { server, page: await show(<ListBottle bottleId={bottleId} />) };
  }
  const mine = async ({ world }: Server) => {
    const answer = await world.reader(sam).read({ view: "mine" });
    return answer.ok ? answer.value.rows.map(({ wine }) => wine?.name) : null;
  };

  it("lists the other wine only after another look", async () => {
    const { server, page } = await open();
    await type(page, "note", "Kept cool");
    await server.world.linkWine(bottleId, other);
    await press(page, "List this bottle");
    expect(await mine(server)).toEqual([]);
    expect(page.textContent).toContain("This bottle is linked to another wine or vintage than when you started.");
    expect(page.querySelector("h2")?.textContent).toBe("Les Hauts");
    await press(page, "I’ve looked at it again");
    expect(server.sent).toHaveLength(1);
    await press(page, "List this bottle");
    expect(wines(server)).toEqual([terrasses.wineId, other.wineId]);
    expect(await mine(server)).toEqual(["Les Hauts"]);
  });

  it("sends a try whose answer got lost again as it was, never with the other wine", async () => {
    const { server, page } = await open();
    server.next = ["lost"];
    await server.world.linkWine(bottleId, other);
    await press(page, "List this bottle");
    await press(page, "Send again");
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(await mine(server)).toEqual([]);
    expect(named(page, "I’ve looked at it again")).toBeDefined();
  });

  it("sends it as it was also when the bottle had no wine page in between, and the form went", async () => {
    const { server, page } = await open();
    await type(page, "note", "Kept cool");
    server.next = ["saved but lost"];
    server.nextRead = ["lost"];
    await press(page, "List this bottle");
    const { rows: [{ listingId }] } = await server.world.reader(sam).read({ view: "mine" }).then((answer) => (answer.ok ? answer.value : { rows: [] }) as { rows: { listingId: string }[] });
    await run(server.world, sam, { kind: "end_listing", listingId, outcome: "taken_down" });
    await server.world.linkWine(bottleId, null);
    await back();
    expect(page.querySelector("form")).toBeNull();
    await server.world.linkWine(bottleId, other);
    await back();
    await press(page, "Send again");
    // The first try was saved, so this lists nothing anew.
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(await mine(server)).toEqual(["Les Terrasses"]);
  });
});
