import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { announcePilotSessionChange } from "@/lib/pilot/navigation-events";
import { ListClient } from "./list-client";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { businessId: id(1), venueId: id(2) };
const wine = (n: number, name = "Village Rouge") => ({ packageId: id(100 + n), producer: "Domaine Test", wine: name, vintageKind: "year", vintageYear: 2020, packageKind: "bottle", volumeMl: 750 });
const row = (n: number, name?: string, more = {}) => ({ ...wine(n, name), approvalId: id(200 + n), removedAt: null, replacedBy: null, replaces: null, ...more });
const series = (n: number, amountMinor: string, priceId = id(300 + n)) => ({ packageId: id(100 + n), serving: "bottle", pourMl: null, newestPriceId: priceId, next: null,
  current: { priceId, amountMinor, currency: "USD", taxBasis: "before_tax", from: "2026-12-01T12:00:00.000Z" } });
const priceAnswer = (prices: unknown[], more = {}) => ({ version: 1, ...scope, currency: "USD", timeZone: "Europe/Paris", canEdit: true, readAt: "2026-12-02T12:00:00.000Z", prices, ...more });
const page = (wines: unknown[], prices: unknown[] = [], more: { list?: object; prices?: object; canSeeMargin?: boolean } = {}) => ({
  accountId: id(90), businessName: "Synthetic Bistro", venueName: "Dining room", canSeeMargin: more.canSeeMargin ?? false,
  list: { version: 1, ...scope, view: "listed", canEdit: true, total: wines.length, wines, nextCursor: null, ...more.list }, prices: priceAnswer(prices, more.prices),
});

type Call = { method: string; path: string; params: URLSearchParams; body?: Record<string, unknown> };
type Answer = (call: Call) => unknown;
const calls: Call[] = [];
let routes: Record<string, Answer> = {};
const roots: Root[] = [];
const refuse = (status: number, code: string, message: string) => Response.json({ code, message }, { status });

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  calls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://localhost");
    const call = { method: init?.method ?? "GET", path: url.pathname, params: url.searchParams, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const answer = await routes[`${call.method} ${call.path}`]?.(call);
    return answer instanceof Response ? answer : answer === undefined ? Response.json({ message: "missing" }, { status: 500 }) : Response.json(answer);
  }));
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const settle = (ms = 0) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
async function mount(initialScope: typeof scope | undefined = scope) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(<ListClient initialScope={initialScope} />));
  await settle();
}
const text = () => document.body.textContent ?? "";
const button = (name: string) => [...document.querySelectorAll("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent)?.startsWith(name));
async function press(name: string) {
  const found = button(name);
  if (!found) throw new Error(`no button ${name}`);
  await act(async () => found.click());
  await settle();
}
const field = (label: string) => [...document.querySelectorAll("label")].find((item) => item.textContent?.startsWith(label))!.querySelector("input, select") as HTMLInputElement;
async function type(label: string, value: string) {
  const input = field(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
}
const posts = (path: string) => calls.filter((call) => call.method === "POST" && call.path === path).map((call) => call.body!);
const LIST = "/api/pilot/list", PRICES = "/api/pilot/list/prices";

describe("the wine list page", () => {
  it("shows prices, and says no price yet instead of zero", async () => {
    routes = { [`GET ${LIST}`]: () => page([row(1), row(2, "Village Blanc")], [series(1, "5000")]) };
    await mount();
    expect(text()).toContain("Bottle: USD 50.00 before tax");
    expect(text()).toContain("No price yet");
    expect(text()).not.toMatch(/\b0\.00\b/);
    expect(text()).not.toContain("margin");
  });

  it("says when the list is empty and when a search finds nothing", async () => {
    routes = { [`GET ${LIST}`]: () => page([]) };
    await mount();
    expect(text()).toContain("There are no wines on this list yet.");
    await type("Search the list", "zzz");
    await settle(300);
    expect(calls.at(-1)?.params.get("search")).toBe("zzz");
    expect(text()).toContain("No wine matches that search.");
  });

  it("gives a reader no write control and no cost", async () => {
    routes = { [`GET ${LIST}`]: () => page([row(1)], [], { list: { canEdit: false }, prices: { canEdit: false } }) };
    await mount();
    expect(document.querySelectorAll("button")).toHaveLength(0);
    expect(document.querySelectorAll("input[type=checkbox]")).toHaveLength(0);
  });

  it("explains a denied read, and offers another try when busy", async () => {
    routes = { [`GET ${LIST}`]: () => Response.json({ message: "Pilot access is not assigned." }, { status: 403 }) };
    await mount();
    expect(text()).toContain("Pilot access is not assigned.");
    expect(button("Try again")).toBeUndefined();
    routes = { [`GET ${LIST}`]: () => refuse(503, "SETUP_BUSY", "Busy for a moment.") };
    await act(async () => announcePilotSessionChange());
    await settle();
    expect(text()).toContain("Busy for a moment.");
    routes = { [`GET ${LIST}`]: () => page([row(1)]) };
    await press("Try again");
    expect(text()).toContain("Village Rouge");
  });

  it("holds prices until the venue has a currency", async () => {
    routes = { [`GET ${LIST}`]: () => page([row(1)], [], { prices: { currency: null } }) };
    await mount();
    expect(text()).toContain("Choose this venue's currency before you add prices.");
    expect(button("Set prices for")?.disabled).toBe(true);
  });

  it("asks which venue when the address names none", async () => {
    const capabilities = { receive: true, correct: true, service: true, count: true, collection: false };
    routes = { "GET /api/pilot/workspaces": () => ({ contexts: [{ kind: "business", tenantId: id(1), tenantName: "Synthetic Bistro", venueId: id(2), venueName: "Dining room", capabilities }] }) };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<ListClient />));
    await settle();
    expect(document.querySelector("a")?.getAttribute("href")).toBe(`/pilot/list?businessId=${id(1)}&venueId=${id(2)}`);
  });

  it("loads margins only when asked, and drops them when the list is read again", async () => {
    routes = {
      [`GET ${LIST}`]: () => page([row(1)], [series(1, "5000")], { canSeeMargin: true }),
      "GET /api/pilot/list/margins": () => ({ version: 1, ...scope, readAt: "2026-12-02T12:00:00.000Z", rows: [{ packageId: id(101), serving: "bottle", pourMl: null, priceMinor: "5000", currency: "USD", priceFrom: "2026-12-01T12:00:00.000Z",
        cost: { amountMinor: "1500", currency: "USD", receivedAt: "2026-11-20T12:00:00.000Z" }, margin: { state: "known", profitMinor: "3500", marginPercent: "70.0%", costPercent: "30.0%" } }] }),
    };
    await mount();
    expect(calls.some((call) => call.path.endsWith("/margins"))).toBe(false);
    await press("Show margins");
    expect(text()).toContain("USD 35.00, 70.0% of the price");
    expect(text()).toContain("Price from 1 Dec 2026. Latest recorded cost USD 15.00 per bottle, delivered 20 Nov 2026.");
    expect(text()).toContain("It is not what you earned on sales.");
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
    await settle();
    expect(text()).not.toContain("USD 35.00");
  });
});

describe("changing the list", () => {
  const done = (kind: string, n = 1, more = {}) => ({ version: 1, kind, ...scope, approvalId: id(200 + n), wine: wine(n), replayed: false, ...more });

  it("sends a removal only after confirming, and resends the same key after an unclear answer", async () => {
    let attempts = 0;
    routes = { [`GET ${LIST}`]: () => page([row(1)]), [`POST ${LIST}`]: () => (attempts += 1) === 1 ? refuse(503, "SETUP_UNAVAILABLE", "x") : done("remove") };
    await mount();
    await press("Remove Domaine Test");
    expect(text()).toContain("Bottles already here stay in stock under the old name.");
    expect(posts(LIST)).toHaveLength(0);
    await press("Remove from the list");
    expect(text()).toContain("nothing is saved twice");
    await press("Remove from the list");
    expect(posts(LIST)).toHaveLength(2);
    expect(posts(LIST)[0]).toEqual(posts(LIST)[1]);
    expect(posts(LIST)[0]).toMatchObject({ action: "remove", ...scope, approvalId: id(201) });
    expect(text()).toContain("Village Rouge is off the list. Its bottles stay in stock.");
    expect(sessionStorage.length).toBe(0);
  });

  it("shows why a wine in use can't be removed, and reloads when it changed", async () => {
    routes = { [`GET ${LIST}`]: () => page([row(1)]), [`POST ${LIST}`]: () => refuse(409, "LIST_TILL_ITEM", "A till item points to this wine.") };
    await mount();
    await press("Remove Domaine Test");
    await press("Remove from the list");
    expect(text()).toContain("A till item points to this wine.");
    routes[`POST ${LIST}`] = () => refuse(409, "LIST_CHANGED", "This wine changed on the list.");
    const before = calls.filter((call) => call.path === LIST && call.method === "GET").length;
    await press("Remove from the list");
    expect(document.querySelector("[role=alert]")?.textContent).toContain("This wine changed on the list.");
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(calls.filter((call) => call.path === LIST && call.method === "GET").length).toBe(before + 1);
  });

  it("puts a removed wine back from the Removed list", async () => {
    routes = {
      [`GET ${LIST}`]: (call) => call.params.get("view") === "removed" ? page([row(1, undefined, { removedAt: "2026-12-01T12:00:00.000Z", replacedBy: wine(2, "Village Blanc") })], [], { list: { view: "removed" } }) : page([]),
      [`POST ${LIST}`]: () => done("put_back"),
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
    routes = {
      [`GET ${LIST}`]: () => replaced ? page([row(2, "Village Rosé")]) : page([row(1)], [series(1, "5000")]),
      [`POST ${LIST}`]: () => { replaced = true; return done("replace", 2, { wine: wine(2, "Village Rosé"), replaced: wine(1), outcome: "added" }); },
      [`GET ${PRICES}`]: () => priceAnswer([]),
      [`POST ${PRICES}`]: () => ({ version: 1, kind: "set_prices", ...scope, currency: "USD", replayed: false, lines: [{ packageId: id(102), serving: "bottle", pourMl: null, priceId: id(400), outcome: "saved" }] }),
    };
    await mount();
    await press("Correct Domaine Test");
    await type("Wine", "Village Rosé");
    await press("Check the correction");
    expect(text()).toContain("Bottles already here stay in stock under the old name. New deliveries use the corrected wine.");
    expect(posts(LIST)).toHaveLength(0);
    await press("Replace");
    expect(posts(LIST)).toMatchObject([{ action: "replace", approvalId: id(201), wine: { producer: "Domaine Test", wine: "Village Rosé", vintageKind: "year", vintageYear: 2020, volumeMl: 750 } }]);
    expect(text()).toContain("These boxes hold the prices of the wine you replaced.");
    expect(field("Bottle").value).toBe("50.00");
    expect(posts(PRICES)).toHaveLength(0);
    await press("Review prices");
    await press("Save prices");
    expect(posts(PRICES)).toMatchObject([{ currency: "USD", lines: [{ approvalId: id(202), expectedPriceId: null, amountMinor: "5000", taxBasis: "before_tax" }] }]);
  });
});

describe("setting prices", () => {
  const saved = { version: 1, kind: "set_prices", ...scope, currency: "USD", replayed: false, lines: [] };

  it("reviews before and after for several wines, then saves them together", async () => {
    routes = { [`GET ${LIST}`]: () => page([row(1), row(2, "Village Blanc")], [series(1, "5000")]), [`POST ${PRICES}`]: () => saved };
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
    expect(text()).toContain("Now: USD 50.00 before tax");
    expect(text()).toContain("New: USD 52.50 before tax");
    expect(text()).toContain("Now: No price yet");
    expect(posts(PRICES)).toHaveLength(0);
    await press("Save prices");
    expect(posts(PRICES)[0]).toMatchObject({ ...scope, currency: "USD", lines: [{ approvalId: id(201), expectedPriceId: id(301), amountMinor: "5250" }, { approvalId: id(202), expectedPriceId: null, amountMinor: "4000" }] });
    expect(text()).toContain("Prices saved.");
  });

  it("shows the current price after a stale save, keeps the typing and needs a new review", async () => {
    let tries = 0;
    routes = {
      [`GET ${LIST}`]: () => page([row(1)], [series(1, "5000")]), [`GET ${PRICES}`]: () => priceAnswer([series(1, "5100", id(350))]),
      [`POST ${PRICES}`]: () => (tries += 1) === 1 ? refuse(409, "LIST_PRICE_STALE", "Someone changed a price after you opened it.") : saved,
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

  it("keeps the request key while the outcome is unknown", async () => {
    let tries = 0;
    routes = { [`GET ${LIST}`]: () => page([row(1)], [series(1, "5000")]), [`POST ${PRICES}`]: () => { if ((tries += 1) === 1) throw new TypeError("offline"); return saved; } };
    await mount();
    await press("Set prices for");
    await type("Bottle", "55");
    await press("Review prices");
    await press("Save prices");
    expect(text()).toContain("We couldn't confirm whether that was saved.");
    await press("Save prices");
    expect(posts(PRICES)[0]).toEqual(posts(PRICES)[1]);
  });

  it("adds a glass size and asks about tax when no price says", async () => {
    routes = { [`GET ${LIST}`]: () => page([row(1)]), [`POST ${PRICES}`]: () => saved };
    await mount();
    await press("Set prices for");
    await type("Another glass size", "150");
    await press("Add");
    await type("Glass 150 ml", "12");
    await press("Review prices");
    expect(text()).toContain("Say whether these prices include tax.");
    await type("Do these prices include tax?", "includes_tax");
    await press("Review prices");
    await press("Save prices");
    expect(posts(PRICES)[0]).toMatchObject({ lines: [{ serving: "glass", pourMl: 150, amountMinor: "1200", taxBasis: "includes_tax" }] });
  });
});
