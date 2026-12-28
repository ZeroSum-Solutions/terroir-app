import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdviceCandidate, AdviceResult as Result } from "@/domains/pilot/advice/contract";
import { candidate, facts, id, scope } from "@/domains/pilot/advice/fixtures.test-helper";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotion({ children, className, disabled, onClick }: { children?: ReactNode; className?: string; disabled?: boolean; onClick?: () => void }) {
    return createElement(tag, { className, disabled, onClick }, children);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});
import { emitProposalChanged } from "@/lib/pilot/assistant-events";
import { AdviceResult } from "./advice-panel";
import { DiscoveryClient } from "./discovery-client";

const wine = (n: number, wineName: string, own: Partial<typeof facts> | null): AdviceCandidate => ({
  ...candidate, packageId: id(n), producerName: "Maker", wineName,
  evidence: own ? [{ ...candidate.evidence[0], packageId: id(n), assertionId: id(n + 100), sourceRef: `Tasting ${n}`, facts: { ...facts, ...own } as typeof facts }] : [],
});
const lightWhite = wine(20, "Alpha", { grapes: ["Riesling"], style: "white" as never, body: "light" as never });
const fullRed = wine(21, "Beta", {});
const unknown = wine(22, "Fred", null);
const workspace = { scope, title: "Venue", observedAt: "2026-10-11T12:00:00Z", canAssertFacts: false, providerStatus: "not_configured", candidates: [lightWhite, fullRed, unknown] };

let root: Root, container: HTMLDivElement;
const fetchMock = vi.fn();
beforeEach(() => {
  localStorage.clear();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  fetchMock.mockReset().mockImplementation(async () => Response.json(workspace));
  vi.stubGlobal("fetch", fetchMock);
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

const search = (value: string) => act(async () => {
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Search wines in stock"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const names = () => [...container.querySelectorAll("article h3")].map(h => h.textContent);

describe("finding a wine with no advice service connected", () => {
  it("lists A to Z when the box is empty, with no Why line", async () => {
    await act(async () => root.render(<DiscoveryClient />));
    expect(names()).toEqual(["Alpha", "Beta", "Fred"]);
    expect(container.querySelector("[data-why]")).toBeNull();
    expect(container.textContent).not.toContain("connected yet");
  });
  it("draws a large cellar 100 wines at a time, finds the last wine by name, and starts each search at the top", async () => {
    const cellar = Array.from({ length: 1300 }, (_, i) => wine(1000 + i, `Exemplier ${String(i).padStart(4, "0")}`, null));
    fetchMock.mockImplementation(async () => Response.json({ ...workspace, candidates: cellar }));
    await act(async () => root.render(<DiscoveryClient />));
    const more = () => [...container.querySelectorAll("button")].find(b => /^Show \d+ more$/.test(b.textContent ?? ""));
    expect(container.querySelector("#discovery-stock-heading")!.textContent).toBe("In stock · 1300 wines");
    expect(names()).toHaveLength(100);
    await act(async () => more()!.click());
    expect(names()).toHaveLength(200);
    expect(document.activeElement?.textContent).toBe("Exemplier 0100");
    await search("1299");
    expect(names()).toContain("Exemplier 1299");
    await search("exemplier");
    expect(names()).toHaveLength(100);
    expect(container.textContent).toContain("1300 wines, 100 at a time.");
    await act(async () => more()!.click());
    await search("");
    expect(names()).toHaveLength(100);
    // No label has this vintage, so every wine is a nearest one.
    await search("exemplier 1999");
    expect(names().length).toBeLessThanOrEqual(100);
  });
  it("shows why a wine suits a dish and which recorded facts say so", async () => {
    await act(async () => root.render(<DiscoveryClient />));
    await search("steak");
    expect(names()).toEqual(["Beta"]);
    const why = container.querySelector("article [data-why]")!;
    expect(why.textContent).toContain("Why: Red suits steak. Full body suits steak. Dry suits steak.");
    expect(why.textContent).toContain("Team tasting · Tasting 21 · noted ");
    expect([...why.querySelectorAll("[data-cited-assertion-id]")].map(e => e.getAttribute("data-cited-assertion-id"))).toEqual([id(121)]);
    expect(container.textContent).toContain("Terroir pairing guide, version 1");
    expect(container.querySelector("details li")?.textContent).toContain("Maker · Fred · 2020 · 750 ml bottle: style, body, sweetness not recorded.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("finds a wine with no facts by name and says that is all it matched", async () => {
    await act(async () => root.render(<DiscoveryClient />));
    await search("fred");
    expect(names()).toEqual(["Fred"]);
    expect(container.querySelector("[data-why]")!.textContent).toBe("Found by name: the label matches “fred”.");
  });
  it("says so when nothing matches", async () => {
    await act(async () => root.render(<DiscoveryClient />));
    await search("nowhere");
    expect(names()).toEqual([]);
    expect(container.textContent).toContain("Not used: “nowhere”.");
    expect(container.textContent).toContain("No wines match this search.");
  });
});

describe("wines that are not a plain match", () => {
  it("says why each other wine was left out", async () => {
    await act(async () => root.render(<DiscoveryClient />));
    await search("steak");
    const reasons = [...container.querySelectorAll("details li")].map(li => li.textContent);
    expect(reasons).toContain("Maker · Alpha · 2020 · 750 ml bottle: by the pairing guide it does not suit steak.");
  });
  it("says when a label word or an unknown vintage kept a wine out, and when grapes are unclear", async () => {
    const undated = { ...wine(24, "Undated", {}), vintageKind: "unknown", vintageYear: null }, blend = wine(25, "Trio", { grapes: ["GSM"] });
    fetchMock.mockImplementation(async () => Response.json({ ...workspace, candidates: [fullRed, undated, blend] }));
    await act(async () => root.render(<DiscoveryClient />));
    const reasons = () => [...container.querySelectorAll("details li")].map(li => li.textContent);
    await search("2020 red, not beta");
    expect(reasons()).toEqual(["Maker · Undated · vintage unknown · 750 ml bottle: its vintage is not known, so it may not be the one you asked for.", "Maker · Beta · 2020 · 750 ml bottle: its label says “beta”, which you asked to avoid."]);
    await search("trio syrah");
    expect(container.querySelector("[data-why]")!.textContent).toContain("Grapes are recorded, but not clearly enough to say which.");
  });
  it("offers another vintage under its own heading, never as a match", async () => {
    await act(async () => root.render(<DiscoveryClient />));
    await search("dry red 2019");
    expect(container.querySelector('[role="status"]')!.textContent).toBe("No match for 2019. 1 wine comes near.");
    const nearest = container.querySelector('[aria-labelledby="discovery-nearest-heading"]')!;
    expect(nearest.querySelector("h3")!.textContent).toBe("Nearest wines, not 2019");
    expect([...nearest.querySelectorAll("article h3")].map(h => h.textContent)).toEqual(["Beta"]);
    expect(names()).toEqual(["Beta"]);
  });
  it("asks about a likely slip and about a word it can't place", async () => {
    await act(async () => root.render(<DiscoveryClient />));
    await search("salomon");
    expect(container.textContent).toContain("Did you mean “salmon”?");
    await search("not chaptalised sweet");
    expect(container.textContent).toContain("It isn’t clear whether you want “sweet” or not");
  });
});

describe("the advice service's choice", () => {
  const base = { scope, checkedAt: "2026-10-11T12:00:00Z", confidence: null, seller: "unavailable" };
  const render = (result: Partial<Result>, recommended: AdviceCandidate | null) => act(async () =>
    root.render(<AdviceResult result={{ ...base, ...result } as Result} recommended={recommended} chosen={workspace.candidates} stock={workspace.candidates} query="steak" />));
  it("shows the same reasons and sources beside it, and names what it left out", async () => {
    await render({ status: "recommendation", reason: "provisional_thresholds", packageId: fullRed.packageId, supportingAssertionIds: [id(121)], excluded: [{ packageId: unknown.packageId, reason: "missing_evidence" }], notes: [{ packageId: fullRed.packageId, reason: "grapes_differ" }] }, fullRed);
    expect(container.textContent).toContain("Suggestion");
    expect(container.textContent).toContain("Red suits steak.");
    expect(container.textContent).toContain("Team tasting · Tasting 21");
    expect(container.textContent).toContain("Maker · Fred · 2020 · 750 ml bottle: it needs more recorded facts.");
    expect(container.textContent).toContain("Maker · Beta · 2020 · 750 ml bottle: its sources list different grapes.");
  });
  it.each([["grilled salmon", "For salmon the guide prefers white or rosé. This wine is recorded as red."], ["something not red", "Asked to avoid red. Recorded as red."],
    ["2019 magnum with steak", "Asked for 2019. This wine is 2020. Asked for 1500 ml. This bottle is 750 ml."], ["riesling for steak", "Asked for riesling. Recorded grapes are Syrah."]])("shows what speaks against the choice for %j", async (query, against) => {
    const result = { ...base, status: "recommendation", reason: "provisional_thresholds", packageId: fullRed.packageId, confidence: 0.9, supportingAssertionIds: [id(121)], excluded: [], notes: [] };
    await act(async () => root.render(<AdviceResult result={result as never} recommended={fullRed} chosen={[fullRed]} stock={workspace.candidates} query={query} />));
    expect(container.querySelector("[data-why]")!.textContent).toContain(`Against: ${against}`);
  });
  it("says which words of the request it did not check", async () => {
    const result = { ...base, status: "recommendation", reason: "provisional_thresholds", packageId: fullRed.packageId, confidence: 0.9, supportingAssertionIds: [id(121)], excluded: [], notes: [] };
    await act(async () => root.render(<AdviceResult result={result as never} recommended={fullRed} chosen={[fullRed]} stock={workspace.candidates} query="volcanic red, not in the mood for sweet" />));
    expect(container.textContent).toContain("Not checked against your records: “volcanic”, “not mood”.");
    expect(container.textContent).toContain("It isn’t clear whether the request wants “sweet” or not");
  });
  it("asks for facts when none of the chosen wines was ready", async () => {
    await render({ status: "manual_review", reason: "no_wine_ready", packageId: null, supportingAssertionIds: [], excluded: [], notes: [] }, null);
    expect(container.textContent).toContain("More wine facts needed");
  });
});

describe("a wine the filter hides", () => {
  it("is said to be hidden, never missing", async () => {
    fetchMock.mockImplementation(async () => Response.json({ ...workspace, canAssertFacts: true }));
    await act(async () => root.render(<DiscoveryClient />));
    const set = (e: HTMLInputElement | HTMLSelectElement, value: string) => act(async () => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), "value")!.set!.call(e, value); e.dispatchEvent(new Event(e instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
    await set([...container.querySelectorAll("select")].find(s => [...s.options].some(o => o.value === "ready"))!, "ready");
    await set(container.querySelector<HTMLInputElement>('input[type="search"]')!, "Fred");
    expect(container.textContent).toContain("1 wine in stock matches this search, but the wine facts filter hides it.");
    expect(container.textContent).not.toMatch(/No (wine|match|label)/);
  });
});

describe("a stock check that failed", () => {
  const set = (e: HTMLInputElement | HTMLSelectElement, value: string) => act(async () => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), "value")!.set!.call(e, value); e.dispatchEvent(new Event(e instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
  const failCheck = async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === "POST" ? new Response("{}", { status: 500 }) : Response.json({ ...workspace, canAssertFacts: true }));
    await act(async () => root.render(<DiscoveryClient />));
    await act(async () => [...container.querySelectorAll("button")].find(b => b.textContent === "Check stock again")!.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Availability cannot be confirmed");
  };
  it("goes away when the search changes", async () => {
    await failCheck();
    await search("a");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
  it("goes away when the filter changes", async () => {
    await failCheck();
    await set([...container.querySelectorAll("select")].find(s => [...s.options].some(o => o.value === "ready"))!, "ready");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
  it("leaves a different notice alone when the search changes", async () => {
    await failCheck();
    // Stock moving elsewhere cannot be read again: a different notice, set without a new check clearing the failed one.
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === "POST" ? new Response("{}", { status: 500 }) : Response.json({ message: "x" }, { status: 503 }));
    await act(async () => emitProposalChanged({ businessId: scope.tenantId, venueId: scope.venueId! }));
    expect(container.textContent).toContain("may be out of date");
    await search("a");
    expect(container.textContent).toContain("may be out of date");
  });
});
