import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ACCOUNT, backToTab, button, field, id, later, LIST, marginAnswer, MARGINS, mount, page, posts, press, priceAnswer, PRICES, reads, refuse, row, savedLines, scope, series, settle, site, text, type, unmountAll, wine, type Call } from "./list-page.test-helper";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(() => { vi.useRealTimers(); });

/** Each test follows one order of events found in review, in which an old figure stayed on screen. */
const minute = () => act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
const DOWN = () => refuse(503, "SETUP_UNAVAILABLE", "Try again in a moment.");
const plan = { priceId: id(399), amountMinor: "7777", currency: "USD", taxBasis: "before_tax", from: "2027-06-01T12:00:00.000Z" };
const PLAN = "USD 77.77";
const planned = (n: number) => series(n, "5000", id(300 + n), { newestPriceId: id(399), next: plan });
/** Two pages of the list, for an owner or for someone who may only look. */
const two = (call: Call, owner = true) => {
  const second = call.params.has("after"), n = second ? 2 : 1;
  return page([row(n)], [owner ? planned(n) : series(n, "5000", id(300 + n), { newestPriceId: null })], { list: { canEdit: owner, total: 2, nextCursor: second ? null : id(101) }, prices: { canEdit: owner } });
};
async function ownerWithTwoPages() {
  site.routes = { [`GET ${LIST}`]: two };
  await mount();
  await press("Show more wines");
  expect(text()).toContain(PLAN);
}

it("drops the owner's prices as soon as the first page shows a smaller role, although the second page fails", async () => {
  await ownerWithTwoPages();
  await press("Set prices for Domaine");
  site.routes[`GET ${LIST}`] = (call) => call.params.has("after") ? DOWN() : two(call, false);
  await minute();
  expect(text()).not.toContain(PLAN);
  expect(button("Review prices")).toBeUndefined();
});

it.each([
  ["a smaller role", (call: Call) => two(call, false)],
  ["another account", (call: Call) => ({ ...two(call), accountId: id(91) })],
])("drops the owner's prices when the second page shows %s, before anything else is read", async (_, second) => {
  await ownerWithTwoPages();
  const slow = later();
  let first = 0;
  site.routes[`GET ${LIST}`] = (call) => call.params.has("after") ? second(call) : (first += 1) === 1 ? two(call) : slow.answer;
  await minute();
  expect(text()).not.toContain(PLAN);
  await slow.give(DOWN());
  expect(text()).not.toContain(PLAN);
});

it("drops the owner's prices when margins are refused, and reads the list again", async () => {
  site.routes = { [`GET ${LIST}`]: () => page([row(1)], [planned(1)], { canSeeMargin: true }) };
  await mount();
  expect(text()).toContain(PLAN);
  const slow = later();
  site.routes[`GET ${MARGINS}`] = () => { site.routes[`GET ${LIST}`] = () => slow.answer; return refuse(403, "LIST_COST_DENIED", "You don't have access to cost at this venue."); };
  await press("Show margins");
  await settle();
  expect(text()).not.toContain(PLAN);
  await slow.give(two({ params: new URLSearchParams("after=1") } as Call, false));
  expect(text()).toContain("USD 50.00");
  expect(text()).not.toContain(PLAN);
  expect(button("Set prices")).toBeUndefined();
});

const evening = { ...plan, amountMinor: "4800", from: "2026-12-02T18:00:00.000Z" };
const at40 = () => series(1, "4000", id(301), { newestPriceId: id(399), next: evening });
const at48 = () => series(1, "4800", id(399));
it("never says now beside the old price in an open form after coming back to the tab, and keeps the typing", async () => {
  site.routes = { [`GET ${LIST}`]: () => page([row(1)], [at40()]), [`GET ${PRICES}`]: () => priceAnswer([at40()]) };
  await mount();
  await press("Set prices for Domaine");
  await type("Bottle", "61");
  expect(text()).toContain("Now: USD 40.00");
  const slow = later();
  site.routes = { [`GET ${LIST}`]: () => page([row(1)], [at48()]), [`GET ${PRICES}`]: () => slow.answer };
  await backToTab();
  await settle();
  expect(text()).not.toContain("Now: USD 40.00");
  await slow.give(priceAnswer([at48()]));
  expect(text()).toContain("Now: USD 48.00");
  expect(field("Bottle").value).toBe("61");
});

it("reads an open form's prices on every return to the tab, however often that is", async () => {
  site.routes = { [`GET ${LIST}`]: () => page([row(1)], [at40()]), [`GET ${PRICES}`]: () => priceAnswer([at40()]) };
  await mount();
  await press("Set prices for Domaine");
  site.routes[`GET ${PRICES}`] = () => priceAnswer([at48()]);
  for (let turn = 0; turn < 3; turn += 1) {
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await backToTab();
    await settle();
  }
  expect(text()).toContain("Now: USD 48.00");
  expect(text()).not.toContain("Now: USD 40.00");
});

it("reads an open form's prices when a planned one starts", async () => {
  const soon = { ...evening, from: "2026-12-02T12:00:10.000Z" };
  site.routes = { [`GET ${LIST}`]: () => page([row(1)], [series(1, "4000", id(301), { newestPriceId: id(399), next: soon })]), [`GET ${PRICES}`]: () => priceAnswer([at48()]) };
  await mount();
  await press("Set prices for Domaine");
  await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
  expect(text()).toContain("Now: USD 48.00");
});

/** Village Rouge is corrected into Village Rosé; `after` is what the ordinary list says of the new wine by then. */
async function correct(after: () => unknown) {
  const rose = wine(2, "Village Rosé"), slow = later();
  let replaced = false;
  site.routes = {
    [`GET ${LIST}`]: (call) => replaced ? after() : call.params.has("search") ? page([], [], { list: { view: call.params.get("view") } }) : page([row(1)], [series(1, "5000")]),
    [`POST ${LIST}`]: () => { replaced = true; return slow.answer; },
    // Off the list, both wines still have their last price. On it, neither has one.
    [`GET ${PRICES}`]: (call) => priceAnswer(call.params.get("offList") ? [series(1, "5000"), series(2, "9900")].filter((item) => call.params.get("packageIds")!.includes(item.packageId)) : []),
  };
  await mount();
  await press("Correct Domaine Test");
  await type("Wine", "Village Rosé");
  await press("Check the correction");
  await press("Replace");
  await slow.give({ version: 1, kind: "replace", accountId: ACCOUNT, ...scope, approvalId: id(202), replayed: false, wine: rose, replaced: wine(1), outcome: "added" });
  await settle();
}
it("does not offer or show the last price of a corrected wine that was removed meanwhile", async () => {
  await correct(() => page([]));
  expect(text()).not.toContain("USD 99.00");
  expect(button("Review prices")).toBeUndefined();
  expect(reads(PRICES).some((call) => call.params.get("offList") && call.params.get("packageIds")!.includes(id(102)))).toBe(false);
});
it("does not open the form when the corrected wine is listed by another approval than this one", async () => {
  await correct(() => page([row(2, "Village Rosé", { approvalId: id(250) })]));
  expect(button("Review prices")).toBeUndefined();
});
it("offers the old wine's price for the corrected wine that is still listed", async () => {
  await correct(() => page([row(2, "Village Rosé")]));
  expect(field("Bottle").value).toBe("50.00");
  expect(text()).toContain("Now: No price yet");
});

const paid = () => page([row(1)], [series(1, "5500", id(400))]);
/** $50 to $55 was sent, no answer came, and it is on its way again. */
async function sendingAgain() {
  site.routes = { [`GET ${LIST}`]: () => page([row(1)], [series(1, "5000")]), [`POST ${PRICES}`]: DOWN };
  await mount();
  await press("Set prices for Domaine");
  await type("Bottle", "55");
  await press("Review prices");
  await press("Save prices");
}
it("reads the list again when a save ended while the first read of a reopened screen was on its way", async () => {
  await sendingAgain();
  const save = later(), read = later();
  site.routes[`POST ${PRICES}`] = () => save.answer;
  await press("Send it again");
  await unmountAll();
  site.routes[`GET ${LIST}`] = () => read.answer;
  await mount();
  site.routes[`GET ${LIST}`] = paid;
  await save.give(savedLines(posts(PRICES)[1]));
  await read.give(page([row(1)], [series(1, "5000")]));
  await settle();
  expect(text()).toContain("USD 55.00");
  expect(text()).not.toContain("USD 50.00");
});

it("goes back a step when a read changes the lines under review", async () => {
  site.routes = { [`GET ${LIST}`]: () => page([row(1)], [series(1, "5000")]), [`GET ${PRICES}`]: () => priceAnswer([series(1, "5000")]) };
  await mount();
  await press("Set prices for Domaine");
  const slow = later();
  site.routes[`GET ${PRICES}`] = () => slow.answer;
  await minute();
  await type("Another glass size", "150");
  await press("Add");
  await act(async () => {
    const tax = [...document.querySelectorAll("select")].at(-1)!;
    tax.value = "before_tax";
    tax.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await type("Bottle", "61");
  await press("Review prices");
  expect(text()).toContain("Check before you save");
  await slow.give(priceAnswer([series(1, "5000"), series(1, "1200", id(360), { serving: "glass", pourMl: 150 })]));
  expect(text()).not.toContain("Check before you save");
  expect(button("Save prices")).toBeUndefined();
  expect(text()).toContain("Now: USD 12.00");
  site.routes[`POST ${PRICES}`] = (call) => savedLines(call.body!);
  await press("Review prices");
  await press("Save prices");
  // Only the bottle: the empty box for the glass does not end the price someone else has set.
  expect((posts(PRICES)[0].lines as unknown[])).toMatchObject([{ serving: "bottle", amountMinor: "6100" }]);
});

it("asks for no margins while access is not confirmed", async () => {
  site.routes = { [`GET ${LIST}`]: () => page([row(1)], [series(1, "5000")], { canSeeMargin: true }), [`GET ${MARGINS}`]: () => marginAnswer() };
  await mount();
  site.routes[`GET ${LIST}`] = DOWN;
  await backToTab();
  await settle();
  expect(button("Show margins")?.disabled).toBe(true);
});

it("sends a kept change once when the button is pressed twice, and says no unclear answer beside a refusal", async () => {
  await sendingAgain();
  await press("Send it again");
  expect(text()).toContain("There is still no clear answer.");
  const slow = later(), before = posts(PRICES).length;
  site.routes[`POST ${PRICES}`] = () => slow.answer;
  await act(async () => { const again = button("Send it again")!; again.click(); again.click(); });
  expect(posts(PRICES)).toHaveLength(before + 1);
  await slow.give(refuse(403, "LIST_DENIED", "Only an owner can change prices."));
  expect(text()).toContain("Only an owner can change prices.");
  expect(text()).not.toContain("There is still no clear answer.");
});
