import { act } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";

import { BOTTLES_PAGE_LIMIT } from "@/domains/pilot/bottles/port";
import { mount } from "@/test/render";

import { actorOf, alerts, ana, bo, button, comeBack, fails, isKept, later, leave, press, pretendBottles, settle, status, text, TINTO } from "./bottles-test-helpers";
import BottlesPage, { generateMetadata } from "./page";

const NONE = "None of your bottles has left.", MORE = "Show more bottles", FAILED = "We couldn’t load these bottles. Check the connection, then try again.";
let server: ReturnType<typeof pretendBottles>;
beforeEach(() => { server = pretendBottles(); });
afterEach(leave);

const asked = { searchParams: Promise.resolve({}) };
const open = async () => { const page = await mount(await BottlesPage(asked)); await settle(); return page; };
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
const reconnect = async () => { await act(async () => { window.dispatchEvent(new Event("online")); }); await settle(); };

it("shows the reader's own bottles that left, each with the way to its history", async () => {
  const [kept, lost] = server.bottles.add(actorOf(ana), { ...TINTO, count: 2 });
  await server.run(ana, { kind: "take_out", bottleId: lost, expectedVersion: 0, reason: "lost", note: null });
  gone(1, bo);
  await open();
  expect([(await generateMetadata(asked)).title, [...document.querySelectorAll("h1")].map((one) => one.textContent)]).toEqual(["Bottles that left", ["Bottles that left"]]);
  expect([seen(), ways()]).toEqual([["Casa Verde, Tinto, 2016 Sealed, 750 ml"], [wayTo(lost)]]);
  expect([text().includes(kept), text().includes(NONE), button(MORE), server.reads]).toEqual([false, false, undefined, ["/api/pilot/bottles?view=gone"]]);
  expect(await isKept(rows()[0].querySelector("a")!)).toBe(false);
});

it("says of a finished one that it is finished, and tells two alike apart by the end of their ids", async () => {
  const [bottle] = server.bottles.add(actorOf(ana), { ...TINTO, wine: { ...TINTO.wine, wineName: "Blanco", vintageKind: "non_vintage", vintageYear: null } });
  await server.run(ana, { kind: "open", bottleId: bottle, expectedVersion: 0, preservation: "none" });
  await server.run(ana, { kind: "pour", bottleId: bottle, expectedVersion: 1, remainingMl: 750, amountMl: 750 });
  await server.run(ana, { kind: "close", bottleId: bottle, expectedVersion: 2 });
  server.bottles.retire(bottle);
  const twins = gone(2);
  await open();
  expect(seen().sort()).toEqual(["Casa Verde, Blanco, NV Finished, 750 ml", ...twins.map((id) => `Casa Verde, Tinto, 2016 Sealed, 750 ml. Bottle ID …${id.slice(-8)}`)].sort());
});

it("says that there are none only once it knows", async () => {
  server.bottles.add(actorOf(ana), TINTO);
  const read = later();
  server.next = [read.wait];
  const page = await open();
  expect([status(), text().includes(NONE)]).toEqual(["Loading…", false]);
  await read.go();
  expect([status(), text().includes(NONE), rows(), page.querySelector("a")?.getAttribute("href")]).toEqual(["", true, [], "/pilot/collection"]);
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
  expect([server.reads.at(-1), document.activeElement, alerts(), rows().length]).toEqual(["/api/pilot/bottles?view=gone", document.querySelector("h1"), [], BOTTLES_PAGE_LIMIT]);
});

it("never says that there are none after a failure, and reads again when the connection returns", async () => {
  gone(2);
  server.next = ["lost", "lost"];
  await open();
  expect([alerts(), text().includes(NONE), status()]).toEqual([[FAILED], false, ""]);
  await press("Try again");
  expect([alerts(), document.activeElement]).toEqual([[FAILED], document.querySelector("h1")]);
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
  const page = await open();
  expect([page.querySelector("h1")?.textContent, page.querySelector("a")?.getAttribute("href"), server.reads]).toEqual(["Bottles that left", `/login?next=${encodeURIComponent("/pilot/bottles")}`, []]);
});
