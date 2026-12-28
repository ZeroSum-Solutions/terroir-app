// @vitest-environment happy-dom
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { MARKET_PAGE } from "@/domains/pilot/market/port";

import { Browse } from "./market-lists";
import { back, bea, cutOff, focused, holdAccount, later, named, onScreens, press, pretendMarket, run, sam, show, terrasses, uuid, ways, type Server } from "./market-test-helpers";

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

describe("what everyone lists", () => {
  it("shows the newest first, each with its price, its seller and the way to it", async () => {
    const server = await pretendMarket(bea);
    const first = await list(server);
    await list(server, bea, brut, null);
    const page = await show(<Browse />);
    expect(rows(page).map(({ textContent }) => textContent)).toEqual([
      "BrutMaison Modèle, non-vintage, 750 mlWaits for offersBea Sample, since December 26, 2026", "Les TerrassesClos Exemple, 2019, 750 mlEUR 180.00Sam Sample, since December 26, 2026",
    ]);
    expect(rows(page)[1].querySelector("a")?.getAttribute("href")).toBe(`/pilot/market/listing?id=${first.listingId}`);
  });

  it("narrows it to one wine or one seller", async () => {
    const server = await pretendMarket(bea);
    const { listingId } = await list(server);
    await list(server, sam, brut);
    await list(server, bea, brut);
    expect(names(await show(<Browse wineId={terrasses.wineId} />))).toEqual(["Les Terrasses"]);
    const sams = await show(<Browse sellerId={await memberOf(server, listingId)} />);
    expect(names(sams)).toEqual(["Brut", "Les Terrasses"]);
    expect(sams.textContent).toContain("Only listings of this member.");
    expect(ways(sams)).toHaveLength(2);
    expect((await show(<Browse wineId={uuid(799)} />)).textContent).toContain("There is no listing of this wine to show you now.");
  });

  it("claims nothing about others when there is none to show", async () => {
    const server = await pretendMarket(bea);
    await list(server);
    await server.world.mute(bea, sam);
    const page = await show(<Browse />);
    expect(page.textContent).toContain("There is no listing to show you now. You can list a sealed bottle from your collection.");
  });

  it.each(["wineId", "sellerId"] as const)("shows nothing of one %s under another", async (which) => {
    const server = await pretendMarket(bea);
    const { listingId } = await list(server);
    const other = await list(server, bea, brut);
    const [first, then] = which === "wineId" ? [terrasses.wineId, brut.wineId] : [await memberOf(server, listingId), await memberOf(server, other.listingId)];
    function Two() {
      const [id, setId] = useState(first);
      return <><button onClick={() => setId(then)}>The other one</button><Browse {...{ [which]: id }} /></>;
    }
    const page = await show(<Two />);
    expect(names(page)).toEqual(["Les Terrasses"]);
    const { answer, come } = later();
    server.nextRead = [answer];
    await press(page, "The other one");
    expect(page.textContent).not.toContain("Terrasses");
    await come(null);
    expect(names(page)).toEqual(["Brut"]);
  });

  it("brings the next page at a press, goes on at its first row, and reads as far again on a return to the tab", async () => {
    const server = await pretendMarket(bea);
    for (let count = 0; count < MARKET_PAGE + 2; count += 1) await list(server, sam, count < 2 ? brut : terrasses);
    const page = await show(<Browse />);
    expect(rows(page)).toHaveLength(MARKET_PAGE);
    named(page, "Show earlier listings").focus();
    await press(page, "Show earlier listings");
    expect(names(page).slice(-2)).toEqual(["Brut", "Brut"]);
    expect(document.activeElement).toBe(rows(page)[MARKET_PAGE]);
    expect(named(page, "Show earlier listings")).toBeUndefined();
    await back();
    expect(rows(page)).toHaveLength(MARKET_PAGE + 2);
  });

  it("brings the next page also when the person leaves the tab and comes back before it is there", async () => {
    const server = await pretendMarket(bea);
    for (let count = 0; count < MARKET_PAGE + 2; count += 1) await list(server);
    const page = await show(<Browse />);
    // Nobody pressed it here, so a read on a return leaves the button, and the focus on it.
    named(page, "Show earlier listings").focus();
    await back();
    expect(focused()).toBe("Show earlier listings");
    server.nextRead = [later().answer];
    await press(page, "Show earlier listings");
    const confirm = holdAccount(), rest = later();
    await back();
    server.nextRead = [null, rest.answer];
    await confirm(bea);
    expect(named(page, "Show earlier listings").hasAttribute("disabled")).toBe(true);
    await rest.come(null);
    expect(rows(page)).toHaveLength(MARKET_PAGE + 2);
    expect(document.activeElement).toBe(rows(page)[MARKET_PAGE]);
  });

  it("reads all of it again with the next page when that is asked for during a return to the tab", async () => {
    const server = await pretendMarket(bea);
    for (let count = 0; count < MARKET_PAGE + 1; count += 1) await list(server);
    const { listingId } = await list(server, sam, brut);
    const page = await show(<Browse />);
    server.nextRead = [later().answer];
    await back();
    await run(server.world, sam, { kind: "end_listing", listingId, outcome: "taken_down" });
    await press(page, "Show earlier listings");
    expect(rows(page)).toHaveLength(MARKET_PAGE + 1);
    expect(names(page)).not.toContain("Brut");
  });

  it("goes on at the new rows also when they come while the account is being checked", async () => {
    const server = await pretendMarket(bea);
    for (let count = 0; count < MARKET_PAGE + 1; count += 1) await list(server);
    const page = await show(<Browse />);
    const { answer, come } = later();
    server.nextRead = [answer];
    await press(page, "Show earlier listings");
    const confirm = holdAccount();
    await back();
    await come(null);
    expect(rows(page)).toHaveLength(MARKET_PAGE + 1);
    expect(document.activeElement).toBe(document.body);
    await confirm(bea);
    expect(document.activeElement).toBe(rows(page)[MARKET_PAGE]);
  });

  it("takes the focus from nobody who went on while the next page was on its way", async () => {
    const server = await pretendMarket(bea);
    for (let count = 0; count < MARKET_PAGE + 1; count += 1) await list(server);
    const page = await show(<Browse />);
    const { answer, come } = later();
    server.nextRead = [answer];
    named(page, "Show earlier listings").focus();
    await press(page, "Show earlier listings");
    const link = named(page, "List one of your bottles");
    link.focus();
    await come(null);
    expect(rows(page)).toHaveLength(MARKET_PAGE + 1);
    expect(document.activeElement).toBe(link);
  });

  it("keeps what is there when the next page doesn't come, and tries that page again", async () => {
    const server = await pretendMarket(bea);
    for (let count = 0; count < MARKET_PAGE + 1; count += 1) await list(server);
    const page = await show(<Browse />);
    server.nextRead = ["lost"];
    await press(page, "Show earlier listings");
    expect(rows(page)).toHaveLength(MARKET_PAGE);
    const alert = page.querySelector("[role=alert]")!;
    expect(alert.textContent).toBe("We couldn’t load this. Check the connection, then try again.");
    expect(page.querySelector("ul")!.compareDocumentPosition(alert)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(focused()).toBe("Try again");
    await press(page, "Try again");
    expect(rows(page)).toHaveLength(MARKET_PAGE + 1);
    expect(document.activeElement).toBe(rows(page)[MARKET_PAGE]);
  });

  it("goes to the first row once another try brings the list, and to the way on while none does", async () => {
    const server = await pretendMarket(bea);
    await list(server);
    server.nextRead = ["lost", "lost"];
    const page = await show(<Browse />);
    expect(page.querySelector("[role=alert]")?.textContent).not.toContain("old");
    await press(page, "Try again");
    expect(focused()).toBe("Try again");
    await press(page, "Try again");
    expect(document.activeElement).toBe(rows(page)[0]);
  });

  it("goes to the place of the list when another try brings no rows", async () => {
    const server = await pretendMarket(bea);
    server.nextRead = ["lost"];
    const page = await show(<Browse />);
    await press(page, "Try again");
    expect(page.textContent).toContain("There is no listing to show you now.");
    expect(focused()).toContain("There is no listing to show you now.");
  });

  it("goes to the place of the list also when the next page has no rows and there is more to read", async () => {
    const server = await pretendMarket(bea);
    for (let count = 0; count < MARKET_PAGE + 1; count += 1) await list(server);
    const page = await show(<Browse />);
    server.nextRead = [Response.json({ version: 1, accountId: bea, view: "browse", body: { rows: [], next: "1" } })];
    await press(page, "Show earlier listings");
    expect(named(page, "Show earlier listings")).toBeDefined();
    expect(document.activeElement?.contains(rows(page)[0])).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("says above the rows that they may be old when they can't be read again", async () => {
    const server = await pretendMarket(bea);
    await list(server);
    const page = await show(<Browse />);
    server.nextRead = ["lost", "lost"];
    await back();
    const alert = page.querySelector("[role=alert]")!;
    expect(alert.textContent).toContain("What you see below may be old.");
    expect(page.querySelector("ul")!.compareDocumentPosition(alert)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
    expect(names(page)).toEqual(["Les Terrasses"]);
    await press(page, "Try again");
    expect(focused()).toBe("Try again");
  });

  it("keeps the newest answer when an older one comes late", async () => {
    const server = await pretendMarket(bea);
    const { listingId } = await list(server);
    await list(server, sam, brut);
    const page = await show(<Browse />);
    const before = await (await fetch("/api/pilot/market?view=browse")).text();
    const { answer, come } = later<Response>();
    server.nextRead = [answer];
    await back();
    await run(server.world, sam, { kind: "end_listing", listingId, outcome: "taken_down" });
    await back();
    expect(names(page)).toEqual(["Brut"]);
    await come(new Response(before));
    expect(names(page)).toEqual(["Brut"]);
  });

  it("asks once more who is signed in when a list was made for somebody else, and not for ever", async () => {
    const server = await pretendMarket(bea);
    await list(server);
    const page = await show(<Browse />);
    const others = () => Response.json({ version: 1, accountId: sam, view: "browse", body: { rows: [], next: null } });
    server.nextRead = [others(), others(), others(), others()];
    await back();
    expect(server.nextRead).toHaveLength(2);
    expect(page.textContent).not.toContain("Terrasses");
    expect(page.textContent).toContain("Someone else is signed in on this device now.");
    // Another time it asks once more again.
    server.nextRead = [];
    await back();
    server.nextRead = [others()];
    await back();
    expect(names(page)).toEqual(["Les Terrasses"]);
  });

  it("shows nothing of it to somebody who may not see it any more", async () => {
    const server = await pretendMarket(bea);
    await list(server);
    const page = await show(<Browse />);
    page.querySelector<HTMLElement>("li a")!.focus();
    await server.world.set(bea, { ageConfirmed: false });
    await back();
    expect(page.textContent).not.toContain("Terrasses");
    expect(named(page, "Open your profile")).toBeDefined();
    expect(focused()).toContain("to see this.");
  });

  it("holds nothing back, because nothing can be typed in it", async () => {
    const server = await pretendMarket(bea);
    await list(server);
    const page = await show(<Browse />);
    const connect = cutOff();
    await back();
    expect(page.textContent).not.toContain("Anything you typed");
    expect(ways(page)).toEqual(["Try again"]);
    connect();
    server.signedIn = null;
    await back();
    expect(rows(page)).toEqual([]);
    expect(ways(page)).toEqual(["Sign in"]);
  });

  it("asks a visitor to sign in, and reads nothing for them", async () => {
    const server = await pretendMarket(null);
    const page = await show(<Browse />);
    expect(page.textContent).toContain("Listings are for members.");
    expect(server.reads).toEqual([]);
  });
});
