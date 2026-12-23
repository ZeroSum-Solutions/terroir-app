import { act, createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { announcePilotSessionChange } from "@/lib/pilot/navigation-events";
import { ACCOUNT, backToTab, button, field, id, later, LIST, marginAnswer, MARGINS, mount, page, posts, press, priceAnswer, PRICES, reads, refuse, row, savedLines, scope, series, settle, site, text, type, unmountAll, wine } from "./list-page.test-helper";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

const UNCLEAR = "We couldn't confirm whether this was saved:";
const removed = (more = {}) => ({ version: 1, kind: "remove", accountId: ACCOUNT, ...scope, approvalId: id(201), wine: wine(1), replayed: false, ...more });
async function savePrice(amount = "55") {
  await press("Set prices for Domaine");
  await type("Bottle", amount);
  await press("Review prices");
  await press("Save prices");
}
const priced = () => page([row(1), row(2, "Village Blanc")], [series(1, "5000")]);

describe("a save without a clear answer", () => {
  const body = { lines: [{ approvalId: id(201), serving: "bottle", pourMl: null }] };
  const good = savedLines(body), line = good.lines[0];
  it.each<[string, () => unknown]>([
    ["no connection", () => { throw new TypeError("offline"); }],
    ["a failed server", () => refuse(503, "SETUP_UNAVAILABLE", "x")],
    ["a sign-in answer after sending", () => refuse(401, "HTTP_401", "Sign in again.")],
    ["a timeout", () => refuse(408, "HTTP_408", "x")],
    ["an empty answer", () => ({ ...good, lines: [] })],
    ["a line too many", () => ({ ...good, lines: [line, line] })],
    ["a line for another wine", () => ({ ...good, lines: [{ ...line, packageId: id(102) }] })],
    ["another venue's answer", () => ({ ...good, venueId: id(7) })],
    ["another account's answer", () => ({ ...good, accountId: id(91) })],
    ["another currency", () => ({ ...good, currency: "EUR" })],
    ["a list change's answer", () => removed()],
  ])("is kept after %s, and sent again exactly as it was", async (_, answer) => {
    site.routes = { [`GET ${LIST}`]: priced, [`POST ${PRICES}`]: answer };
    await mount();
    await savePrice();
    expect(text()).toContain(`${UNCLEAR} Prices for Domaine Test Village Rouge, 2020, 750 ml.`);
    expect(text()).not.toContain("Prices saved.");
    for (const name of ["Set prices for Domaine", "Correct Domaine", "Remove Domaine"]) expect(button(name)?.disabled).toBe(true);
    site.routes[`POST ${PRICES}`] = (call) => savedLines(call.body!, { replayed: true });
    await press("Send it again");
    expect(posts(PRICES)).toHaveLength(2);
    expect(posts(PRICES)[1]).toEqual(posts(PRICES)[0]);
    expect(text()).toContain("That was already saved the first time. The list below shows how it is now.");
    expect(text()).not.toContain(UNCLEAR);
    expect(sessionStorage.length).toBe(0);
  });

  it("is still there after leaving the page and coming back", async () => {
    site.routes = { [`GET ${LIST}`]: priced, [`POST ${LIST}`]: () => refuse(503, "SETUP_UNAVAILABLE", "x") };
    await mount();
    await press("Remove Domaine Test Village Rouge");
    await press("Remove from the list");
    await unmountAll();
    await mount();
    expect(text()).toContain(`${UNCLEAR} Remove Domaine Test Village Rouge, 2020, 750 ml.`);
    await press("Send it again");
    expect(text()).toContain("There is still no clear answer.");
    site.routes[`POST ${LIST}`] = () => removed();
    await press("Send it again");
    expect(new Set(posts(LIST).map((sent) => JSON.stringify(sent))).size).toBe(1);
    expect(text()).toContain("Village Rouge is off the list.");
  });

  it("is kept in memory when this browser refuses storage", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    site.routes = { [`GET ${LIST}`]: priced, [`POST ${PRICES}`]: () => refuse(503, "SETUP_UNAVAILABLE", "x") };
    await mount();
    await savePrice();
    site.routes[`POST ${PRICES}`] = (call) => savedLines(call.body!);
    await press("Send it again");
    expect(posts(PRICES)[1]).toEqual(posts(PRICES)[0]);
    expect(text()).toContain("Prices saved.");
  });

  it("stays through a new sign-in by the same person, and is gone for anyone else", async () => {
    site.routes = { [`GET ${LIST}`]: priced, [`POST ${PRICES}`]: () => refuse(401, "HTTP_401", "Sign in again.") };
    await mount();
    await savePrice();
    await act(async () => announcePilotSessionChange());
    await settle();
    expect(text()).toContain(UNCLEAR);
    site.routes[`GET ${LIST}`] = () => ({ ...priced(), accountId: id(91) });
    await act(async () => announcePilotSessionChange());
    await settle();
    expect(text()).toContain("Village Rouge");
    expect(text()).not.toContain(UNCLEAR);
    expect(sessionStorage.length).toBe(0);
  });

  /** A price save without an answer, sent again, whose second answer has not come yet. */
  async function sendingAgain() {
    site.routes = { [`GET ${LIST}`]: priced, [`POST ${PRICES}`]: () => refuse(503, "SETUP_UNAVAILABLE", "x") };
    await mount();
    await savePrice();
    const slow = later();
    site.routes[`POST ${PRICES}`] = () => slow.answer;
    await press("Send it again");
    return slow;
  }
  const paid = () => page([row(1)], [series(1, "5500", id(400))]);

  it("holds other changes while it is sent again, whatever is typed meanwhile, and then shows what was saved", async () => {
    const slow = await sendingAgain();
    await type("Search the list", " ");
    expect(text()).toContain(UNCLEAR);
    expect(button("Sending…")).toBeDefined();
    expect(button("Remove Domaine")?.disabled).toBe(true);
    site.routes[`GET ${LIST}`] = paid;
    await slow.give(savedLines(posts(PRICES)[1]));
    expect(text()).toContain("Prices saved.");
    expect(text()).toContain("USD 55.00");
    expect(text()).not.toContain(UNCLEAR);
  });

  it("is still held after leaving and coming back while it is sent again, and tells how it ended", async () => {
    for (const saved of [true, false]) {
      const slow = await sendingAgain(), sent = posts(PRICES).length;
      await unmountAll();
      await mount();
      expect(text()).toContain(UNCLEAR);
      expect(button("Remove Domaine")?.disabled).toBe(true);
      if (saved) site.routes[`GET ${LIST}`] = paid;
      await slow.give(saved ? savedLines(posts(PRICES)[sent - 1]) : refuse(503, "SETUP_UNAVAILABLE", "x"));
      await settle();
      expect(text().includes("Prices saved.")).toBe(saved);
      expect(text().includes("USD 55.00")).toBe(saved);
      expect(text().includes(UNCLEAR)).toBe(!saved);
      expect(button("Send it again")?.disabled ?? null).toBe(saved ? null : false);
      await unmountAll();
    }
  });

  it("ends with a refusal, but not when access was refused only the second time", async () => {
    site.routes = { [`GET ${LIST}`]: priced, [`POST ${PRICES}`]: () => refuse(503, "SETUP_UNAVAILABLE", "x") };
    await mount();
    await savePrice();
    site.routes[`POST ${PRICES}`] = () => refuse(403, "SETUP_NOT_OWNER", "Only the owner can change prices.");
    await press("Send it again");
    expect(text()).toContain("Only the owner can change prices.");
    expect(text()).toContain(UNCLEAR);
    site.routes[`POST ${PRICES}`] = () => refuse(409, "LIST_PRICE_STALE", "Someone changed a price.");
    await press("Send it again");
    expect(text()).toContain("Someone changed a price.");
    expect(text()).not.toContain(UNCLEAR);
    expect(button("Set prices for Domaine")?.disabled).toBe(false);
  });
});

describe("figures and access", () => {
  const withMargins = () => page([row(1)], [series(1, "5000")], { canSeeMargin: true });
  const PROFIT = "USD 35.00";

  it("hides margins as soon as access is checked again, before the answer comes", async () => {
    site.routes = { [`GET ${LIST}`]: withMargins, [`GET ${MARGINS}`]: () => marginAnswer() };
    await mount();
    await press("Show margins");
    expect(text()).toContain(PROFIT);
    const slow = later();
    site.routes[`GET ${LIST}`] = () => slow.answer;
    await backToTab();
    expect(text()).not.toContain(PROFIT);
    expect(text()).not.toContain("USD 15.00");
    await slow.give(refuse(403, "LIST_DENIED", "You don't have access to this venue's wine list."));
    expect(text()).toContain("You don't have access to this venue's wine list.");
    expect(text()).not.toMatch(/Village Rouge|USD/);
  });

  it("drops margins that were asked for before access was checked again", async () => {
    const slow = later();
    site.routes = { [`GET ${LIST}`]: withMargins, [`GET ${MARGINS}`]: () => slow.answer };
    await mount();
    await press("Show margins");
    await backToTab();
    await settle();
    await slow.give(marginAnswer());
    expect(text()).not.toContain(PROFIT);
  });

  it("shows no margin beside another price, or from another venue or person", async () => {
    site.routes = { [`GET ${LIST}`]: withMargins, [`GET ${MARGINS}`]: () => marginAnswer({}, { priceId: id(302) }) };
    await mount();
    await press("Show margins");
    expect(text()).toContain("Bottle: USD 50.00");
    expect(text()).not.toContain(PROFIT);
    for (const wrong of [{ venueId: id(7) }, { accountId: id(91) }]) {
      await unmountAll();
      site.routes[`GET ${MARGINS}`] = () => marginAnswer(wrong);
      await mount();
      await press("Show margins");
      expect(text()).toContain("Your access changed.");
      expect(text()).not.toMatch(/USD/);
    }
  });

  it("stops offering margins when cost access is refused, and says why they are missing", async () => {
    site.routes = { [`GET ${LIST}`]: withMargins, [`GET ${MARGINS}`]: () => refuse(403, "LIST_COST_DENIED", "You don't have access to cost at this venue.") };
    await mount();
    await press("Show margins");
    expect(text()).toContain("Margins couldn't be shown. You don't have access to cost at this venue.");
    expect(button("Show margins")).toBeUndefined();
    site.routes[`GET ${MARGINS}`] = () => refuse(409, "LIST_MARGIN_LIMIT", "This venue has more deliveries than margins can be worked out from here.");
    await backToTab();
    await settle();
    await press("Show margins");
    expect(text()).toContain("more deliveries than margins can be worked out from here");
  });

  it("takes everything off the screen when showing more is refused", async () => {
    site.routes = { [`GET ${LIST}`]: (call) => call.params.get("after") ? refuse(401, "HTTP_401", "Sign in again.") : page([row(1)], [series(1, "5000")], { list: { nextCursor: id(101) } }) };
    await mount();
    await press("Show more wines");
    expect(text()).toContain("Sign in again.");
    expect(text()).not.toContain("Village Rouge");
  });

  it("closes an open editor when access is lost behind it", async () => {
    site.routes = { [`GET ${LIST}`]: priced };
    await mount();
    await press("Set prices for Domaine");
    site.routes[`GET ${LIST}`] = () => refuse(403, "LIST_DENIED", "No access.");
    await backToTab();
    await settle();
    expect(text()).toBe("No access.Choose another venue");
  });

  it("refuses an answer for another venue than the one in the address", async () => {
    site.routes = { [`GET ${LIST}`]: () => { const other = priced(); return { ...other, list: { ...other.list, venueId: id(7) } }; } };
    await mount();
    expect(text()).toContain("Your access changed.");
    expect(text()).not.toContain("Village Rouge");
  });

  it("reads an address in capitals as the same venue", async () => {
    const upper = { businessId: "ABCDEF00-0000-4000-8000-000000000001", venueId: "ABCDEF00-0000-4000-8000-000000000002" };
    const lower = { businessId: upper.businessId.toLowerCase(), venueId: upper.venueId.toLowerCase() };
    site.routes = { [`GET ${LIST}`]: () => { const base = priced(); return { ...base, list: { ...base.list, ...lower }, prices: { ...base.prices, ...lower } }; } };
    await mount(upper);
    expect(text()).toContain("Village Rouge");
    expect(reads(LIST)[0].params.get("venueId")).toBe(lower.venueId);
  });
});

describe("answers in another order", () => {
  it("does not put a late price form over what the person opened since", async () => {
    const slow = later();
    site.routes = { [`GET ${LIST}`]: (call) => call.params.get("search") ? page([row(2, "Village Blanc")]) : priced(), [`GET ${PRICES}`]: () => slow.answer };
    await mount();
    await act(async () => document.querySelector<HTMLInputElement>("li input[type=checkbox]")!.click());
    await type("Search the list", "blanc");
    await settle(300);
    await press("Set prices for 1 wine");
    await press("Remove Domaine Test Village Blanc");
    await slow.give(priceAnswer([series(1, "5000")]));
    expect(document.querySelector("[role=dialog]")?.textContent).toContain("Remove Village Blanc?");
    expect(text()).not.toContain("Prices are in USD.");
  });

  it("shows no list under the wrong name when changing the view fails", async () => {
    site.routes = { [`GET ${LIST}`]: (call) => call.params.get("view") === "removed" ? refuse(503, "SETUP_BUSY", "Busy for a moment.") : priced() };
    await mount();
    await press("Removed");
    expect(text()).toContain("Busy for a moment.");
    expect(text()).not.toContain("Village Rouge");
    expect(button("Try again")).toBeDefined();
  });

  it("shows more of the search on screen, not of the one being typed, and offers no prices for removed wines", async () => {
    site.routes = { [`GET ${LIST}`]: (call) => page([row(call.params.get("after") ? 2 : 1)], [], { list: { nextCursor: call.params.get("after") ? null : id(101), view: call.params.get("view") } }) };
    await mount();
    await type("Search the list", "blanc");
    await press("Show more wines");
    expect(reads(LIST).at(-1)?.params.get("search")).toBeNull();
    await settle(300);
    await act(async () => document.querySelector<HTMLInputElement>("li input[type=checkbox]")!.click());
    expect(button("Set prices for 1 wine")).toBeDefined();
    await press("Removed");
    expect(button("Set prices for")).toBeUndefined();
  });

  it.each(["2026-12-02T12:00:00.000Z", "2026-12-02T12:00:00.000456Z"])("reads the list again when a planned price starts at %s", async (start) => {
    const next = { priceId: id(399), amountMinor: "6000", currency: "USD", taxBasis: "before_tax", from: start };
    site.routes = { [`GET ${LIST}`]: () => reads(LIST).length > 1 ? page([row(1)], [series(1, "6000", id(399))]) : page([row(1)], [series(1, "5000", id(301), { newestPriceId: id(399), next })]) };
    await mount();
    expect(text()).toContain("Bottle: USD 50.00");
    await settle(1100);
    expect(text()).toContain("Bottle: USD 60.00");
    expect(reads(LIST)).toHaveLength(2);
  });

  it("says a planned price started, and asks for a new review, when the save meets it", async () => {
    const next = { priceId: id(399), amountMinor: "6000", currency: "USD", taxBasis: "before_tax", from: "2027-12-02T12:00:00.000Z" };
    site.routes = { [`GET ${LIST}`]: () => page([row(1)], [series(1, "5000", id(301), { newestPriceId: id(399), next })]), [`GET ${PRICES}`]: () => priceAnswer([series(1, "6000", id(399))]),
      [`POST ${PRICES}`]: () => refuse(409, "LIST_PRICE_STALE", "Someone changed a price.") };
    await mount();
    await savePrice();
    expect(text()).toContain("A planned price has started. Now: USD 60.00 before tax");
    expect(field("Bottle").value).toBe("55");
    expect(button("Save prices")).toBeUndefined();
  });
});
