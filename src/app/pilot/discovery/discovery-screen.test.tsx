import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { emptyAssertion, readAdviceDraft, saveAdviceDraft } from "@/domains/pilot/advice/recovery";
import { candidate, id, scope } from "@/domains/pilot/advice/fixtures.test-helper";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("motion/react", () => { const element = (tag: string) => function MockMotion(props: Record<string, unknown>) { const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, onLayoutAnimationComplete: _o, animate: _a, transition: _t, whileTap: _w, ...dom } = props; return createElement(tag, dom, children as ReactNode); }; return { frame: { postRender: vi.fn() }, motion: { button: element("button"), section: element("section"), span: element("span") } }; });
import DiscoveryPage from "./page";
import { isSeen, reveal } from "./reveal.test-helper";

let root: Root, container: HTMLDivElement, writes: string[];
const wine = (n: number, change: Partial<AdviceCandidate> = {}): AdviceCandidate => ({ ...candidate, packageId: id(n), wineName: `Wine ${n}`, evidence: [], ...change });
/** What a person can see: nothing inside a hidden part. */
const seen = isSeen;
const buttons = () => [...container.querySelectorAll<HTMLButtonElement>("button")].filter(seen);
const labels = () => buttons().map(b => b.textContent);
/** Red buttons a person can press. One that is off is drawn grey. */
const reds = () => buttons().filter(b => !b.disabled && b.dataset.tone === "primary" && /(^|\s)bg-primary(\s|$)/.test(b.className)).map(b => b.textContent);
const press = (label: string) => act(async () => { const found = buttons().find(b => b.textContent === label); if (!found) throw new Error(`Can't see ${label}`); found.click(); });
const opened = () => [...container.querySelectorAll('article h3 button[aria-expanded="true"]')].map(b => b.textContent);
const search = (value: string) => act(async () => { const e = container.querySelector<HTMLInputElement>('input[type="search"]')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(e, value); e.dispatchEvent(new Event("input", { bubbles: true })); });
const show = async () => { const page = await DiscoveryPage({ searchParams: Promise.resolve({}) }); await act(async () => root.render(page)); };

beforeEach(() => {
  localStorage.clear(); writes = [];
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") { writes.push(url); throw new Error("lost"); }
    return Response.json({ scope, title: "Authorized venue", observedAt: "2026-10-11T12:00:00Z", canAssertFacts: true, providerStatus: "configured", candidates: [wine(20, { sealedPackages: 6, openBottles: 0 }), wine(21)] });
  }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("starts with a short title, one field and closed wines that already say how many are here", async () => {
  await show();
  expect(container.querySelector("h1")!.textContent!.split(" ").length).toBeLessThanOrEqual(6);
  expect([...container.querySelectorAll('input[type="search"],textarea')].filter(seen)).toHaveLength(1);
  expect(opened()).toEqual([]); expect(reds()).toEqual([]);
  expect(labels()).toEqual(["Ask for advice", "Refresh stock", "Wine 20", "Wine 21", "Record wine facts"]);
  const count = [...container.querySelectorAll("article")[0].querySelectorAll("p")].filter(seen).map(p => p.textContent);
  expect(count).toContain("6 sealed bottles"); expect(count).not.toContain("0 open bottles with wine");
});

it("opens one wine at a time, with one red next move", async () => {
  await show(); await press("Wine 20");
  expect(opened()).toEqual(["Wine 20"]); expect(reds()).toEqual(["Check stock again"]);
  await press("Wine 21"); expect(opened()).toEqual(["Wine 21"]); expect(reds()).toEqual(["Check stock again"]);
  await press("Wine 21"); expect(opened()).toEqual([]);
});

it("opens the best match of a search, and leaves it closed once a person closes it", async () => {
  await show(); await search("Wine 21"); expect(opened()).toEqual(["Wine 21"]);
  await press("Wine 21"); expect(opened()).toEqual([]);
  await search(""); expect(opened()).toEqual([]);
});

it("keeps advice closed until asked, then makes it the only red and takes the searched dish without typing it again", async () => {
  await show(); await search("Wine 20"); expect(labels()).not.toContain("Get advice");
  await press("Ask for advice"); expect(reds()).toEqual([]);
  await press("Use “Wine 20” from the search");
  expect(container.querySelector("textarea")!.value).toBe("Wine 20"); expect(readAdviceDraft(scope).query).toBe("Wine 20");
  expect(document.activeElement).toBe(container.querySelector("textarea")); expect(writes).toEqual([]);
  expect(container.querySelector<HTMLInputElement>('input[aria-label^="Consent"]')!.checked).toBe(false);
  for (const box of ['article input[type="checkbox"]', 'input[aria-label^="Consent"]']) { const e = await reveal(container.querySelector<HTMLInputElement>(box)!); await act(async () => e.click()); }
  expect(reds()).toEqual(["Get advice"]);
});

it("says a request is kept after a reload, though advice is closed", async () => {
  saveAdviceDraft({ scope, query: "Duck for two", task: "pairing", assertion: emptyAssertion(), journal: null });
  await show(); await press("Ask for advice · request kept");
  expect(container.querySelector("textarea")!.value).toBe("Duck for two");
});

it("opens the facts form for the wine it was asked from, and moves the focus there", async () => {
  await show(); await press("Wine 21"); await press("Record facts for this wine");
  const form = container.querySelector('[role="region"]')!;
  expect(form.textContent).toContain("Wine 21"); expect(form.contains(document.activeElement)).toBe(true);
});

it("leaves the facts form closed after the stock is read again, so it never takes the focus by itself", async () => {
  await show(); await press("Wine 21"); await press("Record facts for this wine"); await press("Refresh stock");
  expect(container.querySelectorAll("article")).toHaveLength(2);
  expect(container.querySelector('[role="region"]')).toBeNull();
  expect(readAdviceDraft(scope).assertion.packageId).toBe(id(21));
});
