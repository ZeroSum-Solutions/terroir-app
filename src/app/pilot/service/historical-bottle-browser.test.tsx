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
async function mount() { await act(async () => root.render(<HistoricalBottleBrowser actorUserId={id(90)} scope={scope} />)); await click("Past bottles and their history"); }
const ref = (bottleId: string) => `bottle ${bottleId.slice(-6)}`;
function inspect(bottleId: string) { const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(row => row.getAttribute("aria-label")?.startsWith("Show history:") && row.getAttribute("aria-label")?.endsWith(ref(bottleId))); if (!found) throw new Error(`Missing history for ${bottleId}`); return found; }
const catalogPath = "/api/pilot/physical/history/bottles";

describe("read-only historical bottle discovery", () => {
  it.each(["Next page", "Previous page", "Refresh list"])("preserves explicit keyboard focus on %s during and after loading without retaining the old private page", async action => {
    const first = Array.from({ length: 50 }, (_, index) => summary(id(100 + index)));
    const firstPage = page({ bottles: first, nextAfter: first[49].bottleId });
    const secondPage = page({ after: first[49].bottleId, bottles: [summary(id(150))] });
    let finish!: (response: Response) => void;
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(firstPage));
    if (action === "Previous page") fetch.mockResolvedValueOnce(Response.json(secondPage));
    fetch.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
    vi.stubGlobal("fetch", fetch); await mount();
    if (action === "Previous page") await click("Next page");
    const target = button(action); target.focus(); expect(document.activeElement).toBe(target);
    await click(action);
    expect(container.contains(target)).toBe(true);
    expect(document.activeElement).toBe(target); expect(target.disabled).toBe(false);
    expect(target.getAttribute("aria-disabled")).toBe("true");
    expect(container.querySelector('[aria-label="Bottles with history"]')).toBeNull();
    const requests = fetch.mock.calls.length;
    await click(action); expect(fetch.mock.calls).toHaveLength(requests);
    await act(async () => finish(Response.json(action === "Next page" ? secondPage : firstPage)));
    expect(document.activeElement).toBe(target); expect(button(action)).toBe(target);
    expect(target.getAttribute("aria-disabled")).toBe(action === "Refresh list" ? "false" : "true");
  });
  it("keeps each inspect button's visible label in its accessible name without claiming toggle semantics", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(page()))); await mount();
    const target = inspect(bottle.bottleId);
    expect(target.getAttribute("aria-label")).toContain(target.textContent!.trim());
    expect(target.getAttribute("aria-label")).toContain(`Repeated wine name, ${ref(bottle.bottleId)}`);
    expect(target.hasAttribute("aria-pressed")).toBe(false);
  });
  it("discovers repeated-name closed and retired bottles from a fresh session and reads their exact history without storage or writes", async () => {
    const retired = summary(id(80), { status: "open", retired: true });
    const fetch = vi.fn(async (url: string, _init?: RequestInit) => url.startsWith(catalogPath) ? Response.json(page({ bottles: [summary(), retired] }))
      : Response.json(historyFor(new URL(url, "http://localhost").searchParams.get("bottleId")!, url.includes(id(80)))));
    vi.stubGlobal("fetch", fetch); const storageWrite = vi.spyOn(Storage.prototype, "setItem");
    await mount();
    expect(container.querySelectorAll('ul[aria-label="Bottles with history"] > li')).toHaveLength(2);
    expect(container.textContent).toContain("Finished · bottle"); expect(container.textContent).toContain("Open · no longer in stock");
    expect(container.textContent).not.toContain(id(15)); expect(container.textContent).not.toContain(id(16));
    await act(async () => inspect(bottle.bottleId).click());
    expect(container.textContent).toContain("Looking at history doesn’t change");
    expect(container.querySelector('[aria-label="Bottle history entries"]')?.textContent).toContain(ref(bottle.bottleId).replace("bottle", "Bottle"));
    await act(async () => inspect(retired.bottleId).click());
    expect(container.querySelector('[aria-label="Bottle history entries"]')?.textContent).toContain(ref(retired.bottleId).replace("bottle", "Bottle"));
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
    expect(button("Previous page").getAttribute("aria-disabled")).toBe("true");
    await act(async () => inspect(first[0].bottleId).click());
    await click("Next page");
    expect(container.querySelector('[aria-label="Bottle history entries"]')).toBeNull();
    expect(container.textContent).toContain(ref(final.bottleId)); expect(button("Next page").getAttribute("aria-disabled")).toBe("true");
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith(`&after=${first[49].bottleId}`))).toBe(true);
    await click("Previous page"); expect(container.textContent).toContain(ref(first[0].bottleId));
    expect(container.textContent).not.toContain(ref(final.bottleId));
  });
  it.each([401, 403])("hides loaded identities and history on a fresh %s denial", async status => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(page())).mockResolvedValueOnce(Response.json(historyFixture())).mockResolvedValueOnce(Response.json({}, { status }));
    vi.stubGlobal("fetch", fetch); await mount(); await act(async () => inspect(bottle.bottleId).click());
    await click("Refresh list");
    expect(container.textContent).toContain("no longer have access"); expect(container.textContent).not.toContain(bottle.bottleId.slice(-6));
    expect(container.querySelector('[aria-label="Bottle history entries"]')).toBeNull();
  });
  it.each([page({ actorUserId: id(99) }), page({ scope: { ...scope, venueId: id(99) } }), page({ after: id(99) }), { unexpected: "private failure" }])("refuses mismatched or malformed responses without claiming empty success", async response => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(response))); await mount();
    expect(container.textContent).toContain("couldn’t load"); expect(container.textContent).not.toContain("No bottles recorded");
    expect(container.textContent).not.toContain("private failure");
  });
  it("hides selected history on account change and ignores late old-catalog results", async () => {
    let finish!: (response: Response) => void;
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(page())).mockResolvedValueOnce(Response.json(historyFixture()))
      .mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; })).mockResolvedValueOnce(Response.json({}, { status: 403 }));
    vi.stubGlobal("fetch", fetch); await mount(); await act(async () => inspect(bottle.bottleId).click());
    const elsewhere = document.createElement("button"); document.body.append(elsewhere); elsewhere.focus();
    await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    expect(container.textContent).not.toContain(bottle.bottleId.slice(-6));
    await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    await act(async () => finish(Response.json(page())));
    expect(container.textContent).toContain("no longer have access"); expect(container.textContent).not.toContain(bottle.bottleId.slice(-6));
    expect(document.activeElement).toBe(elsewhere); elsewhere.remove();
  });
  it("returns keyboard focus to the disclosure trigger on Escape using existing reduced-motion primitives", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(page()))); await mount();
    expect(document.activeElement?.textContent).toContain("Every bottle here");
    expect(container.querySelector('[data-motion="none"]')).not.toBeNull();
    await act(async () => container.querySelector('h3')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.activeElement).toBe(button("Past bottles and their history"));
    expect(container.querySelector('[aria-label="Past bottles"]')).toBeNull();
  });
});
