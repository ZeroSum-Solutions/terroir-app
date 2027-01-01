import { act } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";

import { BOTTLES_PAGE_LIMIT } from "@/domains/pilot/bottles/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { cleanup, mount } from "@/test/render";

import { actorOf, alerts, ana, bo, button, comeBack, fails, isKept, later, leave, press, pretendBottles, settle, status, text, TINTO, uuid } from "./bottles-test-helpers";
import BottlesPage, { generateMetadata } from "./page";

const NONE = "None of your bottles has left.", MORE = "Show more bottles", FAILED = "We couldn’t load these bottles. Check the connection, then try again.";
let server: ReturnType<typeof pretendBottles>;
beforeEach(() => { server = pretendBottles(); });
afterEach(leave);

const asked = { searchParams: Promise.resolve({}) };
const open = async () => { await mount(await BottlesPage(asked)); await settle(); };
const rows = () => [...document.querySelectorAll<HTMLElement>("ul > li")];
const seen = () => rows().map((row) => row.textContent);
const ways = () => rows().map((row) => row.querySelector("a")?.getAttribute("href"));
const wayTo = (bottleId: string) => `/pilot/bottles?id=${bottleId}`;
/** Bottles that are gone, in the order of the list. */
function gone(count: number, accountId = ana) {
  const ids = server.bottles.add(actorOf(accountId), { ...TINTO, count }).sort();
  ids.forEach(server.bottles.retire);
  return ids;
}
const INTRO = "These are no longer in your collection.";
const title = () => document.querySelector("h1"), page = () => document.querySelector("section");
const reconnect = async () => { await act(async () => { window.dispatchEvent(new Event("online")); }); await settle(); };

it("shows the reader's own bottles that left, each with the way to its history", async () => {
  const [kept, lost] = server.bottles.add(actorOf(ana), { ...TINTO, count: 2 });
  await server.run(ana, { kind: "take_out", bottleId: lost, expectedVersion: 0, reason: "lost", note: null });
  gone(1, bo);
  await open();
  expect([(await generateMetadata(asked)).title, [...document.querySelectorAll("h1")].map((one) => one.textContent)]).toEqual(["Bottles that left", ["Bottles that left"]]);
  expect([seen(), ways()]).toEqual([["Casa Verde, Tinto, 2016 Sealed, 750 ml"], [wayTo(lost)]]);
  expect([text().includes(kept), text().includes(NONE), button(MORE), server.reads]).toEqual([false, false, undefined, ["/api/pilot/bottles?view=gone"]]);
  expect(text()).toContain(`${INTRO} Open one to see where it has been.`);
  expect(page()?.getAttribute("aria-labelledby")).toBe(title()?.id);
  // Without it a browser gives them no focus.
  expect([page(), title(), rows()[0]].map((place) => place?.getAttribute("tabindex"))).toEqual(["-1", "-1", "-1"]);
});

it("asks before a row leads away from something typed elsewhere on the page", async () => {
  gone(1);
  await open();
  const guard = (event: Event) => event.preventDefault();
  window.addEventListener("terroir:workspace-navigation", guard);
  expect(await isKept(rows()[0].querySelector("a")!)).toBe(true);
  window.removeEventListener("terroir:workspace-navigation", guard);
  expect(await isKept(rows()[0].querySelector("a")!)).toBe(false);
});

it("says of a finished one that it is finished, and tells two alike apart by the end of their ids", async () => {
  const [bottle] = server.bottles.add(actorOf(ana), TINTO), [other] = server.bottles.add(actorOf(ana), { ...TINTO, wine: { ...TINTO.wine, wineName: "Blanco", vintageKind: "non_vintage", vintageYear: null } });
  await server.run(ana, { kind: "open", bottleId: bottle, expectedVersion: 0, preservation: "none" });
  await server.run(ana, { kind: "pour", bottleId: bottle, expectedVersion: 1, remainingMl: 750, amountMl: 750 });
  await server.run(ana, { kind: "close", bottleId: bottle, expectedVersion: 2 });
  for (const one of [bottle, other]) server.bottles.retire(one);
  const twins = gone(2);
  await open();
  expect(seen().sort()).toEqual(["Casa Verde, Tinto, 2016 Finished, 750 ml", "Casa Verde, Blanco, NV Sealed, 750 ml", ...twins.map((id) => `Casa Verde, Tinto, 2016 Sealed, 750 ml. Bottle ID …${id.slice(-8)}`)].sort());
});

it("says that there are none only once it knows", async () => {
  server.bottles.add(actorOf(ana), TINTO);
  const read = later();
  server.next = [read.wait];
  await open();
  expect([status(), text().includes(NONE)]).toEqual(["Loading…", false]);
  await read.go();
  expect([status(), text().includes(INTRO), rows(), page()?.querySelector("a")?.getAttribute("href")]).toEqual([NONE, false, [], "/pilot/collection"]);
  // What was true before isn't known any more while it is read again, and after that failed.
  server.next = ["lost"];
  await comeBack();
  expect([status(), alerts()]).toEqual(["", [FAILED]]);
  const again = later();
  server.next = [again.wait];
  await press("Try again");
  expect([status(), alerts()]).toEqual(["Loading…", []]);
  await again.go();
  expect([status(), document.activeElement]).toEqual([NONE, title()]);
});

it("doesn't say that there are none when an empty page has another one after it", async () => {
  server.next = [Response.json({ version: 1, accountId: ana, view: "gone", body: { rows: [], next: "on" } })];
  await open();
  expect([text().includes(NONE), button(MORE)?.textContent]).toEqual([false, MORE]);
});

it("shows more at a time, and goes on at the first new one, also after a failure", async () => {
  const ids = gone(BOTTLES_PAGE_LIMIT + 1);
  await open();
  expect(rows()).toHaveLength(BOTTLES_PAGE_LIMIT);
  server.next = ["lost"];
  await press(MORE);
  expect([rows().length, alerts(), button(MORE), document.activeElement]).toEqual([BOTTLES_PAGE_LIMIT, [FAILED], undefined, button("Try again")]);
  await press("Try again");
  expect(ways()).toEqual(ids.map(wayTo));
  expect([document.activeElement, alerts(), button(MORE)]).toEqual([rows()[BOTTLES_PAGE_LIMIT], [], undefined]);
});

it("starts over when there is no going on from the last page, and keeps what is on screen", async () => {
  gone(BOTTLES_PAGE_LIMIT + 1);
  await open();
  server.next = [fails("BOTTLES_REQUEST_INVALID", 400)];
  await press(MORE);
  expect([rows().length, alerts()]).toEqual([BOTTLES_PAGE_LIMIT, ["We couldn’t load more of these bottles. Try again to load them from the start."]]);
  await press("Try again");
  expect([server.reads.at(-1), document.activeElement, alerts(), rows().length]).toEqual(["/api/pilot/bottles?view=gone", title(), [], BOTTLES_PAGE_LIMIT]);
});

it("keeps the button and its focus while a return to the tab reads the list again", async () => {
  gone(BOTTLES_PAGE_LIMIT + 1);
  await open();
  button(MORE)!.focus();
  const read = later();
  server.next = [read.wait];
  await comeBack();
  expect([document.activeElement, button(MORE)?.disabled, button(MORE)?.getAttribute("aria-disabled"), status()]).toEqual([button(MORE), false, "true", ""]);
  await press(MORE);
  expect(server.reads).toHaveLength(2);
  await read.go();
  expect([document.activeElement, button(MORE)?.getAttribute("aria-disabled")]).toEqual([button(MORE), null]);
  const more = later();
  server.next = [more.wait];
  await press(MORE);
  expect([button(MORE)?.getAttribute("aria-busy"), rows().length]).toEqual(["true", BOTTLES_PAGE_LIMIT]);
  await more.go();
  expect(rows()).toHaveLength(BOTTLES_PAGE_LIMIT + 1);
});

it("keeps the focus on the page when what had it goes away", async () => {
  const [back] = server.bottles.add(actorOf(ana), TINTO);
  const { operationKey } = await server.run(ana, { kind: "take_out", bottleId: back, expectedVersion: 0, reason: "lost", note: null });
  gone(1);
  await open();
  const row = document.querySelector<HTMLElement>(`a[href="${wayTo(back)}"]`)!;
  row.focus();
  await server.run(ana, { kind: "put_back", bottleId: back, expectedVersion: 1, undoesKey: operationKey, sameBottleHere: true });
  await comeBack();
  expect([row.isConnected, rows().length, document.activeElement]).toEqual([false, 1, page()]);
  server.next = ["lost"];
  await comeBack();
  button("Try again")!.focus();
  await comeBack();
  expect([button("Try again"), document.activeElement]).toEqual([undefined, page()]);
});

it("leaves somebody alone who is elsewhere when the connection returns, and goes on for who is on the button", async () => {
  gone(BOTTLES_PAGE_LIMIT + 1);
  await open();
  server.next = ["lost"];
  await press(MORE);
  const link = rows()[3].querySelector("a")!;
  link.focus();
  await reconnect();
  expect([rows().length, document.activeElement]).toEqual([BOTTLES_PAGE_LIMIT + 1, link]);
  await comeBack();
  server.next = ["lost"];
  await comeBack();
  button("Try again")!.focus();
  await reconnect();
  expect([alerts(), document.activeElement]).toEqual([[], title()]);
});

it("is not called more bottles when none are here", async () => {
  server.next = [fails("BOTTLES_REQUEST_INVALID", 400)];
  await open();
  expect(alerts()).toEqual([FAILED]);
});

it("never says that there are none after a failure, and reads again when the connection returns", async () => {
  gone(2);
  server.next = ["lost", "lost"];
  await open();
  expect([alerts(), text().includes(NONE), status()]).toEqual([[FAILED], false, ""]);
  await press("Try again");
  expect([alerts(), document.activeElement]).toEqual([[FAILED], title()]);
  await reconnect();
  expect([rows().length, alerts()]).toEqual([2, []]);
  await reconnect();
  expect(server.reads).toHaveLength(3);
});

it.each([["not_ready", 503, "This part of Terroir is not ready yet."], ["SETUP_ACTOR_DISABLED", 403, "This account is turned off, so we can’t show its bottles."]])("says why after %s, and offers no other try", async (code, state, words) => {
  gone(1);
  server.next = [fails(code, state)];
  await open();
  expect([alerts(), text().includes(NONE), rows(), button("Try again")]).toEqual([[words], false, [], undefined]);
  expect([text().includes(INTRO), page()?.querySelector("a")?.textContent]).toEqual([false, "Go to your collection"]);
});

it.each([["SETUP_AUTH_REQUIRED", 401, "Sign in again to continue."], [ACCOUNT_CHANGED, 409, "Someone else is signed in on this device now."]])("gives another try after %s twice, and that finds out who is here", async (code, state, words) => {
  gone(1);
  server.next = [0, 1].map(() => fails(code, state));
  await open();
  expect([alerts(), rows()]).toEqual([[words], []]);
  server.signedIn = null;
  await press("Try again");
  expect(text()).toContain("You’re signed out");
});

it("is read again on a return to the tab, and never shows what was read for somebody else", async () => {
  const [back] = gone(1);
  await open();
  const [lost] = server.bottles.add(actorOf(ana), TINTO);
  await server.run(ana, { kind: "take_out", bottleId: lost, expectedVersion: 0, reason: "broken", note: null });
  await comeBack();
  expect(ways().sort()).toEqual([back, lost].sort().map(wayTo));
  server.signedIn = bo;
  await comeBack();
  expect([rows(), text().includes(NONE)]).toEqual([[], true]);
});

it("sends a visitor to sign in and back here, and asks the server nothing", async () => {
  server.signedIn = null;
  await open();
  expect([title()?.textContent, document.querySelector("a")?.getAttribute("href"), server.reads]).toEqual(["Bottles that left", `/login?next=${encodeURIComponent("/pilot/bottles")}`, []]);
});

it("keeps the collection that the person came from, on the way to a bottle, to sign in and back", async () => {
  const [lost] = gone(1), tenantId = uuid(900);
  const from = async (value: string | string[]) => { await mount(await BottlesPage({ searchParams: Promise.resolve({ tenantId: value }) })); await settle(); return [...document.querySelectorAll("a")].map((link) => link.getAttribute("href")); };
  expect(await from(tenantId)).toEqual([`/pilot/bottles?id=${lost}&tenantId=${tenantId}`, `/pilot/collection?tenantId=${tenantId}`]);
  await cleanup();
  for (const broken of ["7&id=8", [tenantId, tenantId]]) {
    expect(await from(broken)).toEqual([wayTo(lost), "/pilot/collection"]);
    await cleanup();
  }
  server.signedIn = null;
  expect(await from(tenantId)).toEqual([`/login?next=${encodeURIComponent(`/pilot/bottles?tenantId=${tenantId}`)}`]);
});
