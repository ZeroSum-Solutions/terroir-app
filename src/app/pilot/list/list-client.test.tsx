import { act, createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { announcePilotSessionChange } from "@/lib/pilot/navigation-events";
import { ACCOUNT, backToTab, button, calls, field, id, LIST, marginAnswer, MARGINS, mount, page, posts, press, priceAnswer, PRICES, reads, refuse, row, savedLines, scope, series, settle, site, text, type, wine, type Call } from "./list-page.test-helper";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

describe("the wine list page", () => {
  it("shows prices, and says no price yet instead of zero", async () => {
    site.routes = { [`GET ${LIST}`]: () => page([row(1), row(2, "Village Blanc")], [series(1, "5000")]) };
    await mount();
    expect(text()).toContain("Bottle: USD 50.00 before tax");
    expect(text()).toContain("No price yet");
    expect(text()).not.toMatch(/\b0\.00\b/);
    expect(text()).not.toContain("margin");
  });

  it("says when the list is empty and when a search finds nothing", async () => {
    site.routes = { [`GET ${LIST}`]: () => page([]) };
    await mount();
    expect(text()).toContain("There are no wines on this list yet.");
    expect([...document.querySelectorAll("a")].find((item) => item.textContent === "Add wines")?.getAttribute("href")).toBe(`/pilot/setup?businessId=${scope.businessId}&venueId=${scope.venueId}`);
    await type("Search the list", "zzz");
    await settle(300);
    expect(calls.at(-1)?.params.get("search")).toBe("zzz");
    expect(text()).toContain("No wine matches that search.");
  });

  it("gives a reader no write control and no cost", async () => {
    site.routes = { [`GET ${LIST}`]: () => page([row(1)], [], { list: { canEdit: false }, prices: { canEdit: false } }) };
    await mount();
    expect(document.querySelectorAll("button")).toHaveLength(0);
    expect(document.querySelectorAll("input[type=checkbox]")).toHaveLength(0);
  });

  it("explains a denied read, and offers another try when busy", async () => {
    site.routes = { [`GET ${LIST}`]: () => Response.json({ message: "Pilot access is not assigned." }, { status: 403 }) };
    await mount();
    expect(text()).toContain("Pilot access is not assigned.");
    expect(button("Try again")).toBeUndefined();
    site.routes = { [`GET ${LIST}`]: () => refuse(503, "SETUP_BUSY", "Busy for a moment.") };
    await act(async () => announcePilotSessionChange());
    await settle();
    expect(text()).toContain("Busy for a moment.");
    site.routes = { [`GET ${LIST}`]: () => page([row(1)]) };
    await press("Try again");
    expect(text()).toContain("Village Rouge");
  });

  it("holds prices until the venue has a currency", async () => {
    site.routes = { [`GET ${LIST}`]: () => page([row(1)], [], { prices: { currency: null } }) };
    await mount();
    expect(text()).toContain("Choose this venue's currency before you add prices.");
    expect([...document.querySelectorAll("a")].find((link) => link.textContent === "Open venue settings")?.getAttribute("href")).toBe(`/pilot/setup/venue?${new URLSearchParams(scope)}`);
    expect(button("Set prices for")?.disabled).toBe(true);
  });

  it("asks which venue when the address names none", async () => {
    const capabilities = { receive: true, correct: true, service: true, count: true, collection: false };
    site.routes = { "GET /api/pilot/workspaces": () => ({ contexts: [{ kind: "business", tenantId: id(1), tenantName: "Synthetic Bistro", venueId: id(2), venueName: "Dining room", capabilities }] }) };
    await mount(null);
    expect(document.querySelector("a")?.getAttribute("href")).toBe(`/pilot/list?businessId=${id(1)}&venueId=${id(2)}`);
  });

  it("refuses a broken venue link instead of offering or opening another venue", async () => {
    await mount({ businessId: scope.businessId, venueId: "" });
    await mount({ businessId: "not-an-id", venueId: scope.venueId });
    expect(document.querySelectorAll("body > div")).toHaveLength(2);
    expect(text().match(/This link doesn’t name a venue Terroir can open/g)).toHaveLength(2);
    expect(calls).toEqual([]);
  });

  it("loads margins only when asked, and drops them when the list is read again", async () => {
    site.routes = {
      [`GET ${LIST}`]: () => page([row(1)], [series(1, "5000")], { canSeeMargin: true }),
      [`GET ${MARGINS}`]: () => marginAnswer(),
    };
    await mount();
    expect(calls.some((call) => call.path.endsWith("/margins"))).toBe(false);
    await press("Show margins");
    expect(text()).toContain("USD 35.00, 70.0% of the price");
    expect(text()).toContain("Price from 1 Dec 2026. Latest recorded cost USD 15.00 per bottle, delivered 20 Nov 2026.");
    expect(text()).toContain("It is not what you earned on sales. Margins assume the recorded cost is before tax.");
    await backToTab();
    await settle();
    expect(text()).not.toContain("USD 35.00");
  });
});

describe("changing the list", () => {
  const done = (kind: string, n = 1, more = {}) => ({ version: 1, kind, accountId: ACCOUNT, ...scope, approvalId: id(200 + n), wine: wine(n), replayed: false, ...more });

  it("sends a removal only after confirming", async () => {
    site.routes = { [`GET ${LIST}`]: () => page([row(1)]), [`POST ${LIST}`]: () => done("remove") };
    await mount();
    await press("Remove Domaine Test");
    expect(text()).toContain("Bottles already here stay in stock under the old name.");
    expect(posts(LIST)).toHaveLength(0);
    await press("Remove from the list");
    expect(posts(LIST)).toEqual([{ action: "remove", requestKey: expect.any(String), accountId: ACCOUNT, ...scope, approvalId: id(201) }]);
    expect(text()).toContain("Village Rouge is off the list. Its bottles stay in stock.");
    expect(sessionStorage.length).toBe(0);
  });

  it("shows why a wine in use can't be removed, and reloads when it changed", async () => {
    site.routes = { [`GET ${LIST}`]: () => page([row(1)]), [`POST ${LIST}`]: () => refuse(409, "LIST_TILL_ITEM", "A till item points to this wine.") };
    await mount();
    await press("Remove Domaine Test");
    await press("Remove from the list");
    expect(text()).toContain("A till item points to this wine.");
    site.routes[`POST ${LIST}`] = () => refuse(409, "LIST_CHANGED", "This wine changed on the list.");
    const before = calls.filter((call) => call.path === LIST && call.method === "GET").length;
    await press("Remove from the list");
    expect(document.querySelector("[role=alert]")?.textContent).toContain("This wine changed on the list.");
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(calls.filter((call) => call.path === LIST && call.method === "GET").length).toBe(before + 1);
  });

  it("puts a removed wine back from the Removed list", async () => {
    site.routes = {
      [`GET ${LIST}`]: (call) => call.params.get("view") === "removed" ? page([row(1, undefined, { removedAt: "2026-12-01T12:00:00.000Z", replacedBy: wine(2, "Village Blanc") })], [], { list: { view: "removed" } }) : page([]),
      [`POST ${LIST}`]: () => done("put_back", 1, { approvalId: id(209) }),
    };
    await mount();
    await press("Removed");
    expect(text()).toContain("Removed 1 Dec 2026. Replaced by Domaine Test Village Blanc");
    await press("Put back Domaine Test");
    await press("Put back on the list");
    expect(posts(LIST)).toMatchObject([{ action: "put_back", approvalId: id(201) }]);
    expect(text()).toContain("Village Rouge is back on the list.");
  });

  it("replaces a wine, then offers the old price without saving it", async () => {
    let replaced = false;
    site.routes = {
      [`GET ${LIST}`]: (call) => replaced ? page([row(2, "Village Rosé")]) : call.params.get("search") ? page([], [], { list: { view: call.params.get("view") } }) : page([row(1)], [series(1, "5000")]),
      [`POST ${LIST}`]: () => { replaced = true; return done("replace", 2, { wine: wine(2, "Village Rosé"), replaced: wine(1), outcome: "added" }); },
      [`GET ${PRICES}`]: () => priceAnswer([series(1, "5000")]),
      [`POST ${PRICES}`]: (call) => savedLines(call.body!),
    };
    await mount();
    await press("Correct Domaine Test");
    await type("Wine", "Village Rosé");
    await press("Check the correction");
    expect(text()).toContain("Bottles already here stay in stock under the old name. New deliveries use the corrected wine.");
    expect(posts(LIST)).toHaveLength(0);
    await press("Replace");
    expect(posts(LIST)).toMatchObject([{ action: "replace", approvalId: id(201), wine: { producer: "Domaine Test", wine: "Village Rosé", vintageKind: "year", vintageYear: 2020, volumeMl: 750 }, target: { state: "new" } }]);
    expect(text()).toContain("These boxes hold the prices of the wine you replaced.");
    expect(field("Bottle").value).toBe("50.00");
    expect(posts(PRICES)).toHaveLength(0);
    await press("Review prices");
    await press("Save prices");
    expect(posts(PRICES)).toMatchObject([{ currency: "USD", lines: [{ approvalId: id(202), expectedPriceId: null, amountMinor: "5000", taxBasis: "before_tax" }] }]);
  });
});

describe("the old price offered after a correction", () => {
  async function corrected(prices: () => unknown) {
    let replaced = false;
    site.routes = { [`GET ${PRICES}`]: prices, [`POST ${LIST}`]: () => { replaced = true; return { version: 1, kind: "replace", accountId: ACCOUNT, ...scope, approvalId: id(202), replayed: false, wine: wine(2, "Village Rosé"), replaced: wine(1), outcome: "added" }; },
      [`GET ${LIST}`]: (call) => replaced ? page([row(2, "Village Rosé")]) : call.params.get("search") ? page([], [], { list: { view: call.params.get("view") } }) : page([row(1)], [series(1, "5000")]) };
    await mount();
    await press("Correct Domaine Test");
    await type("Wine", "Village Rosé");
    await press("Check the correction");
    await press("Replace");
    expect(text()).toContain("Replaced.");
  }

  it("is the one read after the correction, not the one the page still had", async () => {
    await corrected(() => priceAnswer([series(1, "5600", id(302))]));
    expect(field("Bottle").value).toBe("56.00");
    expect(reads(PRICES).map((call) => [call.params.get("offList"), call.params.get("packageIds")])).toEqual([["yes", `${id(101)},${id(102)}`]]);
  });

  it.each<[string, () => unknown]>([["could not be read", () => refuse(503, "SETUP_UNAVAILABLE", "x")], ["is not in the answer", () => priceAnswer([])]])("is not offered when it %s", async (_, prices) => {
    await corrected(prices);
    expect(button("Review prices")).toBeUndefined();
    expect(text()).not.toContain("50.00");
  });
});

describe("correcting a wine", () => {
  const done = (more = {}) => ({ version: 1, kind: "replace", accountId: ACCOUNT, ...scope, approvalId: id(209), wine: wine(2, "Village Rosé"), replaced: wine(1), outcome: "listed_again", replayed: false, ...more });
  const target = (where: string | null) => (call: Call) => !call.params.get("search") ? page([row(1)]) : page(call.params.get("view") === where ? [row(2, "village ROSÉ")] : [], [], { list: { view: call.params.get("view") } });
  async function correct(name: string) {
    await mount();
    await press("Correct Domaine Test");
    await type("Wine", name);
    await press("Check the correction");
  }

  it("says that the corrected wine was removed earlier, and sends what was said", async () => {
    site.routes = { [`GET ${LIST}`]: target("removed"), [`POST ${LIST}`]: () => done() };
    await correct("Village Rosé");
    expect(text()).toContain("The corrected wine was removed from this list earlier. It is put back, with its own last prices.");
    await press("Replace");
    expect(posts(LIST)).toMatchObject([{ target: { state: "removed", approvalId: id(202) } }]);
  });

  it("says that the corrected wine is already listed, and checks again when that changed", async () => {
    site.routes = { [`GET ${LIST}`]: target("listed"), [`POST ${LIST}`]: () => refuse(409, "LIST_TARGET_CHANGED", "The corrected wine was added or removed.") };
    await correct("Village Rosé");
    expect(text()).toContain("already on the list, so only that one stays");
    await press("Replace");
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(text()).toContain("The corrected wine was added or removed.");
    expect(field("Wine").value).toBe("Village Rosé");
    site.routes[`GET ${LIST}`] = target(null);
    await press("Check the correction");
    await press("Replace");
    expect(posts(LIST).map((body) => (body.target as { state: string }).state)).toEqual(["listed", "new"]);
  });

  it("settles a correction the database answered with a wine listed meanwhile, and holds nothing back", async () => {
    site.routes = { [`GET ${LIST}`]: target(null), [`POST ${LIST}`]: () => ({ ...done(), outcome: "already_listed" }), [`GET ${PRICES}`]: () => priceAnswer([]) };
    await correct("Village Rosé");
    await press("Replace");
    expect(text()).toContain("Replaced. Domaine Test Village Rosé is on the list.");
    expect(text()).not.toContain("We couldn't confirm");
    expect(sessionStorage.length).toBe(0);
    expect(button("Set prices for Domaine")?.disabled).toBe(false);
  });

  it("refuses the same wine here, and corrects only bottles", async () => {
    site.routes = { [`GET ${LIST}`]: () => page([row(1), row(2, "House Cider", { packageKind: "keg", volumeMl: 20000 })]) };
    await correct("  village  ROUGE");
    expect(text()).toContain("That is the same wine.");
    expect(reads(LIST)).toHaveLength(1);
    await press("Cancel");
    expect(button("Correct Domaine Test Village")).toBeDefined();
    expect(button("Correct Domaine Test House Cider")).toBeUndefined();
    expect(text()).toContain("20 L keg");
  });
});

describe("setting prices", () => {
  it("reviews before and after for several wines, then saves them together", async () => {
    site.routes = { [`GET ${LIST}`]: () => page([row(1), row(2, "Village Blanc")], [series(1, "5000")]), [`POST ${PRICES}`]: (call) => savedLines(call.body!) };
    await mount();
    for (const box of document.querySelectorAll<HTMLInputElement>("li input[type=checkbox]")) await act(async () => box.click());
    await press("Set prices for 2 wines");
    const [first, second] = [...document.querySelectorAll("fieldset")].map((item) => item.querySelector("input")!);
    const put = (input: HTMLInputElement, value: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await put(first, "0");
    await press("Review prices");
    expect(text()).toContain("A price can't be zero.");
    await put(first, "52,50");
    await put(second, "40");
    await press("Review prices");
    expect(text()).toContain("Say whether this price includes tax.");
    const tax = [...document.querySelectorAll("fieldset")][1].querySelector("select")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(tax, "includes_tax"); tax.dispatchEvent(new Event("change", { bubbles: true })); });
    await press("Review prices");
    expect(text()).toContain("Now: USD 50.00 before tax");
    expect(text()).toContain("New: USD 52.50 before tax");
    expect(text()).toContain("Now: No price yet");
    expect(posts(PRICES)).toHaveLength(0);
    await press("Save prices");
    expect(posts(PRICES)[0]).toMatchObject({ ...scope, currency: "USD", lines: [{ approvalId: id(201), expectedPriceId: id(301), expectedCurrentPriceId: id(301), amountMinor: "5250", taxBasis: "before_tax" }, { approvalId: id(202), expectedPriceId: null, expectedCurrentPriceId: null, amountMinor: "4000", taxBasis: "includes_tax" }] });
    expect(text()).toContain("Prices saved.");
  });

  it("shows the current price after a stale save, keeps the typing and needs a new review", async () => {
    let tries = 0;
    site.routes = {
      [`GET ${LIST}`]: () => page([row(1)], [series(1, "5000")]), [`GET ${PRICES}`]: () => priceAnswer([series(1, "5100", id(350))]),
      [`POST ${PRICES}`]: (call) => (tries += 1) === 1 ? refuse(409, "LIST_PRICE_STALE", "Someone changed a price after you opened it.") : savedLines(call.body!),
    };
    await mount();
    await press("Set prices for");
    await type("Bottle", "55");
    await press("Review prices");
    await press("Save prices");
    expect(text()).toContain("Changed by someone else. Now: USD 51.00");
    expect(field("Bottle").value).toBe("55");
    expect(button("Save prices")).toBeUndefined();
    await press("Review prices");
    await press("Save prices");
    const [first, second] = posts(PRICES) as { requestKey: string; lines: { expectedPriceId: string }[] }[];
    expect([first.lines[0].expectedPriceId, second.lines[0].expectedPriceId]).toEqual([id(301), id(350)]);
    expect(second.requestKey).not.toBe(first.requestKey);
  });

  it("adds a glass size and asks about tax when no price says", async () => {
    site.routes = { [`GET ${LIST}`]: () => page([row(1)]), [`POST ${PRICES}`]: (call) => savedLines(call.body!) };
    await mount();
    await press("Set prices for");
    await type("Another glass size", "150");
    await press("Add");
    await type("Glass 150 ml", "12");
    await press("Review prices");
    expect(text()).toContain("Say whether this price includes tax.");
    await type("Tax on Glass 150 ml", "includes_tax");
    await press("Review prices");
    await press("Save prices");
    expect(posts(PRICES)[0]).toMatchObject({ lines: [{ serving: "glass", pourMl: 150, amountMinor: "1200", taxBasis: "includes_tax" }] });
  });

  const planned = { priceId: id(399), amountMinor: "6000", currency: "USD", taxBasis: "includes_tax", from: "2027-01-01T11:00:00.000Z" };

  it("names the planned change it replaces and says its tax, before and after", async () => {
    site.routes = { [`GET ${LIST}`]: () => page([row(1)], [series(1, "5000", id(301), { newestPriceId: id(399), next: planned })]), [`POST ${PRICES}`]: (call) => savedLines(call.body!) };
    await mount();
    expect(text()).toContain("Planned: Bottle USD 60.00 tax included from 1 Jan 2027");
    await press("Set prices for");
    expect(text()).toContain("Cancel the planned change: USD 60.00 tax included from 1 Jan 2027");
    await type("Bottle", "70");
    await act(async () => field("Start later").click());
    await type("Starts at", "2027-10-31T02:30");
    await press("Review prices");
    expect(text()).toContain("this hour happens twice");
    await type("Starts at", "2027-02-01T18:00");
    await press("Review prices");
    expect(text()).toMatch(/The change planned for 1 Jan 2027.{0,12}, USD 60\.00 tax included, is replaced by this one\./);
    await press("Back");
    await type("Starts at", "2026-12-20T18:00");
    await press("Review prices");
    expect(text()).toMatch(/The change planned for 1 Jan 2027.{0,12}, USD 60\.00 tax included, is replaced by this one\./);
    await press("Save prices");
    expect(posts(PRICES)).toMatchObject([{ timeZone: "Europe/Paris", lines: [{ expectedPriceId: id(399), expectedCurrentPriceId: id(301), startsAt: "2026-12-20T18:00" }] }]);
    expect(text()).toContain("The new prices start at the time you chose.");
  });

  it("keeps the wines, currency and time zone it was opened with when the page behind it is read again", async () => {
    site.routes = { [`GET ${LIST}`]: () => page([row(1)], [series(1, "5000")]), [`POST ${PRICES}`]: () => refuse(409, "LIST_CURRENCY_CHANGED", "This venue's currency changed.") };
    await mount();
    await press("Set prices for");
    await type("Bottle", "55");
    site.routes[`GET ${LIST}`] = () => page([row(2, "Village Blanc")], [], { prices: { currency: null, timeZone: null } });
    await backToTab();
    await settle();
    expect(field("Bottle").value).toBe("55");
    expect(text()).toContain("Prices are in USD.");
    await press("Review prices");
    expect(text()).toContain("New: USD 55.00 before tax");
    await press("Save prices");
    expect(posts(PRICES)).toMatchObject([{ currency: "USD", timeZone: "Europe/Paris", lines: [{ approvalId: id(201) }] }]);
    // The refused review is gone, and the page says why.
    expect(text()).toContain("This venue's currency changed.");
    expect(text()).toContain("Choose this venue's currency before you add prices.");
    expect(button("Save prices")).toBeUndefined();
  });
});
