import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { mount } from "@/test/render";

import { alertText, ana, bo, button, comeBack, focused, goTo, holdBack, isRead, link, press, pressOn, router, section, settle, signIn } from "../clubs-test-helpers";
import { EventScreen } from "./event-screen";
import { eachTastingTest, HOUR } from "./event-test-helpers";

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
  it("is for an organiser, once there is a list, and not after a cancel", async () => {
    const { eventId } = await here.tasting();
    await open(eventId);
    expect(link("Change the list")).toBeNull();
    await here.pour(eventId);
    await comeBack();
    expect(link("Change the list")?.getAttribute("href")).toBe(`/pilot/clubs/event?id=${eventId}&show=wines`);
    await here.server.plan(ana, { kind: "cancel_event", eventId });
    await comeBack();
    expect(link("Change the list")).toBeNull();
    await act(async () => goTo(`/pilot/clubs/event?id=${eventId}&show=wines`));
    await settle();
    expect([document.querySelector("h1")?.textContent, document.querySelector("main")?.textContent]).toEqual(["Change the wines", expect.stringContaining("You can’t change this tasting now.")]);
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
