import { createElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { backToTab, button, field, id, later, LIST, marginAnswer, MARGINS, mount, page, press, priceAnswer, PRICES, reads, refuse, row, series, settle, site, text, type } from "./list-page.test-helper";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

const plan = { priceId: id(399), amountMinor: "7777", currency: "USD", taxBasis: "before_tax", from: "2027-06-01T12:00:00.000Z" };
const owner = (more: object = {}) => page([row(1)], [series(1, "5000", id(301), { newestPriceId: id(399), next: plan })], { canSeeMargin: true, list: more });
const staff = () => page([row(1)], [series(1, "5000", id(301), { newestPriceId: null })], { list: { canEdit: false }, prices: { canEdit: false } });
const PLAN = "USD 77.77", PROFIT = "USD 35.00";

it("drops the owner's pages when showing more finds a smaller role, and reads the list again", async () => {
  site.routes = { [`GET ${LIST}`]: () => owner({ nextCursor: id(101), total: 2 }) };
  await mount();
  expect(text()).toContain(PLAN);
  site.routes[`GET ${LIST}`] = (call) => call.params.get("after") ? page([row(2, "Village Blanc")], [], { list: { canEdit: false }, prices: { canEdit: false } }) : staff();
  await press("Show more wines");
  await settle();
  expect(text()).not.toContain(PLAN);
  expect(text()).toContain("USD 50.00");
  // Showing more reads from the first page again, so the smaller role is seen there already.
  expect(reads(LIST)).toHaveLength(2);
  expect(button("Set prices")).toBeUndefined();
});

it("closes the open editor and the chosen wines when the role is smaller, and says so", async () => {
  site.routes = { [`GET ${LIST}`]: () => owner() };
  await mount();
  await press("Set prices for Domaine");
  expect(text()).toContain(PLAN);
  site.routes[`GET ${LIST}`] = staff;
  await backToTab();
  await settle();
  expect(text()).not.toContain(PLAN);
  expect(text()).not.toContain("Review prices");
  expect(text()).toContain("Your role here changed, so what was open was closed.");
});

it("hides every price while access is checked, keeps what was typed, and stays hidden until a check succeeds", async () => {
  site.routes = { [`GET ${LIST}`]: () => owner(), [`GET ${PRICES}`]: () => priceAnswer([series(1, "5000", id(301), { newestPriceId: id(399), next: plan })]) };
  await mount();
  await press("Set prices for Domaine");
  await type("Bottle", "61");
  const slow = later(), shown = () => [...document.querySelectorAll("input")].filter((item) => !item.closest("[hidden]"));
  site.routes[`GET ${LIST}`] = () => slow.answer;
  await backToTab();
  expect(shown()).toEqual([]);
  expect(text()).toContain("Checking your access again. What you typed is kept.");
  await slow.give(refuse(503, "SETUP_UNAVAILABLE", "Try again in a moment."));
  expect(shown()).toEqual([]);
  site.routes[`GET ${LIST}`] = () => owner();
  await press("Check again");
  expect(shown()).not.toEqual([]);
  expect(field("Bottle").value).toBe("61");
});

it("shows no price in the list while access is checked, nor after the check failed", async () => {
  site.routes = { [`GET ${LIST}`]: () => owner() };
  await mount();
  const slow = later();
  site.routes[`GET ${LIST}`] = () => slow.answer;
  await backToTab();
  expect(text()).toContain("Village Rouge");
  expect(text()).not.toMatch(/USD/);
  expect(button("Set prices for Domaine")?.disabled).toBe(true);
  await slow.give(refuse(503, "SETUP_UNAVAILABLE", "Try again in a moment."));
  expect(text()).not.toMatch(/USD/);
  site.routes[`GET ${LIST}`] = () => owner();
  await press("Check again");
  expect(text()).toContain("USD 50.00");
});

it("hides margins as soon as more wines are asked for, and after that failed", async () => {
  site.routes = { [`GET ${LIST}`]: () => owner({ nextCursor: id(101), total: 2 }), [`GET ${MARGINS}`]: () => marginAnswer() };
  await mount();
  await press("Show margins");
  expect(text()).toContain(PROFIT);
  const slow = later();
  site.routes[`GET ${LIST}`] = () => slow.answer;
  await press("Show more wines");
  expect(text()).not.toContain(PROFIT);
  await slow.give(refuse(503, "SETUP_UNAVAILABLE", "x"));
  expect(text()).not.toContain(PROFIT);
});

it.each([[403, "HTTP_403", "Pilot access is not assigned."], [401, "HTTP_401", "Sign in again."]])("takes the whole list off the screen when margins answer %s for more than cost", async (status, code, message) => {
  site.routes = { [`GET ${LIST}`]: () => owner(), [`GET ${MARGINS}`]: () => refuse(status, code, message) };
  await mount();
  await press("Show margins");
  expect(text()).toContain(message);
  expect(text()).not.toMatch(/Village Rouge|USD|Margins couldn't/);
});
