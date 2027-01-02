// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { MyListings } from "./market-lists";
import { agree, back, bea, dialog, elsewhere, named, onScreens, press, pretendMarket, run, sam, show, terrasses, uuid, type Server } from "./market-test-helpers";
import { PersonPanel } from "./person-panel";
import { WinePanel } from "./wine-panel";

const brut = { ...terrasses, wineId: uuid(710), editionId: uuid(711), producer: "Maison Modèle", name: "Brut", vintage: "non_vintage" as const };

/** One of this person's bottles, listed four minutes after the one before: only so many may be listed in an hour. */
async function list(server: Server, owner = sam, wine: typeof terrasses | typeof brut = terrasses, price: { amountMinor: string; currency: "EUR" } | null = { amountMinor: "18000", currency: "EUR" }) {
  server.time.now += 4 * 60_000;
  const { bottleId } = await server.world.addBottle(owner, { wine });
  const { listingId } = await run(server.world, owner, { kind: "create_listing", bottleId, price, note: null, historyIds: [] });
  return { listingId, bottleId };
}
const rows = (page: Element) => [...page.querySelectorAll("li")];
const names = (page: Element) => rows(page).map((row) => row.querySelector("h2, h3")?.textContent);
const memberOf = async (server: Server, listingId: string) => {
  const answer = await server.world.reader(bea).read({ view: "listing", id: listingId });
  return answer.ok && answer.value.seller.state === "member" ? answer.value.seller.memberId : "";
};

onScreens();

describe("one's own listings", () => {
  it("shows every state, with what waits for an answer", async () => {
    const server = await pretendMarket(sam);
    const ended = await list(server);
    await run(server.world, sam, { kind: "end_listing", listingId: ended.listingId, outcome: "taken_down" });
    const expired = await list(server);
    await server.world.expire(expired.listingId);
    const { listingId } = await list(server, sam, brut);
    const { enquiryId } = await run(server.world, bea, { kind: "enquire", listingId, words: "Is it still there?" });
    await run(server.world, bea, { kind: "make_offer", enquiryId, seenVersion: 1, price: { amountMinor: "15000", currency: "EUR" }, terms: "market-terms-test-1" });
    const page = await show(<MyListings />);
    const [open, over, down] = rows(page).map(({ textContent }) => textContent);
    expect(open).toContain("On show until January 25, 2027.1 question, 1 offer waits");
    expect(over).toContain("Its days are over, so it’s off show until you save it again.");
    expect(down).toContain("You took this down.");
    expect(over).not.toMatch(/question|offer waits/);
    await server.world.addMember("Carl Sample", uuid(3));
    const other = await run(server.world, uuid(3), { kind: "enquire", listingId, words: "Hello" });
    await run(server.world, uuid(3), { kind: "make_offer", enquiryId: other.enquiryId, seenVersion: 1, price: { amountMinor: "14000", currency: "EUR" }, terms: "market-terms-test-1" });
    await back();
    expect(rows(page)[0].textContent).toContain("2 questions, 2 offers wait");
    expect(rows(page).map((row) => row.querySelector("a")?.getAttribute("href"))).toEqual([listingId, expired.listingId, ended.listingId].map((id) => `/pilot/market/listing?id=${id}`));
  });

  it("lets one that a moderator hid be taken down from here, because it opens for nobody", async () => {
    const server = await pretendMarket(sam);
    const { listingId } = await list(server);
    await server.world.hide("listing", listingId);
    const page = await show(<MyListings />);
    expect(rows(page)[0].textContent).toContain("A moderator hid this listing, so nobody can open it.");
    expect([...page.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual(["/pilot/safety"]);
    expect(named(page, "Take it down").getAttribute("aria-label")).toBe("Take it down, Les Terrasses");
    await press(page, "Take it down");
    await press(dialog(), "Take it down");
    expect(server.sent[0].command).toEqual({ kind: "end_listing", listingId, outcome: "taken_down", acceptedOfferId: null });
    expect(rows(page)[0].textContent).toContain("You took this down.");
    expect(page.querySelector("button")).toBeNull();
    expect(document.activeElement).toBe(rows(page)[0]);
  });

  it("lets a hidden one with a yes on it be ended as done, and promises no page to read", async () => {
    const server = await pretendMarket(sam);
    const ids = [(await list(server)).listingId, (await list(server, sam, brut)).listingId];
    for (const id of ids) {
      await agree({ server, listingId: id });
      await server.world.hide("listing", id);
    }
    const page = await show(<MyListings />);
    expect(rows(page)[1].textContent).toContain("so nobody can open it. You accepted an offer, so nobody else can make one now.");
    // Several rows, and no main button on any of them.
    expect([...page.querySelectorAll("button")].map((button) => [button.textContent, button.dataset.tone])).toEqual(
      ["The sale is done", "Take it down", "The sale is done", "Take it down"].map((words) => [words, "secondary"]),
    );
    await press(rows(page)[1], "The sale is done");
    expect(dialog().textContent).toContain("The listing ends for good. The bottle stays in your collection until you take it out.");
    await press(dialog(), "The sale is done");
    expect(server.sent[0].command).toEqual({ kind: "end_listing", listingId: ids[0], outcome: "finished", acceptedOfferId: expect.any(String) });
    expect(rows(page)[1].textContent).toContain("You said that the sale is done.");
    // The listing doesn't open, so the way to the bottle is here. The other one isn't sold yet.
    expect(rows(page).map((row) => named(row, "See the bottle’s page")?.getAttribute("href"))).toEqual([undefined, expect.stringMatching(/^\/pilot\/bottles\?id=[0-9a-f-]{36}$/)]);
    expect(named(page, "See the bottle’s page").getAttribute("aria-label")).toBe("See the bottle’s page, Les Terrasses");
  });

  it("never says that one waits for offers when it takes none", async () => {
    const server = await pretendMarket(sam);
    const agreed = await list(server, sam, terrasses, null), down = await list(server, sam, terrasses, null);
    await list(server, sam, brut, null);
    await agree({ server, listingId: agreed.listingId });
    await run(server.world, sam, { kind: "end_listing", listingId: down.listingId, outcome: "taken_down" });
    const page = await show(<MyListings />);
    expect(rows(page).map(({ textContent }) => /Waits for offers|No price given/.exec(textContent!)?.[0])).toEqual(["Waits for offers", "No price given", "No price given"]);
  });

  it("says why nothing is counted while the age answer is missing", async () => {
    const server = await pretendMarket(sam);
    const { listingId } = await list(server);
    await run(server.world, bea, { kind: "enquire", listingId, words: "Is it still there?" });
    expect((await show(<MyListings />)).textContent).not.toContain("confirm your age");
    await elsewhere();
    // One that got no answer says nothing about an age.
    server.nextRead = [null, "lost"];
    expect((await show(<MyListings />)).textContent).not.toContain("confirm your age");
    await elsewhere();
    await server.world.set(sam, { ageConfirmed: false });
    const page = await show(<MyListings />);
    expect(page.textContent).toContain("Questions and offers aren’t counted here until you confirm your age.");
    expect(named(page, "Open your profile").getAttribute("href")).toBe("/pilot/people/me");
    expect(names(page)).toEqual(["Les Terrasses"]);
    await server.world.set(sam, { ageConfirmed: true });
    await back();
    expect(page.textContent).not.toContain("confirm your age");
    expect(page.textContent).toContain("1 question");
  });

  it("tells the buttons of a hidden one without a wine page from those of other rows", async () => {
    const server = await pretendMarket(sam);
    const { listingId } = await list(server);
    await server.world.hide("listing", listingId);
    await server.world.hide("wine_page", terrasses.wineId);
    expect(named(await show(<MyListings />), "Take it down").getAttribute("aria-label")).toBe("Take it down, a bottle without a wine page");
  });

  it("leads to the choice of a bottle when there is none", async () => {
    await pretendMarket(sam);
    const page = await show(<MyListings />);
    expect(named(page, "Choose a bottle").getAttribute("href")).toBe("/pilot/market?show=choose");
  });
});

describe("the panels on a wine's and a person's page", () => {
  it("shows three listings at most, and the way to the rest", async () => {
    const server = await pretendMarket(bea);
    const { listingId } = await list(server);
    for (let count = 0; count < 2; count += 1) await list(server);
    // Three are all of them.
    expect(named(await show(<WinePanel wineId={terrasses.wineId} editionId={null} accountId={bea} />), "See all of them")).toBeUndefined();
    await list(server);
    await list(server, sam, brut);
    const wine = await show(<WinePanel wineId={terrasses.wineId} editionId={null} accountId={bea} />);
    expect(names(wine)).toEqual(["Les Terrasses", "Les Terrasses", "Les Terrasses"]);
    const section = wine.querySelector("section")!;
    const titleOf = (panel: Element) => [document.getElementById(panel.querySelector("section")!.getAttribute("aria-labelledby")!)!].map(({ tagName, textContent }) => `${tagName} ${textContent}`)[0];
    expect(titleOf(wine)).toBe("H2 Offered by members");
    expect([...section.querySelectorAll("li h2")]).toEqual([]);
    expect(named(wine, "See all of them").getAttribute("href")).toBe(`/pilot/market?wine=${terrasses.wineId}`);
    const memberId = await memberOf(server, listingId);
    const person = await show(<PersonPanel memberId={memberId} isMe={false} accountId={bea} />);
    expect(names(person)[0]).toBe("Brut");
    expect(titleOf(person)).toBe("H2 What they offer");
    expect(titleOf(await show(<PersonPanel memberId={memberId} isMe accountId={bea} />))).toBe("H2 What you offer");
    expect(named(person, "See all of them").getAttribute("href")).toBe(`/pilot/market?seller=${memberId}`);
  });

  it("takes no place for a visitor, without a listing, or before Market is ready", async () => {
    const server = await pretendMarket(bea);
    expect((await show(<WinePanel wineId={terrasses.wineId} editionId={null} accountId={null} />)).innerHTML).toBe("");
    expect(server.reads).toEqual([]);
    expect((await show(<WinePanel wineId={terrasses.wineId} editionId={null} accountId={bea} />)).innerHTML).toBe("");
    server.nextRead = [Response.json({ code: "not_ready" }, { status: 503 })];
    expect((await show(<PersonPanel memberId={uuid(9)} isMe accountId={bea} />)).innerHTML).toBe("");
  });
});
