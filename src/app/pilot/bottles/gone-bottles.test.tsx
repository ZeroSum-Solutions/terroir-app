import { afterEach, beforeEach, expect, it } from "vitest";

import { BOTTLES_PAGE_LIMIT } from "@/domains/pilot/bottles/port";
import { mount } from "@/test/render";

import { actorOf, alerts, ana, bo, button, comeBack, fails, isKept, later, leave, press, pretendBottles, settle, status, text, TINTO } from "./bottles-test-helpers";
import BottlesPage from "./page";

let server: ReturnType<typeof pretendBottles>;
beforeEach(() => { server = pretendBottles(); });
afterEach(leave);

const open = async () => { await mount(await BottlesPage({ searchParams: Promise.resolve({}) })); await settle(); };
const rows = () => [...document.querySelectorAll<HTMLElement>("ul > li")];
/** Bottles that are gone, in the order of the list. */
const gone = (count: number, accountId = ana) => {
  const ids = server.bottles.add(actorOf(accountId), { ...TINTO, count }).sort();
  ids.forEach(server.bottles.retire);
  return ids;
};

it("shows the reader's own bottles that are gone, each with the way to its history", async () => {
  const [kept, lost] = server.bottles.add(actorOf(ana), { ...TINTO, count: 2 });
  await server.run(ana, { kind: "take_out", bottleId: lost, expectedVersion: 0, reason: "lost", note: null });
  gone(1, bo);
  await open();
  expect(document.querySelector("section")?.getAttribute("aria-labelledby")).toBe(document.querySelector("h2")?.id);
  expect(document.querySelector("h2")?.textContent).toBe("No longer in your collection");
  expect(rows().map((row) => [row.textContent, row.querySelector("a")?.getAttribute("href")])).toEqual([["Casa Verde, Tinto, 2016 Sealed, 750 ml", `/pilot/bottles?id=${lost}`]]);
  expect([text().includes(kept), text().includes("There are none."), button("Show more")]).toEqual([false, false, undefined]);
  expect(await isKept(rows()[0].querySelector("a")!)).toBe(false);
});

it("says of a finished one that it is finished", async () => {
  const [bottle] = server.bottles.add(actorOf(ana), TINTO);
  await server.run(ana, { kind: "open", bottleId: bottle, expectedVersion: 0, preservation: "none" });
  await server.run(ana, { kind: "pour", bottleId: bottle, expectedVersion: 1, remainingMl: 750, amountMl: 750 });
  await server.run(ana, { kind: "close", bottleId: bottle, expectedVersion: 2 });
  server.bottles.retire(bottle);
  await open();
  expect(rows().map((row) => row.textContent)).toEqual(["Casa Verde, Tinto, 2016 Finished, 750 ml"]);
});

it("says so when there are none, and that it is loading before that", async () => {
  server.bottles.add(actorOf(ana), TINTO);
  const read = later();
  server.next = [read.wait];
  await open();
  expect([status(), text().includes("There are none.")]).toEqual(["Loading…", false]);
  await read.go();
  expect([status(), text().includes("There are none."), rows()]).toEqual(["", true, []]);
});

it("shows more at a time, and goes on at the first new one", async () => {
  const ids = gone(BOTTLES_PAGE_LIMIT + 1);
  await open();
  expect(rows()).toHaveLength(BOTTLES_PAGE_LIMIT);
  expect([...document.querySelectorAll('[data-tone="primary"]')].map((one) => one.textContent)).toEqual(["Download all histories (CSV)"]);
  server.next = ["lost"];
  await press("Show more bottles");
  expect([rows().length, alerts(), button("Show more"), document.activeElement]).toEqual([BOTTLES_PAGE_LIMIT, ["We couldn’t load this. Check the connection, then try again."], undefined, button("Try again")]);
  await press("Try again");
  expect(rows().map((row) => row.querySelector("a")?.getAttribute("href"))).toEqual(ids.map((id) => `/pilot/bottles?id=${id}`));
  expect([document.activeElement, alerts(), button("Show more")]).toEqual([rows()[BOTTLES_PAGE_LIMIT], [], undefined]);
});

it("never says that there are none when it doesn't know, and is read again on a return", async () => {
  server.next = [fails("not_ready", 503)];
  await open();
  expect([alerts(), text().includes("There are none.")]).toEqual([["This part of Terroir is not ready yet."], false]);
  gone(2);
  await press("Try again");
  expect([rows().length, document.activeElement]).toEqual([2, document.querySelector("h2")]);
  gone(1);
  await comeBack();
  expect(rows()).toHaveLength(3);
});
