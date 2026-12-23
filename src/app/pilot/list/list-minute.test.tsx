import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { button, field, id, LIST, marginAnswer, MARGINS, mount, page, posts, press, priceAnswer, PRICES, reads, refuse, row, series, site, text, type } from "./list-page.test-helper";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(() => { vi.useRealTimers(); });

const minute = () => act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
const DOWN = () => refuse(503, "SETUP_UNAVAILABLE", "Try again in a moment.");
const reader = (amount: string, priceId = 301, more: object = {}) => page([row(1)], [series(1, amount, id(priceId), { newestPriceId: null })], { list: { canEdit: false, ...more }, prices: { canEdit: false } });
function look(state: "visible" | "hidden") {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  return act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
}

it("shows a server the new price within a minute of its start, without being told when it comes", async () => {
  site.routes = { [`GET ${LIST}`]: () => reader("5000") };
  await mount();
  site.routes[`GET ${LIST}`] = () => reader("6000", 302);
  await minute();
  expect(text()).toContain("USD 60.00");
  expect(text()).not.toContain("USD 50.00");
  expect(reads(LIST)).toHaveLength(2);
});

it("reads nothing while the tab is hidden, and goes on when it is back", async () => {
  site.routes = { [`GET ${LIST}`]: () => reader("5000") };
  await mount();
  await look("hidden");
  await minute();
  await minute();
  expect(reads(LIST)).toHaveLength(1);
  await look("visible");
  await minute();
  expect(reads(LIST)).toHaveLength(2);
});

it("says the list may be old when that read fails, and takes that back when one succeeds", async () => {
  site.routes = { [`GET ${LIST}`]: () => reader("5000") };
  await mount();
  site.routes[`GET ${LIST}`] = DOWN;
  await minute();
  expect(text()).toContain("This list may be out of date.");
  site.routes[`GET ${LIST}`] = () => reader("5000");
  await minute();
  expect(text()).not.toContain("out of date");
});

it("keeps every page that was opened, and margins while nothing changed", async () => {
  let second = "3000";
  const more = { canSeeMargin: true };
  site.routes = { [`GET ${MARGINS}`]: () => marginAnswer(),
    [`GET ${LIST}`]: (call) => call.params.get("after") ? page([row(2, "Village Blanc")], [series(2, second)], { ...more, list: { total: 2 } }) : page([row(1)], [series(1, "5000")], { ...more, list: { total: 2, nextCursor: id(101) } }) };
  await mount();
  await press("Show more wines");
  await press("Show margins");
  await minute();
  expect(text()).toContain("USD 35.00");
  second = "3100";
  await minute();
  expect(text()).toContain("USD 31.00");
  expect(text()).toContain("Village Rouge");
  expect(text()).not.toContain("USD 35.00");
});

it("takes the list away when that read is refused", async () => {
  site.routes = { [`GET ${LIST}`]: () => reader("5000") };
  await mount();
  site.routes[`GET ${LIST}`] = () => refuse(403, "LIST_DENIED", "No access.");
  await minute();
  expect(text()).toBe("No access.Choose another venue");
});

const owned = () => page([row(1)], [series(1, "5000")]);
it("marks a price that changed under an open form, keeps the typing and asks for a new review", async () => {
  site.routes = { [`GET ${LIST}`]: owned, [`GET ${PRICES}`]: () => priceAnswer([series(1, "5000")]) };
  await mount();
  await press("Set prices for Domaine");
  await type("Bottle", "61");
  await press("Review prices");
  await minute();
  expect(text()).toContain("Check before you save");
  site.routes[`GET ${PRICES}`] = () => priceAnswer([series(1, "5200", id(302))]);
  await minute();
  expect(text()).not.toContain("Check before you save");
  expect(text()).toContain("Changed by someone else. Now: USD 52.00 before tax");
  expect(field("Bottle").value).toBe("61");
  expect(posts(PRICES)).toEqual([]);
});

it("does not say now in an open form whose prices could not be read again", async () => {
  site.routes = { [`GET ${LIST}`]: owned, [`GET ${PRICES}`]: DOWN };
  await mount();
  await press("Set prices for Domaine");
  expect(text()).toContain("Now: USD 50.00");
  await minute();
  expect(text()).not.toContain("Now:");
  expect(text()).toContain("When last read: USD 50.00");
  await type("Bottle", "61");
  await press("Review prices");
  expect(text()).not.toContain("Now:");
});

it("closes an open form when the role is smaller or the wine left the list", async () => {
  for (const [answer, words] of [[priceAnswer([series(1, "5000")], { canEdit: false }), "Your access changed."], [priceAnswer([]), "changed"]] as const) {
    site.routes = { [`GET ${LIST}`]: owned, [`GET ${PRICES}`]: () => answer };
    document.body.innerHTML = "";
    await mount();
    await press("Set prices for Domaine");
    await minute();
    expect(button("Review prices")).toBeUndefined();
    expect(text()).toContain(words);
  }
});
