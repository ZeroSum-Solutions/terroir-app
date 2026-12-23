import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { adviceStorageKey, emptyAssertion, readAdviceDraft, type AdviceDraft } from "@/domains/pilot/advice/recovery";
import { assertion, candidate, id, scope } from "@/domains/pilot/advice/fixtures.test-helper";
import { emitProposalChanged } from "@/lib/pilot/assistant-events";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("motion/react", () => { const element = (tag: string) => function MockMotion(props: Record<string, unknown>) { const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, onLayoutAnimationComplete: _o, animate: _a, transition: _t, whileTap: _w, ...dom } = props; return createElement(tag, dom, children as ReactNode); }; return { motion: { button: element("button"), section: element("section"), span: element("span") } }; });
import { DiscoveryClient } from "./discovery-client";

type Post = (path: string, body: Record<string, unknown>) => Response | Promise<Response>;
let root: Root, container: HTMLDivElement, stock: AdviceCandidate[], post: Post, loads: number;
const zone = process.env.TZ, key = adviceStorageKey(scope);
beforeAll(() => { process.env.TZ = "America/Los_Angeles"; });
afterAll(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
const wine = (n: number, change: Partial<AdviceCandidate> = {}): AdviceCandidate => ({ ...candidate, packageId: id(n), wineName: `Wine ${n}`, evidence: [], ...change });
const all = () => [...container.querySelectorAll<HTMLButtonElement>("button")];
const card = (name: string) => [...container.querySelectorAll("article")].find(c => c.querySelector("h3")?.textContent === name)!;
const press = (label: string, within: Element = container) => act(async () => { const found = [...within.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === label); if (!found) throw new Error(`Missing ${label}`); found.click(); });
const field = (label: string) => container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
const fill = (label: string, value: string) => act(async () => { const e = field(label), proto = e instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement; Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(e, value); e.dispatchEvent(new Event(e instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
const openForm = () => act(async () => all().find(b => b.textContent?.startsWith("Record wine facts"))!.click());
const show = () => act(async () => root.render(<DiscoveryClient />));
const mayLeave = () => window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true }));
const draft = (sourceRef: string, journal: AdviceDraft["journal"] = null): AdviceDraft => ({ scope, query: "", task: "pairing", assertion: { ...emptyAssertion(), sourceRef }, journal });

beforeEach(() => {
  localStorage.clear(); stock = [wine(20, { sealedPackages: 6, openBottles: 0 }), wine(21)]; loads = 0; post = () => { throw new Error("Unexpected send"); };
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") return post(url, JSON.parse(String(init.body)));
    loads++; return Response.json({ scope, title: "Authorized venue", observedAt: "2026-10-11T12:00:00Z", canAssertFacts: true, providerStatus: "configured", candidates: stock });
  }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("two tabs that changed the same saved work", () => {
  /** Tab B saves first, and this tab edits before it hears about it. */
  async function split(other: AdviceDraft, start = draft("Start")) {
    localStorage.setItem(key, JSON.stringify(start));
    await show(); if (!field("Which label, tasting or document")) await openForm();
    localStorage.setItem(key, JSON.stringify(other));
    await fill("Which label, tasting or document", "Label A");
    await press("Check saved work again");
  }
  it("shows both versions and changes nothing until one is chosen", async () => {
    await split(draft("Label B"));
    const conflict = container.querySelector('[aria-labelledby="discovery-conflict-heading"]')!;
    expect([...conflict.querySelectorAll("dl > div")].map(e => e.textContent)).toEqual(["Which label, tasting or documentSaved: Label BThis tab: Label A"]);
    expect(readAdviceDraft(scope)).toEqual(draft("Label B")); expect(mayLeave()).toBe(false);
  });
  it.each([["Use the saved version", "Label B"], ["Use this tab’s version", "Label A"]])("ends with one version after %s", async (choice, kept) => {
    await split(draft("Label B")); await press(choice);
    expect(readAdviceDraft(scope)).toEqual(draft(kept)); expect(field("Which label, tasting or document").value).toBe(kept);
    expect(mayLeave()).toBe(true); expect(container.textContent).not.toContain("Two versions of this work"); expect(all().some(b => b.textContent === "Check saved work again")).toBe(false);
    await fill("Which label, tasting or document", "Edited after"); expect(readAdviceDraft(scope).assertion.sourceRef).toBe("Edited after");
  });
  it("compares again when the saved version moved on before the choice", async () => {
    await split(draft("Label B")); localStorage.setItem(key, JSON.stringify(draft("Label C")));
    await press("Use this tab’s version");
    expect(readAdviceDraft(scope)).toEqual(draft("Label C")); expect(container.textContent).toContain("Nothing was replaced."); expect(container.textContent).toContain("Saved: Label C");
    await press("Use this tab’s version"); expect(readAdviceDraft(scope)).toEqual(draft("Label A"));
  });
  it("keeps the other tab's unanswered send when this tab's version is chosen", async () => {
    const journal = { request: assertion, label: "Sent wine", status: "uncertain" as const };
    await split(draft("Label B", journal)); expect(container.textContent).toContain("no clear answer yet");
    await press("Use this tab’s version");
    expect(readAdviceDraft(scope)).toEqual(draft("Label A", journal)); expect(container.textContent).toContain("Not sure the wine facts were saved");
  });
  it("offers no choice that would drop one of two unanswered sends", async () => {
    const journal = (n: number) => ({ request: { ...assertion, operationKey: id(n) }, label: "Sent wine", status: "uncertain" as const });
    localStorage.setItem(key, JSON.stringify(draft("Label A", journal(70)))); await show();
    localStorage.setItem(key, JSON.stringify(draft("Label B", journal(71))));
    await act(async () => window.dispatchEvent(new StorageEvent("storage", { key }))); await press("Check saved work again");
    expect(container.textContent).toContain("neither can be dropped yet"); expect(all().some(b => b.textContent?.startsWith("Use "))).toBe(false);
    expect(readAdviceDraft(scope).journal!.request.operationKey).toBe(id(71)); expect(mayLeave()).toBe(false);
  });
});

describe("stock that moved while Discover was open", () => {
  it("shows the counts the check read beside its time", async () => {
    post = () => Response.json({ scope, packageId: id(20), checkedAt: new Date().toISOString(), available: true, sealedPackages: 1, openBottles: 2, destination: `/pilot/service?businessId=${scope.tenantId}&venueId=${scope.venueId}`, seller: "unavailable" });
    await show(); expect(card("Wine 20").textContent).toContain("6sealed bottles");
    await press("Check stock again", card("Wine 20"));
    expect(card("Wine 20").textContent).toContain("1sealed bottle"); expect(card("Wine 20").textContent).not.toContain("6sealed"); expect(card("Wine 20").textContent).toContain("2open bottles"); expect(card("Wine 20").textContent).toContain("In stock as of");
  });
  it("reads stock again after a decision in Ask Terroir for this venue only", async () => {
    await show(); stock = [wine(20, { sealedPackages: 12, openBottles: 0 })];
    await act(async () => emitProposalChanged({ businessId: scope.tenantId, venueId: id(99) })); expect(loads).toBe(1);
    await act(async () => emitProposalChanged({ businessId: scope.tenantId, venueId: scope.venueId! }));
    expect(loads).toBe(2); expect(card("Wine 20").textContent).toContain("12sealed bottles");
  });
  it("lets a send that is on its way finish before it reads stock again", async () => {
    let answer: (r: Response) => void = () => {};
    post = () => new Promise(r => { answer = r; });
    localStorage.setItem(key, JSON.stringify(draft("Mine", { request: assertion, label: "Sent wine", status: "uncertain" })));
    await show(); await press("Send the same facts again");
    await act(async () => emitProposalChanged({ businessId: scope.tenantId, venueId: scope.venueId! })); expect(loads).toBe(1);
    // A refusal changes nothing by itself, so only the decision can be why stock is read again.
    await act(async () => answer(Response.json({ code: "assertion_rejected" }, { status: 409 })));
    expect(loads).toBe(2); expect(container.textContent).toContain("Wine facts not saved"); expect(readAdviceDraft(scope).journal?.status).toBe("rejected");
  });
});

describe("when a fact was noted around a clock change", () => {
  const clocks = "Before or after the clocks went back?";
  const ready = async (time: string) => {
    await show(); await press("Record facts for this wine", card("Wine 20")); await openForm();
    await fill("Which label, tasting or document", "Label A"); await fill("Style", "red"); await fill("When you noted it", time);
    await act(async () => [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].at(-1)!.click()); await fill("Type SAVE to confirm", "SAVE");
  };
  const save = () => all().find(b => b.textContent === "Save wine facts")!;
  it("asks which of two 1:30s it was, and sends the one that was chosen", async () => {
    const bodies: Record<string, unknown>[] = []; post = (_path, body) => { bodies.push(body); throw new Error("lost"); };
    await ready("2026-11-01T01:30");
    expect(save().disabled).toBe(true); expect(container.textContent).toContain("it happened twice"); expect(field("When you noted it").value).toBe("2026-11-01T01:30"); expect(field(clocks).value).toBe("");
    await fill(clocks, "after");
    await act(async () => [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].at(-1)!.click()); await fill("Type SAVE to confirm", "SAVE"); await press("Save wine facts");
    expect(bodies).toHaveLength(1); expect(bodies[0]).toMatchObject({ command: { observedAt: "2026-11-01T09:30:00.000Z" } });
  });
  it("refuses a time the clocks skipped, in words", async () => {
    await ready("2026-03-08T02:30");
    expect(save().disabled).toBe(true); expect(container.textContent).toContain("so it never happened"); expect(field(clocks)).toBeNull();
    await fill("When you noted it", "2026-03-08T03:30"); expect(readAdviceDraft(scope).assertion.observedAt).toBe("2026-03-08T10:30:00.000Z"); expect(container.textContent).not.toContain("so it never happened");
  });
});

describe("the notice about chosen wines", () => {
  it("goes when the choices are cleared", async () => {
    stock = Array.from({ length: 9 }, (_, i) => wine(20 + i)); await show();
    for (const c of stock) await act(async () => card(c.wineName).querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(container.textContent).toContain("Eight wines are chosen. Remove one");
    // The same eight again is a new choice, so an old notice doesn't come back with it.
    for (let i = 0; i < 2; i++) await act(async () => card("Wine 20").querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(container.textContent).toContain("8 of 8 chosen"); expect(container.textContent).not.toContain("Eight wines are chosen");
    await act(async () => card("Wine 28").querySelector<HTMLInputElement>('input[type="checkbox"]')!.click()); expect(container.textContent).toContain("Eight wines are chosen");
    await press("Clear chosen wines");
    expect(container.textContent).toContain("0 of 8 chosen"); expect(container.textContent).not.toContain("Eight wines are chosen");
  });
});
