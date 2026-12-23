import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { emptyAssertion, readAdviceDraft } from "@/domains/pilot/advice/recovery";
import { candidate, id, receipt, scope } from "@/domains/pilot/advice/fixtures.test-helper";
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

describe("facts belong to one wine", () => {
  const openForm = async () => { if (!field("Style")) await act(async () => [...container.querySelectorAll("button")].find(b => b.textContent?.startsWith("Record wine facts"))!.click()); };
  const filled = async () => { await openForm(); await fill("Which label, tasting or document", "Label A"); await fill("When you noted it", "2026-10-10T12:00"); await fill("Grapes, separated by commas", "Chardonnay"); await fill("Style", "white"); };
  const values = async () => { await openForm(); return ["Which label, tasting or document", "When you noted it", "Grapes, separated by commas", "Style"].map(label => field(label).value); };
  const save = async () => { await act(async () => [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].at(-1)!.click()); await fill("Type SAVE to confirm", "SAVE"); await press("Save wine facts"); };
  const confirmed: Post = (_path, body) => Response.json({ scope, canonicalRequest: JSON.stringify(body), receipt: { ...receipt, operationKey: body.operationKey, recordedAt: new Date().toISOString() } });

  it("starts empty for another wine, and keeps what was typed when the same wine is chosen again", async () => {
    await show(); await press("Record facts for this wine", card("Wine 20")); await filled();
    await press("Record facts for this wine", card("Wine 20"));
    expect(await values()).toEqual(["Label A", "2026-10-10T12:00", "Chardonnay", "white"]);
    await press("Record facts for this wine", card("Wine 21"));
    expect(await values()).toEqual(["", "", "", ""]);
  });
  it("keeps facts that were typed before any wine was chosen", async () => {
    await show(); await filled(); await press("Record facts for this wine", card("Wine 20"));
    expect((await values())[0]).toBe("Label A");
  });
  it("empties the form once the facts are saved, and keeps the outcome", async () => {
    post = confirmed;
    await show(); await press("Record facts for this wine", card("Wine 20")); await filled(); await save();
    expect(container.textContent).toContain("Wine facts saved"); expect(container.textContent).toContain("Label A");
    expect(await values()).toEqual(["", "", "", ""]);
    expect(readAdviceDraft(scope).assertion).toEqual(emptyAssertion());
  });
  it("keeps refused facts to correct, and clears them with the outcome when asked", async () => {
    post = () => Response.json({ code: "assertion_rejected" }, { status: 409 });
    await show(); await press("Record facts for this wine", card("Wine 20")); await filled(); await save();
    expect(container.textContent).toContain("Wine facts not saved"); expect((await values())[0]).toBe("Label A");
    await press("Clear and start again");
    expect(await values()).toEqual(["", "", "", ""]); expect(container.textContent).not.toContain("Wine facts not saved");
    expect(readAdviceDraft(scope)).toMatchObject({ journal: null, assertion: emptyAssertion() });
  });
});

describe("the same wine in a can and in a bottle", () => {
  it("names the container on the card, in its counts, when choosing it for facts and when asking for consent", async () => {
    const same = { wineName: "House white", volumeMl: 250, sealedPackages: 4, openBottles: 1 };
    stock = [wine(20, { ...same, packageKind: "bottle" }), wine(21, { ...same, packageKind: "can" })];
    await show();
    const [bottle, can] = [...container.querySelectorAll("article")];
    expect(bottle.textContent).toContain("250 ml bottle"); expect(bottle.textContent).toContain("4sealed bottles"); expect(bottle.textContent).toContain("1open bottle with wine");
    expect(can.textContent).toContain("250 ml can"); expect(can.textContent).toContain("4sealed cans"); expect(can.textContent).toContain("1open can with wine");
    await act(async () => can.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(container.querySelector("[data-advice-package-id]")?.textContent).toContain("250 ml can");
    await press("Record facts for this wine", can);
    await act(async () => [...container.querySelectorAll("button")].find(b => b.textContent?.startsWith("Record wine facts"))!.click());
    expect(container.querySelector('[role="region"]')?.textContent).toContain("250 ml can");
  });
});
