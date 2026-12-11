import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { id, scope, bottle } from "@/domains/custody/fixtures.test-helper";
import { historyFixture } from "@/domains/custody/bottle-history.test-helper";
import type { HistoricalBottlePage, HistoricalBottleSummary } from "@/domains/custody/bottle-history-catalog";
import { HistoricalBottleBrowser } from "./historical-bottle-browser";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency,
      animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});
let root: Root, container: HTMLDivElement;
const summary = (bottleId = bottle.bottleId, overrides: Partial<HistoricalBottleSummary> = {}): HistoricalBottleSummary => ({
  bottleId, lotId: id(14), custodyLocationId: id(15), status: "closed", retired: false,
  identity: { wineId: bottle.wineId, packageId: id(16), producerName: "Producer", wineName: "Repeated wine name", vintageKind: "year", vintageYear: 2021, volumeMl: 750 }, ...overrides,
});
const page = (overrides: Partial<HistoricalBottlePage> = {}): HistoricalBottlePage => ({
  version: 1, actorUserId: id(90), scope, after: null, bottles: [summary()], nextAfter: null,
  observation: { startedAt: "2026-10-16T12:00:00.000Z", completedAt: "2026-10-16T12:00:01.000Z", consistency: "multiquery" }, ...overrides,
});
function historyFor(bottleId: string, retired = false) {
  const history = historyFixture();
  return { ...history, retired, bottle: { ...history.bottle, bottleId, status: "closed", remainingMl: 0 },
    events: history.events.map(event => ({ ...event, bottleId, before: { ...event.before, bottleId }, after: { ...event.after, bottleId } })) };
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  localStorage.clear(); container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function button(text: string) { const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(row => row.textContent?.trim() === text); if (!found) throw new Error(`Missing button ${text}`); return found; }
async function click(text: string) { await act(async () => button(text).click()); }
async function mount() { await act(async () => root.render(<HistoricalBottleBrowser actorUserId={id(90)} scope={scope} />)); await click("Browse bottle history"); }
const catalogPath = "/api/pilot/physical/history/bottles";

describe("read-only historical bottle discovery", () => {
  it.each(["Next bottle page", "Previous bottle page", "Refresh bottle list"])("preserves explicit keyboard focus on %s during and after loading without retaining the old private page", async action => {
    const first = Array.from({ length: 50 }, (_, index) => summary(id(100 + index)));
    const firstPage = page({ bottles: first, nextAfter: first[49].bottleId });
    const secondPage = page({ after: first[49].bottleId, bottles: [summary(id(150))] });
    let finish!: (response: Response) => void;
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(firstPage));
    if (action === "Previous bottle page") fetch.mockResolvedValueOnce(Response.json(secondPage));
    fetch.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
    vi.stubGlobal("fetch", fetch); await mount();
    if (action === "Previous bottle page") await click("Next bottle page");
    const target = button(action); target.focus(); expect(document.activeElement).toBe(target);
    await click(action);
    expect(container.contains(target)).toBe(true);
    expect(document.activeElement).toBe(target); expect(target.disabled).toBe(false);
    expect(target.getAttribute("aria-disabled")).toBe("true");
    expect(container.querySelector('[aria-label="Bottles available for history"]')).toBeNull();
    const requests = fetch.mock.calls.length;
    await click(action); expect(fetch.mock.calls).toHaveLength(requests);
    await act(async () => finish(Response.json(action === "Next bottle page" ? secondPage : firstPage)));
    expect(document.activeElement).toBe(target); expect(button(action)).toBe(target);
    expect(target.getAttribute("aria-disabled")).toBe(action === "Refresh bottle list" ? "false" : "true");
  });
  it("keeps each inspect button's visible label in its accessible name without claiming toggle semantics", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(page()))); await mount();
    const inspect = button(`Inspect bottle history · ${bottle.bottleId.slice(-8)}`);
    expect(inspect.getAttribute("aria-label")).toContain(inspect.textContent!.trim());
    expect(inspect.getAttribute("aria-label")).toContain(bottle.bottleId);
    expect(inspect.hasAttribute("aria-pressed")).toBe(false);
  });
  it("discovers repeated-name closed and retired bottles from a fresh session and reads their exact history without storage or writes", async () => {
    const retired = summary(id(80), { status: "open", retired: true });
    const fetch = vi.fn(async (url: string, _init?: RequestInit) => url.startsWith(catalogPath) ? Response.json(page({ bottles: [summary(), retired] }))
      : Response.json(historyFor(new URL(url, "http://localhost").searchParams.get("bottleId")!, url.includes(id(80)))));
    vi.stubGlobal("fetch", fetch); const storageWrite = vi.spyOn(Storage.prototype, "setItem");
    await mount();
    expect(container.querySelectorAll('ul[aria-label="Bottles available for history"] > li')).toHaveLength(2);
    expect(container.textContent).toContain("closed"); expect(container.textContent).toContain("open · retired");
    expect(container.textContent).toContain(id(15)); expect(container.textContent).toContain(id(16));
    await click(`Inspect bottle history · ${bottle.bottleId.slice(-8)}`);
    expect(container.textContent).toContain("History browsing is read-only");
    expect(container.querySelector('[aria-label="Exact bottle event history"]')?.textContent).toContain(bottle.bottleId);
    await click(`Inspect bottle history · ${retired.bottleId.slice(-8)}`);
    expect(container.querySelector('[aria-label="Exact bottle event history"]')?.textContent).toContain(retired.bottleId);
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    expect([...container.querySelectorAll("button")].some(row => row.textContent?.includes("undo"))).toBe(false);
    expect(storageWrite).not.toHaveBeenCalled(); expect(localStorage.length).toBe(0);
    expect(fetch.mock.calls.every(([, init]) => !init || !(init as RequestInit).method || (init as RequestInit).method === "GET")).toBe(true);
  });
  it("pages by the exact cursor, clears the opened history and returns to earlier identities", async () => {
    const first = Array.from({ length: 50 }, (_, index) => summary(id(100 + index)));
    const final = summary(id(150));
    const fetch = vi.fn(async (url: string) => url.startsWith(catalogPath)
      ? Response.json(url.includes("&after=") ? page({ after: first[49].bottleId, bottles: [final] }) : page({ bottles: first, nextAfter: first[49].bottleId }))
      : Response.json(historyFor(first[0].bottleId)));
    vi.stubGlobal("fetch", fetch); await mount();
    expect(button("Previous bottle page").getAttribute("aria-disabled")).toBe("true");
    await click(`Inspect bottle history · ${first[0].bottleId.slice(-8)}`);
    await click("Next bottle page");
    expect(container.querySelector('[aria-label="Exact bottle event history"]')).toBeNull();
    expect(container.textContent).toContain(final.bottleId); expect(button("Next bottle page").getAttribute("aria-disabled")).toBe("true");
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith(`&after=${first[49].bottleId}`))).toBe(true);
    await click("Previous bottle page"); expect(container.textContent).toContain(first[0].bottleId);
    expect(container.textContent).not.toContain(final.bottleId);
  });
  it.each([401, 403])("hides loaded identities and history on a fresh %s denial", async status => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(page())).mockResolvedValueOnce(Response.json(historyFixture())).mockResolvedValueOnce(Response.json({}, { status }));
    vi.stubGlobal("fetch", fetch); await mount(); await click(`Inspect bottle history · ${bottle.bottleId.slice(-8)}`);
    await click("Refresh bottle list");
    expect(container.textContent).toContain("access is no longer assigned"); expect(container.textContent).not.toContain(bottle.bottleId);
    expect(container.querySelector('[aria-label="Exact bottle event history"]')).toBeNull();
  });
  it.each([page({ actorUserId: id(99) }), page({ scope: { ...scope, venueId: id(99) } }), page({ after: id(99) }), { unexpected: "private failure" }])("refuses mismatched or malformed responses without claiming empty success", async response => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(response))); await mount();
    expect(container.textContent).toContain("identities are unavailable"); expect(container.textContent).not.toContain("No bottle identities observed");
    expect(container.textContent).not.toContain("private failure");
  });
  it("hides selected history on account change and ignores late old-catalog results", async () => {
    let finish!: (response: Response) => void;
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(page())).mockResolvedValueOnce(Response.json(historyFixture()))
      .mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; })).mockResolvedValueOnce(Response.json({}, { status: 403 }));
    vi.stubGlobal("fetch", fetch); await mount(); await click(`Inspect bottle history · ${bottle.bottleId.slice(-8)}`);
    const elsewhere = document.createElement("button"); document.body.append(elsewhere); elsewhere.focus();
    await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    expect(container.textContent).not.toContain(bottle.bottleId);
    await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    await act(async () => finish(Response.json(page())));
    expect(container.textContent).toContain("access is no longer assigned"); expect(container.textContent).not.toContain(bottle.bottleId);
    expect(document.activeElement).toBe(elsewhere); elsewhere.remove();
  });
  it("returns keyboard focus to the disclosure trigger on Escape using existing reduced-motion primitives", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(page()))); await mount();
    expect(document.activeElement?.textContent).toContain("Find an exact bottle");
    expect(container.querySelector('[data-motion="none"]')).not.toBeNull();
    await act(async () => container.querySelector('h3')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.activeElement).toBe(button("Browse bottle history"));
    expect(container.querySelector('[aria-label="Historical bottle discovery"]')).toBeNull();
  });
});
