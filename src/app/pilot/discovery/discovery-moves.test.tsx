import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { emptyAssertion, saveAdviceDraft } from "@/domains/pilot/advice/recovery";
import { assertion, candidate, id, scope } from "@/domains/pilot/advice/fixtures.test-helper";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("motion/react", () => { const element = (tag: string) => function MockMotion(props: Record<string, unknown>) { const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, onLayoutAnimationComplete: _o, animate: _a, transition: _t, whileTap: _w, ...dom } = props; return createElement(tag, dom, children as ReactNode); }; return { frame: { postRender: vi.fn() }, motion: { button: element("button"), section: element("section"), span: element("span") } }; });
import { DiscoveryClient } from "./discovery-client";
import { isSeen, reveal } from "./reveal.test-helper";

let root: Root, container: HTMLDivElement, stock: AdviceCandidate[], answer: (r: Response) => void;
const wine = (n: number, change: Partial<AdviceCandidate> = {}): AdviceCandidate => ({ ...candidate, packageId: id(n), wineName: `Wine ${n}`, evidence: [], ...change });
const card = (name: string) => [...container.querySelectorAll("article")].find(c => c.querySelector("h3")?.textContent === name)!;
const find = (label: string, within: Element = container) => [...within.querySelectorAll<HTMLButtonElement>("button")].find(b => isSeen(b) && (b.getAttribute("aria-label") === label || b.textContent === label));
const press = (label: string, within?: Element) => act(async () => { const found = find(label, within); if (!found) throw new Error(`Can't see ${label}`); found.focus(); found.click(); });
const visibleWords = (within: Element) => [...within.querySelectorAll("p")].filter(isSeen).map(p => p.textContent).join(" | ");
const show = () => act(async () => root.render(<DiscoveryClient />));
const checked = (n: number) => Response.json({ scope, packageId: id(n), checkedAt: new Date().toISOString(), available: true, sealedPackages: 2, openBottles: 0, destination: `/pilot/service?businessId=${scope.tenantId}&venueId=${scope.venueId}`, seller: "unavailable" });
const toggle = () => container.querySelector<HTMLButtonElement>('[aria-controls="discovery-advice"]')!;
const adviceOpen = () => isSeen(container.querySelector("#discovery-advice")!);
/** A browser takes the focus off a button that is switched off. */
const dropFocus = () => act(async () => (document.activeElement as HTMLElement).blur());

beforeEach(() => {
  localStorage.clear(); stock = [wine(20), wine(21)]; answer = () => {};
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") return new Promise<Response>(done => { answer = done; });
    return Response.json({ scope, title: "Authorized venue", observedAt: "2026-10-11T12:00:00Z", canAssertFacts: true, providerStatus: "configured", candidates: stock });
  }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("clears the search with its own button and puts the focus back in the field", async () => {
  await show(); const field = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  expect(find("Clear search")).toBeUndefined();
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "Wine 21"); field.dispatchEvent(new Event("input", { bubbles: true })); });
  await press("Clear search");
  expect(field.value).toBe(""); expect(document.activeElement).toBe(field); expect(container.querySelectorAll("article")).toHaveLength(2);
});

it("says beside the stock time that looking doesn't reserve a bottle, before the wines", async () => {
  await show(); const note = [...container.querySelectorAll("p")].filter(p => p.textContent?.includes("Looking here doesn’t reserve a bottle."));
  expect(note).toHaveLength(1); expect(note[0].textContent).toContain("Stock as of");
  expect(note[0].compareDocumentPosition(container.querySelector("article")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

describe("the result of a stock check", () => {
  it("lands in a region that was already there, with Continue after Check and the focus back on Check", async () => {
    await show(); await press("Wine 20", card("Wine 20").querySelector("h3")!); const region = card("Wine 20").querySelector('[role="status"]')!;
    await press("Check stock again"); await dropFocus(); await act(async () => answer(checked(20)));
    expect(card("Wine 20").querySelector('[role="status"]')).toBe(region); expect(region.textContent).toContain("In stock as of");
    expect(find("Check stock again")!.compareDocumentPosition(find("Continue to service")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.activeElement).toBe(find("Check stock again"));
  });
  it("is seen and read out when the wine was closed meanwhile, and leaves the focus where the person put it", async () => {
    await show(); const name = card("Wine 20").querySelector<HTMLButtonElement>("h3 button")!;
    await act(async () => name.click()); await press("Check stock again");
    await act(async () => { name.focus(); name.click(); }); await act(async () => answer(checked(20)));
    expect(name.getAttribute("aria-expanded")).toBe("false"); expect(isSeen(card("Wine 20").querySelector('[role="status"]')!)).toBe(true);
    expect(visibleWords(card("Wine 20"))).toContain("In stock as of"); expect(document.activeElement).toBe(name);
  });
  it("is said on the closed wine too when the check failed", async () => {
    await show(); const name = card("Wine 20").querySelector<HTMLButtonElement>("h3 button")!;
    await act(async () => name.click()); await press("Check stock again"); await act(async () => name.click());
    await act(async () => answer(Response.json({ message: "x" }, { status: 503 })));
    const alerts = [...container.querySelectorAll('[role="alert"]')].filter(isSeen);
    expect(alerts).toHaveLength(1); expect(card("Wine 20").contains(alerts[0])).toBe(true); expect(alerts[0].textContent).toContain("Availability cannot be confirmed");
  });
});

describe("advice", () => {
  const facts = (n: number, count: number) => Array.from({ length: count }, (_, i) => ({ ...candidate.evidence[0], packageId: id(n), assertionId: id(1000 + i) }));
  const choose = async (n: number) => { const box = await reveal(card(`Wine ${n}`).querySelector<HTMLInputElement>('input[type="checkbox"]')!); await act(async () => box.click()); };
  it("opens once for a chosen wine that can't be asked about, then closes and opens as asked, still saying so", async () => {
    stock = [wine(20, { evidence: facts(20, 101) }), wine(21)];
    saveAdviceDraft({ scope, query: "", task: "pairing", selectedPackageIds: [id(20)], assertion: emptyAssertion(), journal: null });
    await show(); expect(adviceOpen()).toBe(true);
    await act(async () => toggle().click()); expect(adviceOpen()).toBe(false); expect(toggle().textContent).toContain("check your wines");
    await act(async () => toggle().click()); expect(adviceOpen()).toBe(true);
  });
  it("closes when the sign-in changes", async () => {
    await show(); await press("Ask for advice"); expect(adviceOpen()).toBe(true);
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); }); expect(adviceOpen()).toBe(false);
  });
  it("says a wine can't be ranked only once advice is asked for or the wine is chosen", async () => {
    const words = "Advice can't rank this wine";
    await show(); await press("Wine 20", card("Wine 20").querySelector("h3")!); expect(visibleWords(card("Wine 20"))).not.toContain(words);
    await choose(20); expect(adviceOpen()).toBe(false); expect(visibleWords(card("Wine 20"))).toContain(words); expect(visibleWords(card("Wine 21"))).not.toContain(words);
    await act(async () => toggle().click()); expect(visibleWords(card("Wine 21"))).toContain(words);
  });
  it("keeps the warning on a chosen wine that is closed", async () => {
    await show(); await choose(20);
    const name = card("Wine 20").querySelector<HTMLButtonElement>("h3 button")!;
    if (name.getAttribute("aria-expanded") === "true") await act(async () => name.click());
    if (adviceOpen()) await act(async () => toggle().click());
    expect(visibleWords(card("Wine 20"))).toContain("Advice can't rank this wine");
    expect(isSeen(card("Wine 20").querySelector('input[type="checkbox"]')!)).toBe(false);
  });
  it("marks sources that disagree before advice is asked for", async () => {
    const [first] = facts(20, 1); stock = [wine(20, { evidence: [first, { ...first, assertionId: id(1001), facts: { ...first.facts, body: "light" } }] })];
    await show(); await act(async () => card("Wine 20").querySelector<HTMLButtonElement>("h3 button")!.click());
    const line = [...container.querySelectorAll("p")].find(p => p.textContent?.startsWith("Wine facts: sources disagree"))!; expect(isSeen(line)).toBe(true); expect(line.className).toContain("bg-risk-wash");
  });
  it("says Asking only while advice is asked for", async () => {
    await show(); await act(async () => card("Wine 20").querySelector<HTMLButtonElement>("h3 button")!.click()); await act(async () => toggle().click());
    await press("Check stock again"); expect(find("Get advice")).toBeTruthy(); expect(container.textContent).not.toContain("Asking…");
  });
});

it("doesn't say a send of wine facts got no answer while it is still on its way", async () => {
  saveAdviceDraft({ scope, query: "", task: "pairing", assertion: emptyAssertion(), journal: { request: assertion, label: "Sent wine", status: "uncertain" } });
  await show(); expect(container.textContent).toContain("A save of wine facts got no clear answer");
  await press("Send the same facts again"); expect(container.textContent).toContain("Sending wine facts…"); expect(container.textContent).not.toContain("no clear answer"); expect(container.textContent).not.toContain("Not sure the wine facts");
  await act(async () => answer(Response.json({}, { status: 503 }))); expect(container.textContent).toContain("A save of wine facts got no clear answer"); expect(find("Send the same facts again")).toBeTruthy();
});
