import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { MEMBER_ORIGIN } from "@/domains/pilot/wines/port";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup, mount } from "@/test/render";

import { alertText, ana, bo, button, comeBack, focused, goTo, holdBack, isCommand, isRead, link, press, pressOn, router, section, settle, signIn, uuid } from "../clubs-test-helpers";
import { EventScreen } from "./event-screen";
import { eachTastingTest, HOUR, red, white } from "./event-test-helpers";

vi.mock("next/navigation", async () => (await import("../clubs-test-helpers")).navigation);
const here = eachTastingTest();

async function open(eventId: string, show = "") {
  here.server.signedIn = ana;
  // The real router changes the address, and the page hears of it.
  router.replace.mockImplementation((href: string) => goTo(href));
  goTo(`/pilot/clubs/event?id=${eventId}${show}`);
  await mount(<main><EventScreen /></main>);
  await settle();
}
const names = () => [...document.querySelectorAll("ol > li p")].map((one) => one.textContent);
const places = () => [...document.querySelectorAll<HTMLSelectElement>("ol select")];
const choose = (select: HTMLSelectElement, value: string) => act(async () => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
const wines = () => section("The wines")?.textContent ?? "";
/** The search for wines, which has both with a page, and one vintage of each. */
function findWines() {
  // A browser gives the focus back to what had it when the sheet opened. The pretend one of the tests doesn't.
  const { showModal, close } = HTMLDialogElement.prototype, had = new WeakMap<HTMLDialogElement, HTMLElement>();
  vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) { had.set(this, document.activeElement as HTMLElement); showModal.call(this); });
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) { close.call(this); had.get(this)?.focus(); });
  const real = fetch, origin = { ...MEMBER_ORIGIN, confidence: "low" as const };
  const all = [red, white].map(({ wineId }, n) => ({ wineId, editionId: uuid(61 + n), producer: "Quinta de Exemplo", name: `Wine ${n + 1}` }));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (!url.startsWith("/api/pilot/wines")) return real(url, init);
    const query = new URL(url, "http://test").searchParams, view = query.get("view");
    const page = (wine: (typeof all)[number]) => ({ wineId: wine.wineId, editionId: null, producer: wine.producer, name: wine.name, origin, checked: false, factsVersion: "a".repeat(64), facts: [], vintages: [{ editionId: wine.editionId, vintage: 2019, origin }] });
    const body = view === "find" ? { wines: all.filter(({ name }) => name === query.get("text")).map(({ wineId, producer, name }) => ({ from: "page", wineId, checked: false, origin, producer, name, style: null, country: null, region: null, years: null, fit: null })), next: null, catalogs: [] }
      : page(all.find(({ wineId }) => wineId === query.get("id") || wineId === query.get("wine") || url.includes(wineId))!);
    return Response.json({ version: 1, accountId: ana, view, body });
  });
}
async function find(text: string) {
  await press("Add a wine");
  const field = document.querySelector<HTMLInputElement>("dialog input")!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text); field.dispatchEvent(new Event("input", { bubbles: true })); });
  await press("Find wines");
  const found = document.querySelector<HTMLElement>("dialog [data-wine]");
  if (found) await pressOn(found);
}
const [one, two] = ["Quinta de Exemplo, Wine 1", "Quinta de Exemplo, Wine 2"];
async function stored(eventId: string) {
  const answer = await here.server.clubs.tastingsAs(ana).read({ view: "event", eventId });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value.wines.map(({ wine }) => wine?.name);
}

describe("showing a covered wine", () => {
  it("asks first, shows that one to everybody, and says so there", async () => {
    const { eventId } = await here.tasting({ blind: true });
    await here.pour(eventId);
    await open(eventId);
    await press("Show this wine");
    expect(focused()).toBe("Show wine 1 now? Everyone who can see this tasting sees it then, and you can’t cover it again.");
    const answer = holdBack(isRead("event"));
    await press("Show it");
    // Until it is read again nothing more is offered about the list.
    expect([focused(), button("Show this wine"), button("Show every wine")]).toEqual([`\u2068${one}\u2069 is shown now.`, undefined, undefined]);
    await answer();
    expect(wines().match(/Covered for everyone/g)).toHaveLength(1);
    await signIn(here.server, bo);
    expect([wines().includes("Wine 1"), wines().includes("Wine 2"), button("Show this wine")]).toEqual([true, false, undefined]);
  });

  it("shows all that are left at once", async () => {
    const { eventId } = await here.tasting({ blind: true });
    await here.pour(eventId);
    await open(eventId);
    await press("Show every wine");
    await press("Show them all");
    expect([focused(), wines().includes("Covered"), button("Show every wine")]).toEqual(["2 wines are shown now.", false, undefined]);
  });

  it("says beside the list why it didn't", async () => {
    const { eventId } = await here.tasting({ blind: true }), [first] = await here.pour(eventId);
    await open(eventId);
    await press("Show this wine");
    await here.server.plan(ana, { kind: "save_wines", eventId, expectedVersion: 2, wines: [] });
    await press("Show it");
    expect([section("The wines")?.querySelector('[role="alert"]')?.textContent, wines().includes("No wines are on the list yet.")]).toEqual([expect.stringContaining("This tasting changed after you opened it."), true]);
    expect(first).toBeDefined();
  });
});

describe("changing the list", () => {
  it("is for an organiser, and not after a cancel", async () => {
    const { eventId } = await here.tasting();
    await open(eventId);
    expect(link("Add wines")?.getAttribute("href")).toBe(`/pilot/clubs/event?id=${eventId}&show=wines`);
    await here.pour(eventId);
    await comeBack();
    expect(link("Change the list")?.getAttribute("href")).toBe(`/pilot/clubs/event?id=${eventId}&show=wines`);
    await signIn(here.server, bo);
    expect(link("Change the list")).toBeNull();
    await signIn(here.server, ana);
    await here.server.plan(ana, { kind: "cancel_event", eventId });
    await comeBack();
    expect(link("Change the list")).toBeNull();
    await act(async () => goTo(`/pilot/clubs/event?id=${eventId}&show=wines`));
    await settle();
    expect([document.querySelector("h1")?.textContent, document.querySelector("main")?.textContent]).toEqual(["Change the wines", expect.stringContaining("You can’t change this tasting now.")]);
  });

  it("gets a wine with its vintage, also the same one twice, and saves them in order", async () => {
    const { eventId } = await here.tasting({ blind: true }), edition = { wineId: white.wineId, editionId: uuid(62) };
    here.server.clubs.addWine({ ...edition, producer: "Quinta de Exemplo", name: "Wine 2", vintage: 2019, style: null });
    findWines();
    await open(eventId, "&show=wines");
    expect(document.querySelector("main")?.textContent).toContain("No wines are on the list.");
    await find("Wine 2");
    await press("2019");
    expect([names(), focused(), document.querySelector(".sr-only")?.textContent]).toEqual([[`${two}, 2019Covered`], "Add a wine", `\u2068${two}, 2019\u2069 is number 1, once you save the list.`]);
    for (const _ of [1, 2]) {
      await find("Wine 1");
      await press("Without a vintage");
    }
    await choose(places()[0], "2");
    await press("Save the list");
    expect(here.server.sent.at(-1)?.command).toMatchObject({ wines: [{ wine: red }, { wine: edition }, { wine: red }] });
    expect([await stored(eventId), wines().startsWith("The winesThe list is saved.")]).toEqual([["Wine 1", "Wine 2", "Wine 1"], true]);
    expect(wines().match(/Covered for everyone/g)).toHaveLength(3);
  });

  it("says before a link out of the search that the list isn't saved", async () => {
    const { eventId } = await here.tasting();
    await here.pour(eventId);
    findWines();
    await open(eventId, "&show=wines");
    await find("nowhere");
    expect(document.querySelector("dialog")?.textContent).not.toContain("before you go");
    await press("Close");
    expect([focused(), names()]).toEqual(["Add a wine", [one, two]]);
    await choose(places()[0], "2");
    await find("nowhere");
    expect(document.querySelector("dialog")?.textContent).toContain("You can add it yourself. Then you can put it on the list here. Save this list before you go, or it stays as it was.");
  });

  it("keeps what was added when the tasting changed meanwhile, and puts it at the end of the newest list", async () => {
    const { eventId } = await here.tasting({ blind: true }), [first] = await here.pour(eventId);
    findWines();
    await open(eventId, "&show=wines");
    await find("Wine 1");
    await press("Without a vintage");
    await here.server.plan(ana, { kind: "show_wines", eventId, pourIds: [first] });
    await comeBack();
    expect([alertText(), button("Add a wine").disabled]).toEqual(["This tasting changed after you opened it, so the list can’t be saved. Open the newest list: what you added stands at the end of it.", true]);
    await press("Open the newest list");
    expect([names(), document.querySelector("main")?.textContent?.includes("A wine that you added before is on this list. It isn’t saved yet.")]).toEqual([[one, `${two}Covered`, `${one}Covered`], true]);
    await press("Save the list");
    expect(await stored(eventId)).toEqual(["Wine 1", "Wine 2", "Wine 1"]);
    expect(Object.keys(sessionStorage).filter((name) => name.includes("wines:"))).toEqual([]);
    await act(async () => goTo(`/pilot/clubs/event?id=${eventId}&show=wines`));
    await settle();
    expect(names()).toHaveLength(3);
  });

  it("keeps what was added when the sign-in ended, and not after Cancel", async () => {
    const { eventId } = await here.tasting();
    findWines();
    await open(eventId, "&show=wines");
    await find("Wine 1");
    await press("Without a vintage");
    here.server.signedIn = null;
    await comeBack();
    expect(names()).toEqual([]);
    await signIn(here.server, ana);
    expect(names()).toEqual([one]);
    await pressOn(link("Cancel"));
    await cleanup();
    await open(eventId, "&show=wines");
    expect(names()).toEqual([]);
  });

  it("keeps what was added when the same person signs in again over the open search, and not for somebody else", async () => {
    const { eventId } = await here.tasting();
    findWines();
    await open(eventId, "&show=wines");
    await find("Wine 1");
    await press("Without a vintage");
    await find("Wine 2");
    await signIn(here.server, ana);
    expect([names(), document.querySelector("main")?.textContent?.includes("added before"), document.querySelector("dialog[open]")]).toEqual([[one], true, null]);
    await find("Wine 2");
    await signIn(here.server, bo);
    expect(Object.keys(sessionStorage).filter((name) => name.includes(ana))).toEqual([]);
    await signIn(here.server, ana);
    expect(names()).toEqual([]);
  });

  it("keeps what is added after a Cancel that didn't leave the page, and while an earlier visit still waits for its answer", async () => {
    const { eventId } = await here.tasting(), kept = () => Object.keys(sessionStorage).filter((name) => name.includes("wines:")).length;
    findWines();
    await open(eventId, "&show=wines");
    router.replace.mockImplementation(() => {});
    await pressOn(link("Cancel"));
    await find("Wine 1");
    await press("Without a vintage");
    await cleanup();
    await open(eventId, "&show=wines");
    expect(names()).toEqual([one]);
    const answer = holdBack(isCommand);
    await press("Save the list");
    await cleanup();
    await open(eventId, "&show=wines");
    await find("Wine 2");
    await press("Without a vintage");
    await answer();
    expect([names(), kept()]).toEqual([[one, two], 1]);
  });

  it("doesn't add twice what was saved without an answer", async () => {
    const { eventId } = await here.tasting();
    findWines();
    await open(eventId, "&show=wines");
    for (const name of ["Wine 1", "Wine 1", "Wine 2"]) {
      await find(name);
      await press("Without a vintage");
    }
    here.server.next = ["saved but lost"];
    await press("Save the list");
    // The sign-in ends, and only then is it sent again.
    here.server.signedIn = null;
    await press("Send it again");
    await signIn(here.server, ana);
    expect([names(), document.querySelector("main")?.textContent?.includes("added before")]).toEqual([[one, one, two], false]);
    await press("Save the list");
    expect(await stored(eventId)).toEqual(["Wine 1", "Wine 1", "Wine 2"]);
  });

  it("still doesn't know after another try that says nothing of the first", async () => {
    const { eventId } = await here.tasting();
    findWines();
    await open(eventId, "&show=wines");
    await find("Wine 1");
    await press("Without a vintage");
    here.server.next = ["saved but lost", Response.json({ code: "not_ready", message: "x" }, { status: 503 })];
    await press("Save the list");
    await press("Send it again");
    expect([alertText(), button("Send it again").disabled, button("Open the newest list")]).toEqual([expect.stringContaining("we don’t know if this was saved"), false, undefined]);
    await press("Send it again");
    expect([wines().startsWith("The winesThe list is saved."), await stored(eventId)]).toEqual([true, ["Wine 1"]]);
    await cleanup();
    await open(eventId, "&show=wines");
    expect(names()).toEqual([one]);
  });

  it("keeps what was added when the reader leaves before a no", async () => {
    const { eventId } = await here.tasting({ blind: true }), [first] = await here.pour(eventId);
    findWines();
    await open(eventId, "&show=wines");
    await find("Wine 1");
    await press("Without a vintage");
    await here.server.plan(ana, { kind: "show_wines", eventId, pourIds: [first] });
    const answer = holdBack(isCommand);
    await press("Save the list");
    await cleanup();
    await answer();
    await open(eventId, "&show=wines");
    expect(names()).toEqual([one, `${two}Covered`, `${one}Covered`]);
  });

  it("puts the reader at the notice when the search closes over a list that changed meanwhile", async () => {
    const { eventId } = await here.tasting({ blind: true }), [first] = await here.pour(eventId);
    findWines();
    await open(eventId, "&show=wines");
    await press("Add a wine");
    await here.server.plan(ana, { kind: "show_wines", eventId, pourIds: [first] });
    await comeBack();
    await press("Close");
    expect(focused()).toContain("This tasting changed after you opened it, so the list can’t be saved.");
  });

  it("says nothing of a newer list while that one is its own", async () => {
    const { eventId } = await here.tasting();
    await here.pour(eventId);
    await open(eventId, "&show=wines");
    await choose(places()[0], "2");
    const answer = holdBack(isCommand);
    await press("Save the list");
    await comeBack();
    expect([alertText(), button("Saving…") === undefined]).toEqual([null, false]);
    await answer();
    expect(wines().startsWith("The winesThe list is saved.")).toBe(true);
  });

  it("is full with forty wines", async () => {
    const { eventId } = await here.tasting();
    await here.server.plan(ana, { kind: "save_wines", eventId, expectedVersion: 1, wines: Array.from({ length: 40 }, () => ({ wine: red })) });
    await open(eventId, "&show=wines");
    expect([button("Add a wine"), document.querySelector("main")?.textContent?.includes("The list is full: 40 wines.")]).toEqual([undefined, true]);
    await pressOn(document.querySelector<HTMLElement>('[aria-label^="Take off"]'));
    findWines();
    await find("Wine 1");
    await press("Without a vintage");
    // The button goes with the last one.
    expect([button("Add a wine"), focused()]).toEqual([undefined, `\u2068${one}\u2069 is number 40, once you save the list.`]);
  });

  it("says that a wine's page has gone since", async () => {
    const { eventId } = await here.tasting();
    findWines();
    await open(eventId, "&show=wines");
    await find("Wine 1");
    await press("Without a vintage");
    here.server.clubs.wines.clear();
    await press("Save the list");
    expect([alertText(), names(), await stored(eventId)]).toEqual([expect.stringContaining("Take off the wines you added last, then choose them again."), [one], []]);
  });

  it("moves a wine to another place, and the reader with it", async () => {
    const { eventId } = await here.tasting({ blind: true });
    await here.pour(eventId);
    await open(eventId, "&show=wines");
    expect([names(), places().map(({ value }) => value)]).toEqual([[`${one}Covered`, `${two}Covered`], ["1", "2"]]);
    await choose(places()[1], "1");
    expect([names(), document.activeElement === places()[0], document.querySelector(".sr-only")?.textContent]).toEqual([[`${two}Covered`, `${one}Covered`], true, `\u2068${two}\u2069 is number 1 now.`]);
    await press("Save the list");
    expect([await stored(eventId), window.location.search, wines().startsWith("The winesThe list is saved.")]).toEqual([["Wine 2", "Wine 1"], `?id=${eventId}`, true]);
    // The list was read again with that, so what it offers is true.
    expect([button("Show this wine") === undefined, button("Show every wine") === undefined]).toEqual([false, false]);
  });

  it("takes one off once it is saved, and not if somebody wrote a note about it", async () => {
    const { eventId } = await here.tasting({}, bo), [first] = await here.pour(eventId);
    await open(eventId, "&show=wines");
    await pressOn(document.querySelector<HTMLElement>(`[aria-label="Take off: ${two}"]`));
    expect([focused(), names(), await stored(eventId)]).toEqual([`\u2068${two}\u2069 is off the list, once you save it.`, [one], ["Wine 1", "Wine 2"]]);
    await press("Save the list");
    expect(await stored(eventId)).toEqual(["Wine 1"]);
    await here.server.plan(bo, { kind: "answer_event", eventId, coming: true });
    here.server.time.now += 32 * HOUR;
    await here.server.plan(bo, { kind: "save_note", eventId, pourId: first, words: "Plums.", halfStars: null });
    await act(async () => goTo(`/pilot/clubs/event?id=${eventId}&show=wines`));
    await settle();
    await pressOn(document.querySelector<HTMLElement>(`[aria-label="Take off: ${one}"]`));
    await press("Save the list");
    expect([alertText(), await stored(eventId)]).toEqual([expect.stringContaining("Somebody wrote a note about a wine"), ["Wine 1"]]);
  });

  it("holds the way out while something isn't saved, but for Cancel", async () => {
    const { eventId } = await here.tasting();
    await here.pour(eventId);
    await open(eventId, "&show=wines");
    await choose(places()[0], "2");
    let went = true;
    await act(async () => { went = requestWorkspaceNavigation("/pilot/wines"); });
    expect([went, alertText()]).toEqual([false, "The list isn’t saved yet. Save it, or press Cancel, then leave."]);
    await act(async () => { went = requestWorkspaceNavigation(link("Cancel")!.getAttribute("href")!); });
    expect([went, here.server.sent]).toEqual([true, []]);
  });

  it("can't be saved over a newer list, and opens that one", async () => {
    const { eventId } = await here.tasting({ blind: true }), pours = await here.pour(eventId);
    await open(eventId, "&show=wines");
    await choose(places()[0], "2");
    await here.server.plan(ana, { kind: "show_wines", eventId, pourIds: [pours[0]] });
    await comeBack();
    expect([alertText(), button("Save the list").hasAttribute("disabled")]).toEqual(["This tasting changed after you opened it, so the list can’t be saved.", true]);
    await press("Open the newest list");
    expect([names(), focused(), document.querySelector("main")?.textContent?.includes("This is the newest list.")]).toEqual([[one, `${two}Covered`], "Change the wines", true]);
  });

  it("sends the same once more after no clear answer, and does it once", async () => {
    const { eventId } = await here.tasting();
    await here.pour(eventId);
    await open(eventId, "&show=wines");
    await choose(places()[0], "2");
    here.server.next = ["saved but lost"];
    await press("Save the list");
    expect([window.location.search.includes("show=wines"), button("Save the list"), await stored(eventId)]).toEqual([true, undefined, ["Wine 2", "Wine 1"]]);
    // Another list would be another save, and nobody knows yet if there was a first.
    expect([...places(), ...document.querySelectorAll<HTMLButtonElement>('[aria-label^="Take off"]')].map(({ disabled }) => disabled)).toEqual([true, true, true, true]);
    await act(async () => { requestWorkspaceNavigation("/pilot/wines"); });
    expect(document.querySelector("main")?.textContent).toContain("We don’t know if the list was saved. Send it again to find out, or press Cancel, then leave.");
    await press("Send it again");
    expect([here.server.sent.length, new Set(here.server.sent.map(({ operationKey }) => operationKey)).size, wines().startsWith("The winesThe list is saved.")]).toEqual([2, 1, true]);
  });
});
