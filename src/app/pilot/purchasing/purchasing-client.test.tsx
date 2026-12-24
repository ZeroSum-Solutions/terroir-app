import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PurchasingRow } from "@/domains/analytics/market/history";
import { PurchasingClient } from "./purchasing-client";
import { BUSINESS, figures, id, NONE, OTHER_VENUE, point, row, VENUE, withheld } from "./purchasing.fixtures.test-helper";

vi.mock("motion/react", () => ({ motion: { button: function MockButton(props: Record<string, unknown>) {
  const { children, whileTap: _w, transition: _t, ...dom } = props;
  return createElement("button", dom, children as ReactNode);
} } }));

const MAIN = { businessId: BUSINESS, venueId: VENUE };
let root: Root, container: HTMLDivElement;
/** Every request waits here until a test answers it. It ignores the abort signal, like an answer already on its way. */
let requests: { url: string; answer: (status: number, body: unknown) => Promise<void> }[];

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(),
    removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  requests = [];
  vi.stubGlobal("fetch", vi.fn((url: string) => new Promise<Response>((resolve) => {
    requests.push({ url, answer: (status, body) => act(async () => { resolve(new Response(JSON.stringify(body), { status })); }) });
  })));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

const render = (scope: { businessId: string; venueId: string } | undefined = MAIN) => act(async () => root.render(<PurchasingClient initialScope={scope} />));
const last = () => requests[requests.length - 1];
async function show(rows: PurchasingRow[]) { await render(); await last().answer(200, figures(rows)); }
const button = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent?.startsWith(text));
const press = (text: string) => act(async () => button(text)!.click());
/** Pressed from the keyboard's place, so a test can see where that place goes. */
const pressFocused = (text: string) => { button(text)!.focus(); return press(text); };
const wines = () => [...container.querySelectorAll("h3")].map((item) => item.textContent);
const alert = () => container.querySelector("[role='alert']")?.textContent ?? null;
const period = () => container.querySelector("[role='group'][aria-label='Period'] [aria-pressed='true']")?.textContent;
const box = () => container.querySelector<HTMLInputElement>("input[type='search']");
const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box(), value);
  box()!.dispatchEvent(new Event("input", { bubbles: true }));
});

describe("PurchasingClient", () => {
  it("lists what ran out, then what is running down, with plain figures", async () => {
    await render();
    expect(container.querySelector("[role='status']")?.textContent).toBe("Adding up the last 28 days…");
    expect(last().url).toBe(`/api/pilot/purchasing?businessId=${BUSINESS}&venueId=${VENUE}&windowDays=28`);
    await last().answer(200, figures([row(1), row(2, { onHand: NONE, daysOfSupply: { state: "known", days: 0 } })]));
    expect(wines()).toEqual(["Wine 2", "Wine 1"]);
    expect([...container.querySelectorAll("h2")].map((item) => item.textContent)).toEqual(["None left (1)", "Running down (1)"]);
    const card = container.querySelector(`[data-package-id='${id(201)}']`)!;
    expect(card.textContent).toContain("Days leftAbout 12.5 days");
    expect(card.textContent).toContain("On hand1 sealed bottle, 500 ml open");
    expect(card.textContent).toContain("Poured in 28 days2,800 ml");
    expect(container.textContent).toContain("Main room, as of ");
  });

  it("has no cost words anywhere when the answer has no cost, and shows it when it has", async () => {
    await show([row(1)]);
    await press("Show details");
    expect(container.textContent).not.toMatch(/cost|price|currency|USD/i);
    await press("Refresh");
    await last().answer(200, figures([row(1, { cost: { state: "compared", latest: point("1650", 1), previous: point("1500", 2), changeMinor: "150", changePercent: "10.0" } })]));
    expect(container.textContent).toContain("Latest costUSD 16.50Up USD 1.50 (10.0%)");
    expect(container.textContent).toContain("USD 15.00 per package, delivered ");
  });

  it("opens the evidence from a real button that names the wine, one wine at a time", async () => {
    await show([row(1), row(2), row(3, { wineName: "Twin" }), row(4, { wineName: "Twin" })]);
    const names = [...container.querySelectorAll("li button")].map((item) => item.textContent);
    expect(names[0]).toBe("Show details for Producer Twin 2020 750 ml (000203)");
    expect(new Set(names).size).toBe(4);
    const toggle = [...container.querySelectorAll<HTMLButtonElement>("li button")].find((item) => item.textContent?.includes("Wine 1"))!;
    expect([toggle.tagName, toggle.type, toggle.getAttribute("aria-expanded"), toggle.hasAttribute("aria-controls")]).toEqual(["BUTTON", "button", "false", false]);
    toggle.focus();
    await act(async () => toggle.click());
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const detail = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(detail.getAttribute("aria-label")).toBe("Details for Producer Wine 1 2020 750 ml");
    expect(detail.textContent).toContain("Poured2,800 ml in 19 pours");
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>("li button")].find((item) => item.textContent?.includes("Wine 2"))!.click());
    expect(container.querySelectorAll("[aria-expanded='true']")).toHaveLength(1);
  });

  it("searches, closes a wine the search hides, and gives a way back from no match", async () => {
    await show([row(1), row(2, { wineName: "Zinfandel" })]);
    await press("Show details");
    await type("zinfandel");
    expect(wines()).toEqual(["Zinfandel"]);
    expect(container.textContent).toContain("Showing 1 of 2 wines");
    await type("nothing like it");
    expect(container.textContent).toContain("No wine matches this search.");
    await pressFocused("Clear search");
    expect(document.activeElement).toBe(box());
    expect(wines()).toEqual(["Wine 1", "Zinfandel"]);
    expect(container.querySelector("[aria-expanded='true']")).toBeNull();
  });

  it("reads again for another period, keeps the search and drops a late answer for the old one", async () => {
    await show([row(1), row(2)]);
    await type("wine 1");
    await press("90 days");
    const ninety = last();
    expect(ninety.url).toContain("windowDays=90");
    expect(wines()).toEqual([]);
    await press("7 days");
    await last().answer(200, figures([row(1, {}, 7), row(2, {}, 7)], { days: 7 }));
    await ninety.answer(200, figures([row(8, {}, 90)], { days: 90 }));
    expect([period(), wines(), box()?.value]).toEqual(["7 days", ["Wine 1"], "wine 1"]);
    expect(container.textContent).toContain("Poured in 7 days");
  });

  it("drops a late answer from the venue that was left, and starts its search clean", async () => {
    await show([row(1)]);
    await type("wine");
    await press("Refresh");
    const old = last();
    await render({ businessId: BUSINESS, venueId: OTHER_VENUE });
    await last().answer(200, figures([row(7)], { venueId: OTHER_VENUE }));
    await old.answer(200, figures([row(1)]));
    expect([wines(), box()?.value]).toEqual([["Wine 7"], ""]);
    expect(container.textContent).toContain("Other room");
  });

  it("hides the figures at once when the session changes, and forgets the last person's search", async () => {
    await show([row(1)]);
    await type("wine");
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    expect(wines()).toEqual([]);
    await last().answer(200, figures([row(1)], { actorUserId: id(77) }));
    expect(box()?.value).toBe("");
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await last().answer(401, { message: "Sign in required." });
    expect(container.textContent).toBe("Sign in to see purchasing. Sign in");
  });

  it("asks before the sign-in link, and leaves a ctrl click alone", async () => {
    await render();
    await last().answer(401, { message: "Sign in required." });
    const heard = vi.fn();
    const refuse = (event: Event) => { heard((event as CustomEvent).detail); event.preventDefault(); };
    window.addEventListener("terroir:workspace-navigation", refuse);
    try {
      const link = container.querySelector("a")!;
      const press = (init: MouseEventInit = {}) => { const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init }); link.dispatchEvent(event); return event; };
      expect(press({ ctrlKey: true }).defaultPrevented).toBe(false);
      expect(heard).not.toHaveBeenCalled();
      expect(press().defaultPrevented).toBe(true);
      expect(heard).toHaveBeenCalledExactlyOnceWith({ destination: "/pilot" });
    } finally { window.removeEventListener("terroir:workspace-navigation", refuse); }
  });

  it("never gives an all-clear when the read failed, and tries again", async () => {
    await render();
    await last().answer(503, { message: "x" });
    expect(alert()).toContain("nothing here says what is running low");
    expect(container.textContent).not.toMatch(/No wines to show|Showing/);
    await press("Try again");
    await last().answer(200, figures([row(1)]));
    expect([alert(), wines()]).toEqual([null, ["Wine 1"]]);
  });

  it("keeps the keyboard's place through a reload, a failed read and another try", async () => {
    await show([row(1)]);
    const refresh = button("Refresh")!;
    await pressFocused("Refresh");
    expect(document.activeElement).toBe(refresh);
    await last().answer(503, { message: "x" });
    expect([document.activeElement === refresh, refresh.textContent]).toEqual([true, "Try again"]);
    await press("Try again");
    expect(document.activeElement).toBe(refresh);
    await last().answer(200, withheld("too_much_history", "Too much history."));
    expect([document.activeElement === refresh, refresh.textContent]).toEqual([true, "Refresh"]);
  });

  it.each([
    ["Refresh", 401, { message: "Sign in required." }, "Sign in to see purchasing."],
    ["Refresh", 400, { message: "x" }, "This link doesn’t name a venue"],
    ["7 days", 403, { message: "Pilot access is not assigned." }, "doesn’t have access to this venue"],
    ["7 days", 409, { code: "pilot_context_required", contexts: [{ ...MAIN, businessName: "Business", venueName: "Main room" }] }, "Choose a venue."],
  ])("takes someone who pressed %s to the %i answer that replaces the controls", async (control, status, body, words) => {
    await show([row(1)]);
    await pressFocused(control);
    await last().answer(status, body);
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toContain(words);
  });

  it("does not take the keyboard's place when nobody pressed anything, or when they have moved on", async () => {
    await render();
    await last().answer(401, { message: "x" });
    expect(document.activeElement).toBe(document.body);
    await render({ businessId: BUSINESS, venueId: OTHER_VENUE });
    await last().answer(200, figures([row(7)], { venueId: OTHER_VENUE }));
    await pressFocused("Refresh");
    const elsewhere = document.body.appendChild(document.createElement("button"));
    elsewhere.focus();
    await last().answer(401, { message: "x" });
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it("draws the focus ring outside the period buttons, where the chosen one's own colour can't hide it", async () => {
    await render();
    const options = [...container.querySelectorAll("[role='group'][aria-label='Period'] button")];
    expect(options).toHaveLength(3);
    for (const option of options) expect(option.classList.contains("focus-ring") && !option.classList.contains("focus-ring-inset")).toBe(true);
  });

  it("sends a link with an empty id to the server instead of opening another venue", async () => {
    await render({ businessId: BUSINESS, venueId: "" });
    expect(last().url).toBe(`/api/pilot/purchasing?businessId=${BUSINESS}&venueId=&windowDays=28`);
    await last().answer(400, { message: "x" });
    expect(container.textContent).toContain("This link doesn’t name a venue Terroir can open.");
  });

  it("gives up on a read that never answers", async () => {
    vi.useFakeTimers();
    await render();
    await act(async () => { vi.advanceTimersByTime(44_000); });
    expect(alert() ?? "").not.toContain("can’t load right now");
    await act(async () => { vi.advanceTimersByTime(1_000); });
    expect(alert()).toContain("can’t load right now");
    await last().answer(200, figures([row(1)]));
    expect(wines()).toEqual([]);
  });

  it("keeps the period on screen when there is too much history, so a shorter one can be chosen", async () => {
    await render();
    await last().answer(200, withheld("too_much_history", "Too much history. A shorter period may work."));
    expect(alert()).toBe("Too much history. A shorter period may work.");
    expect(button("Try again")).toBeUndefined();
    await press("7 days");
    await last().answer(200, withheld("records_changed", "Records changed. Try again.", 7));
    expect(button("Try again")).toBeDefined();
  });

  it("says when stock is not known for every wine and when the venue is too new", async () => {
    await show([row(1, { onHand: { state: "unknown" }, averageDaily: null, daysOfSupply: { state: "not_enough_history" } })]);
    expect(alert()).toContain("Stock can’t be confirmed for any wine here");
    expect(container.textContent).toContain("Days left needs at least 14 days of history. The first delivery here was ");
    expect(container.textContent).toContain("On handNot known");
  });

  it("explains an empty venue, no access, changed access and a broken link", async () => {
    await render();
    await last().answer(200, figures([], { historyStart: null }));
    expect(container.textContent).toContain("No wines to show yet");
    await press("Refresh");
    await last().answer(403, { message: "Venue access changed. Open purchasing again." });
    expect(alert()).toContain("Venue access changed.");
    await press("Try again");
    await last().answer(400, { message: "x" });
    expect(container.textContent).toContain("Choose a venue from the menu.");
    await render({ businessId: BUSINESS, venueId: OTHER_VENUE });
    await last().answer(403, { message: "Pilot access is not assigned." });
    expect(container.textContent).toContain("doesn’t have access to this venue");
  });

  it("offers the venues as links when none is chosen", async () => {
    await act(async () => root.render(<PurchasingClient />));
    expect(last().url).toBe("/api/pilot/purchasing?windowDays=28");
    await last().answer(409, { code: "pilot_context_required", message: "x", contexts: [{ ...MAIN, businessName: "Business", venueName: "Main room" }] });
    const link = container.querySelector("nav[aria-label='Choose a venue'] a");
    expect([link?.textContent, link?.getAttribute("href")]).toEqual(["Business: Main room", `/pilot/purchasing?businessId=${BUSINESS}&venueId=${VENUE}`]);
  });

  it("lays out for a phone first: every control is 44 px and columns widen only with the list", async () => {
    await show([row(1, { cost: { state: "no_cost" } })]);
    await press("Show details");
    for (const control of container.querySelectorAll("button, a, input")) expect(control.className, control.textContent ?? "").toContain("min-h-11");
    for (const list of container.querySelectorAll("dl")) {
      const base = list.className.split(" ").filter((name) => name.startsWith("grid-cols-"));
      expect(base.every((name) => name === "grid-cols-2")).toBe(true);
      expect(list.className).toMatch(/@\dxl:grid-cols-/);
    }
    expect(container.innerHTML).not.toMatch(/whitespace-nowrap|min-w-\[/);
  });
});
