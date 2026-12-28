// @vitest-environment happy-dom
import { act, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { mount } from "@/test/render";

import { ListBottle } from "./list-bottle";
import { alertOf, back, bea, cutOff, named, onScreens, press, pretendMarket, refusal, run, sam, settle, show, terrasses, type, uuid, type Server } from "./market-test-helpers";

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

onScreens();

describe("listing a bottle", () => {
  it("lists it with a price and a note, and says until when", async () => {
    const { server, page } = await open();
    expect(page.querySelector("h2")?.textContent).toBe("Les Terrasses");
    expect(page.textContent).toContain("Clos Exemple, 2019, 750 ml");
    expect(page.textContent).not.toContain("doesn’t have the vintage");
    expect(page.querySelector("fieldset [role=status]")?.textContent).toBe("");
    // The note first: nothing that is typed after it takes it away.
    await type(page, "note", " Kept lying down. ");
    await type(page, "amount", "180,5");
    await type(page, "currency", "EUR");
    expect(page.querySelector("fieldset [role=status]")?.textContent).toBe("You ask EUR 180.50.");
    await send(page);
    expect(server.sent.map(({ command }) => command)).toEqual([
      { kind: "create_listing", bottleId, wine: { wineId: terrasses.wineId, editionId: terrasses.editionId }, price: { amountMinor: "18050", currency: "EUR" }, note: "Kept lying down.", historyIds: [] },
    ]);
    expect(document.activeElement?.textContent).toBe("Your bottle is listed");
    expect(page.textContent).toContain("Members can see it until January 25, 2027.");
    expect(page.textContent).not.toContain("first try");
    const mine = await server.world.reader(sam).read({ view: "mine" });
    expect(links(page)[0]).toEqual(["See the listing", `/pilot/market/listing?id=${mine.ok && mine.value.rows[0].listingId}`]);
  });

  it("lists it without either, for whoever wants to wait for offers", async () => {
    const { server, page } = await open();
    await send(page);
    expect(server.sent[0].command).toMatchObject({ price: null, note: null });
    expect(page.textContent).toContain("Your bottle is listed");
  });

  it("says that it isn't open yet while listing is switched off, without a form and not as an error", async () => {
    const { server, page } = await open(({ world }) => world.switchKind("listing", false));
    expect(page.querySelector("[role=status]")?.textContent).toBe("Listing a bottle isn’t open yet.");
    expect([alertOf(page), page.querySelector("form"), page.querySelector("button")]).toEqual([undefined, null, null]);
    expect(links(page)).toEqual([["Go to your collection", "/pilot/collection"]]);
    expect(server.sent).toEqual([]);
  });

  it("says before the button what listing means", async () => {
    const { page } = await open();
    for (const words of ["Every member can see the listing for 30 days, with your name on it.", "It shows no history of the bottle and says so.", "Terroir takes no money, holds no bottle and sends nothing."]) {
      expect(page.textContent).toContain(words);
    }
    expect(page.querySelectorAll("[data-tone=primary]")).toHaveLength(1);
  });

  it("sends nothing while a field is wrong, and goes to the first", async () => {
    const { server, page } = await open();
    await type(page, "amount", "1,800");
    await type(page, "currency", "EUR");
    await send(page);
    expect(server.sent).toEqual([]);
    const field = page.querySelector<HTMLInputElement>("[name=amount]")!;
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)?.textContent)).toEqual([
      "Leave it empty to wait for offers.", "EUR has 2 decimals. Leave out marks between thousands.",
    ]);
    await type(page, "amount", "1800");
    await send(page);
    expect(server.sent).toHaveLength(1);
  });

  it("keeps the words after a lost answer and lists it once", async () => {
    const { server, page } = await open((pretend) => { pretend.next = ["lost"]; });
    await type(page, "note", "Kept cool");
    await send(page);
    expect(alertOf(page)).toContain("we don’t know if this was saved");
    expect(document.activeElement?.getAttribute("role")).toBe("alert");
    await send(page, "Send again");
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(page.textContent).toContain("Your bottle is listed");
  });

  it("keeps the words and shows the way out when the person may not list now", async () => {
    const { server, page } = await open();
    await type(page, "note", "Kept cool");
    for (const [code, words, href] of [["PEOPLE_AGE_NEEDED", "Open your profile", "/pilot/people/me"], ["PEOPLE_CONSENT_NEEDED", "Open your profile", "/pilot/people/me"], ["SAFETY_SUSPENDED", "See the decision", "/pilot/safety"]]) {
      server.next = [refusal(code, 403)];
      await send(page);
      expect(note(page)?.value).toBe("Kept cool");
      const out = named(page, `${words} in another tab`);
      expect([out.getAttribute("href"), out.getAttribute("target")]).toEqual([href, "_blank"]);
    }
  });

  it("clears what is wrong with a field together with the field, or as soon as it is typed in", async () => {
    const { page } = await open();
    await type(page, "amount", "1,800");
    await type(page, "currency", "EUR");
    await send(page);
    expect(page.querySelector("[aria-invalid]")).not.toBeNull();
    await type(page, "note", "Kept cool");
    expect(page.querySelector("[aria-invalid]")).not.toBeNull();
    // An amount can be wrong for one currency and right for the next.
    await type(page, "currency", "KWD");
    expect(page.querySelector("[aria-invalid]")).toBeNull();
    await send(page);
    expect(page.querySelector("[aria-invalid]")).not.toBeNull();
    const connect = cutOff();
    await back();
    await send(page, "Clear what I typed");
    connect();
    await send(page, "Try again");
    expect(page.querySelector<HTMLInputElement>("[name=amount]")?.value).toBe("");
    expect(page.querySelector("[aria-invalid]")).toBeNull();
  });

  it("starts anew for another bottle", async () => {
    const server = await pretendMarket();
    await server.world.addBottle(sam, { bottleId, wine: terrasses });
    await server.world.addBottle(sam, { bottleId: uuid(31), wine: { ...terrasses, name: "Another" } });
    function Two() {
      const [shown, setShown] = useState(bottleId);
      return <><button onClick={() => setShown(uuid(31))}>The other one</button><ListBottle bottleId={shown} /></>;
    }
    const page = await mount(<Two />);
    await settle();
    await type(page, "note", "Kept cool");
    await send(page, "The other one");
    expect(page.querySelector("h2")?.textContent).toBe("Another");
    expect(note(page)?.value).toBe("");
  });

  it("sees on a return that the bottle was opened meanwhile", async () => {
    const { server, page } = await open();
    await server.world.useBottle(bottleId);
    await back();
    expect(page.textContent).toContain("This bottle was opened or taken out of your collection");
    expect(document.activeElement).toBe(document.body);
  });

  it("ties each field to its label and to what is wrong with it", async () => {
    const { page } = await open();
    const fields = () => Object.fromEntries([...page.querySelectorAll<HTMLInputElement>("form [name]")].map((field) => [field.name, field]));
    expect(Object.values(fields()).map((field) => field.labels?.[0]?.textContent)).toEqual(["Amount", "Currency", "Your note"]);
    expect(fields().amount.inputMode).toBe("decimal");
    expect(document.getElementById(fields().note.getAttribute("aria-describedby")!)?.textContent).toContain("Every member can read this.");
    // A pasted note that is too long isn't cut without a word.
    expect(fields().note.hasAttribute("maxlength")).toBe(false);
    await type(page, "amount", "180");
    await send(page);
    expect(document.activeElement).toBe(fields().currency);
    expect(document.getElementById(fields().currency.getAttribute("aria-describedby")!)?.textContent).toBe("Choose the currency of your price.");
  });

  it("holds the page while something is typed, and says why", async () => {
    const { page } = await open();
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
    await type(page, "note", "Kept cool");
    // The link itself asks first.
    const press = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => { named(page, "Go to your collection").dispatchEvent(press); });
    expect(press.defaultPrevented).toBe(true);
    expect(alertOf(page)).toBe("List the bottle or empty the fields before you leave this page.");
    await type(page, "note", "");
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
    for (const [name, value] of [["amount", "180"], ["currency", "EUR"]]) {
      await type(page, name, value);
      await act(async () => { expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false); });
      await type(page, name, "");
      expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
    }
  });
});

describe("a bottle that can't be listed", () => {
  const listed = { kind: "create_listing" as const, bottleId, price: null, note: null, historyIds: [] as string[] };

  it.each([
    ["is open", ({ world }: Server) => world.useBottle(bottleId), {}, "This bottle was opened or taken out of your collection", [["Open the bottle", `/pilot/bottles?id=${bottleId}`]]],
    ["has no wine page", () => null, { wine: null }, "Link it to one first", [["Open the bottle", `/pilot/bottles?id=${bottleId}`]]],
    ["is listed", ({ world }: Server) => run(world, sam, listed), {}, "You already have a listing for this bottle.", [["See the listing", expect.stringMatching(/^\/pilot\/market\/listing\?id=/)], ["See all your listings", "/pilot/market?show=mine"]]],
  ])("says so when it %s, with the way on", async (_, prepare, bottle, words, on) => {
    const { page } = await open(prepare, bottle);
    expect(page.textContent).toContain(words);
    expect(page.textContent!.includes("Les Terrasses")).toBe(!("wine" in bottle));
    expect(links(page)).toEqual([...on, ["Go to your collection", "/pilot/collection"]]);
    expect(page.querySelector("form")).toBeNull();
    // Only an answer to a press moves the focus.
    expect(document.activeElement).toBe(document.body);
  });

  it("says when the listing would show no vintage, and leads to the wine", async () => {
    const { page } = await open(() => null, { wine: { ...terrasses, vintage: null, editionId: null }, vintageMissing: true });
    expect(page.textContent).toContain("doesn’t have the vintage of your bottle yet");
    // Beside this tab, which may hold words already.
    expect(links(page)[0]).toEqual(["Open the wine’s page in another tab", `/pilot/wines?id=${terrasses.wineId}`]);
    expect(page.querySelector("a")?.target).toBe("_blank");
    expect(page.querySelector("form")).not.toBeNull();
  });

  it("says nothing of whose it is when it isn't theirs", async () => {
    const { page } = await open((server) => { server.signedIn = bea; });
    expect(alertOf(page)).toBe("We can't find that. It may have been removed.");
    expect(page.textContent).not.toContain("Terrasses");
    expect(links(page)).toEqual([["Go to your collection", "/pilot/collection"]]);
  });

  it("asks the server nothing about an address that names no bottle", async () => {
    const server = await pretendMarket();
    const page = await mount(<ListBottle bottleId="cellar" />);
    await settle();
    expect(page.textContent).toContain("Choose a sealed bottle from your collection");
    expect(server.reads).toEqual([]);
  });
});

describe("whose page it is", () => {
  it("asks a visitor to sign in, and comes back here", async () => {
    window.history.replaceState(null, "", `/pilot/market?bottle=${bottleId}`);
    const { page } = await open((server) => { server.signedIn = null; });
    expect(named(page, "Sign in").getAttribute("href")).toBe(`/login?next=${encodeURIComponent(`/pilot/market?bottle=${bottleId}`)}`);
  });

  it("leads somebody who hasn't joined to joining", async () => {
    const { page } = await open((server) => { server.nextRead = [Response.json({ code: "PEOPLE_NOT_JOINED" }, { status: 403 })]; });
    expect(links(page)).toEqual([["Join", "/pilot/people/join"]]);
  });

  it("offers another try when no answer came, and goes on from there", async () => {
    const { page } = await open((server) => { server.nextRead = ["lost"]; });
    expect(alertOf(page)).toBe("We couldn’t load this. Check the connection, then try again.");
    named(page, "Try again").focus();
    await send(page, "Try again");
    expect(named(page, "List this bottle")).toBeDefined();
    expect(document.activeElement?.contains(page.querySelector("form"))).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("offers another try when nobody can say who is signed in", async () => {
    const server = await pretendMarket();
    const answers = globalThis.fetch;
    await server.world.addBottle(sam, { bottleId, wine: terrasses });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const page = await mount(<ListBottle bottleId={bottleId} />);
    await settle();
    expect(alertOf(page)).toBe("We can’t show which account is signed in right now.");
    vi.stubGlobal("fetch", answers);
    await send(page, "Try again");
    expect(named(page, "List this bottle")).toBeDefined();
  });

  it("asks once more who is signed in when a read says that nobody is, and not for ever", async () => {
    const { server, page } = await open();
    const ended = () => Response.json({}, { status: 401 });
    server.nextRead = [ended(), ended(), ended(), ended()];
    await back();
    expect(server.nextRead).toHaveLength(2);
    server.nextRead = [];
    server.signedIn = null;
    await back();
    expect(page.textContent).toContain("You’re signed out");
  });

  it("says that Market is not ready where it isn't", async () => {
    const { page } = await open((server) => { server.nextRead = [Response.json({ code: "not_ready" }, { status: 503 })]; });
    expect(page.textContent).toBe("This part of Terroir is not ready yet.");
  });
});
