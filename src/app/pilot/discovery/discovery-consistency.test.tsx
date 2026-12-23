import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { candidate, id, scope } from "@/domains/pilot/advice/fixtures.test-helper";
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("motion/react", () => { const element = (tag: string) => function MockMotion(props: Record<string, unknown>) { const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, onLayoutAnimationComplete: _o, animate: _a, transition: _t, whileTap: _w, ...dom } = props; return createElement(tag, dom, children as ReactNode); }; return { motion: { button: element("button"), section: element("section"), span: element("span") } }; });
import { DiscoveryClient } from "./discovery-client";

type Post = (path: string, body: Record<string, unknown>) => Response | Promise<Response>;
let root: Root, container: HTMLDivElement, stock: AdviceCandidate[], post: Post, loads: number;
const wine = (n: number, change: Partial<AdviceCandidate> = {}): AdviceCandidate => ({ ...candidate, packageId: id(n), wineName: `Wine ${n}`, evidence: [], ...change });
const facts = (packageId: string, count: number) => Array.from({ length: count }, (_, i) => ({ ...candidate.evidence[0], packageId, assertionId: id(1000 + i) }));
const card = (name: string) => [...container.querySelectorAll("article")].find(c => c.querySelector("h3")?.textContent === name)!;
const button = (label: string, within: Element = container) => { const found = [...within.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === label); if (!found) throw new Error(`Missing ${label}`); return found; };
const press = (label: string, within?: Element) => act(async () => button(label, within).click());
const field = (label: string) => container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
const fill = (label: string, value: string) => act(async () => { const e = field(label), proto = e instanceof HTMLTextAreaElement ? HTMLTextAreaElement : e instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement; Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(e, value); e.dispatchEvent(new Event(e instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
const include = (name: string) => act(async () => card(name).querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
const show = () => act(async () => root.render(<DiscoveryClient />));

beforeEach(() => {
  localStorage.clear(); push.mockReset(); stock = [wine(20), wine(21)]; loads = 0; post = () => { throw new Error("Unexpected send"); };
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") return post(url, JSON.parse(String(init.body)));
    loads++; return Response.json({ scope, title: "Authorized venue", observedAt: "2026-10-11T12:00:00Z", canAssertFacts: true, providerStatus: "configured", candidates: stock });
  }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("a wine with a very long record", () => {
  it("stays in the list with every fact, and says why it can't be asked about", async () => {
    stock = [wine(20, { evidence: facts(id(20), 101) }), wine(21)];
    await show();
    expect(card("Wine 20").textContent?.match(/Team tasting/g)).toHaveLength(101);
    await include("Wine 20");
    expect(card("Wine 20").querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);
    expect(container.textContent).toContain("has 101 records of wine facts. Advice takes up to 100 for one wine");
  });
  it("stops a wine chosen before its record grew, in words, before anything is sent", async () => {
    stock = [wine(20, { evidence: facts(id(20), 100) })];
    await show(); await include("Wine 20");
    stock = [wine(20, { evidence: facts(id(20), 101) })];
    await press("Refresh stock");
    expect(field("Consent to share this request with Typesafe JEV").disabled).toBe(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Take it out of your choices to continue.");
  });
});

