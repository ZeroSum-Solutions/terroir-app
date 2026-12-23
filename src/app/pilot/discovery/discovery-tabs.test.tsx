import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { adviceStorageKey, emptyAssertion, readAdviceDraft, type AdviceDraft } from "@/domains/pilot/advice/recovery";
import { assertion, candidate, id, scope } from "@/domains/pilot/advice/fixtures.test-helper";
import { emitProposalChanged } from "@/lib/pilot/assistant-events";
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("motion/react", () => { const element = (tag: string) => function MockMotion(props: Record<string, unknown>) { const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, onLayoutAnimationComplete: _o, animate: _a, transition: _t, whileTap: _w, ...dom } = props; return createElement(tag, dom, children as ReactNode); }; return { motion: { button: element("button"), section: element("section"), span: element("span") } }; });
import { DiscoveryClient } from "./discovery-client";

type Post = (path: string, body: Record<string, unknown>) => Response | Promise<Response>;
let root: Root, container: HTMLDivElement, stock: AdviceCandidate[], post: Post, loads: number, load: (() => Response | Promise<Response>) | null;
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
  localStorage.clear(); push.mockClear(); stock = [wine(20, { sealedPackages: 6, openBottles: 0 }), wine(21)]; loads = 0; load = null; post = () => { throw new Error("Unexpected send"); };
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") return post(url, JSON.parse(String(init.body)));
    loads++; if (load) return load(); return Response.json({ scope, title: "Authorized venue", observedAt: "2026-10-11T12:00:00Z", canAssertFacts: true, providerStatus: "configured", candidates: stock });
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

describe("work held in this tab while stock can't be read", () => {
  const refuse = (status: number) => () => Response.json({ message: "No" }, { status });
  /** Coming back to this tab reads stock again. */
  const comeBack = () => act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
  /** Two tabs differ, and then the stock behind the page stops loading. */
  async function lockedOut(status: number) {
    localStorage.setItem(key, JSON.stringify({ ...draft("Start"), selectedPackageIds: [id(20)] }));
    await show(); await openForm();
    localStorage.setItem(key, JSON.stringify(draft("Label B"))); await fill("Which label, tasting or document", "Label A");
    load = refuse(status); await comeBack();
    expect(field("Which label, tasting or document")).toBeNull(); expect(mayLeave()).toBe(false);
  }
  it.each([[413, "more wines or recorded facts than Discover can show"], [403, "This account can't see stock here"]])("lets the person choose a version and leave after a %s", async (status, words) => {
    await lockedOut(status); await press("Check saved work again");
    expect(container.textContent).toContain("Saved: Label B"); expect(container.textContent).toContain("This tab: Label A"); expect(container.textContent).not.toContain("no longer in stock");
    await press("Use this tab’s version");
    expect(readAdviceDraft(scope).assertion.sourceRef).toBe("Label A"); expect(mayLeave()).toBe(true);
    expect(container.textContent).toContain(words); expect(container.textContent).not.toContain("Loading wines"); expect(container.textContent).toContain("You can leave this page.");
  });
  it("saves the held work without a question when the saved version did not change", async () => {
    await show(); await openForm();
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    await fill("Which label, tasting or document", "Label A"); full.mockRestore();
    load = refuse(413); await comeBack(); await press("Check saved work again");
    expect(readAdviceDraft(scope).assertion.sourceRef).toBe("Label A"); expect(mayLeave()).toBe(true); expect(container.textContent).not.toContain("Two versions");
  });
  it("never shows held work after someone else may have signed in", async () => {
    await lockedOut(403); await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await press("Check saved work again");
    expect(container.textContent).not.toContain("Label A"); expect(container.textContent).not.toContain("Label B"); expect(container.textContent).toContain("signed in to the same account");
    expect(mayLeave()).toBe(false); expect(readAdviceDraft(scope)).toEqual(draft("Label B"));
  });
});

describe("work held in this tab that nothing can save", () => {
  const CORRUPT = "{not a draft";
  const elsewhere = () => act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
  const refuse = (status: number) => () => Response.json({ message: "No" }, { status });
  const others = () => Object.keys(localStorage).filter(k => k !== key).map(k => localStorage.getItem(k));
  /** Typing that could not be saved, because of what is in its place. */
  async function hold(saved: string) {
    await show(); await openForm(); await fill("Which label, tasting or document", "Label 0");
    localStorage.setItem(key, saved); await fill("Which label, tasting or document", "Label A"); expect(mayLeave()).toBe(false);
  }
  it.each([401, 403, 413, 503])("always lets the next person get to sign-in after a %s, once they agree to lose it", async status => {
    await hold(JSON.stringify(draft("Label B"))); load = refuse(status); await elsewhere();
    await press("Go to sign-in"); expect(push).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("Label A"); expect(container.textContent).toContain("before the last sign-in");
    await press("Discard it and go to sign-in");
    expect(push).toHaveBeenCalledExactlyOnceWith("/pilot"); expect(mayLeave()).toBe(true); expect(readAdviceDraft(scope)).toEqual(draft("Label B"));
  });
  it("lets the next person leave without signing in again, also once their own stock is shown", async () => {
    const theirs = { ...scope, actorUserId: id(95), actorId: id(96) };
    await hold(JSON.stringify(draft("Label B")));
    load = () => Response.json({ scope: theirs, title: "Authorized venue", observedAt: "2026-10-11T12:00:00Z", canAssertFacts: true, providerStatus: "configured", candidates: stock });
    await elsewhere(); expect(card("Wine 20")).toBeTruthy(); expect(mayLeave()).toBe(false);
    await press("Check saved work again"); expect(container.textContent).not.toContain("Label A"); expect(all().some(b => b.textContent?.startsWith("Save this tab"))).toBe(false);
    await press("Discard this tab’s copy"); expect(mayLeave()).toBe(true); expect(readAdviceDraft(scope)).toEqual(draft("Label B"));
  });
  it("gives the work back once the server says the first person is signed in again", async () => {
    await hold(JSON.stringify(draft("Label B"))); load = refuse(403); await elsewhere(); await press("Check saved work again");
    expect(container.textContent).toContain("before the last sign-in"); expect(container.textContent).not.toContain("Label A");
    load = null; await elsewhere(); await press("Check saved work again");
    expect(container.textContent).toContain("This tab: Label A"); expect(container.textContent).not.toContain("before the last sign-in"); expect(all().some(b => b.textContent?.startsWith("Discard"))).toBe(false);
    await press("Use this tab’s version"); expect(readAdviceDraft(scope)).toEqual(draft("Label A")); expect(mayLeave()).toBe(true);
  });
  it.each([401, 403, 413])("keeps unsaved typing when stock is refused with a %s behind it", async status => {
    await hold(JSON.stringify(draft("Label B"))); load = refuse(status);
    await act(async () => emitProposalChanged({ businessId: scope.tenantId, venueId: scope.venueId! }));
    expect(card("Wine 20")).toBeUndefined(); expect(mayLeave()).toBe(false);
    await press("Check saved work again"); expect(container.textContent).toContain("This tab: Label A");
    await press("Use this tab’s version"); expect(readAdviceDraft(scope)).toEqual(draft("Label A")); expect(mayLeave()).toBe(true);
  });
  it.each([["shown", 0], ["refused", 413]] as const)("asks what to keep when the saved copy can't be read and stock is %s", async (_what, status) => {
    const again = async () => { await hold(CORRUPT); if (status) { load = refuse(status); await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); }); } await press("Check saved work again"); expect(localStorage.getItem(key)).toBe(CORRUPT); };
    await again(); await press("Save this tab’s copy");
    expect(readAdviceDraft(scope).assertion.sourceRef).toBe("Label A"); expect(others()).toEqual([CORRUPT]); expect(mayLeave()).toBe(true);
    if (!status) { if (!field("Which label, tasting or document")) await openForm(); expect(field("Which label, tasting or document").value).toBe("Label A"); expect(field("Which label, tasting or document").disabled).toBe(false); }
    await act(async () => root.unmount()); root = createRoot(container); localStorage.clear(); load = null;
    await again(); await press("Discard this tab’s copy");
    expect(localStorage.getItem(key)).toBe(CORRUPT); expect(others()).toEqual([]); expect(mayLeave()).toBe(true);
  });
  it("replaces nothing when the unreadable copy changed before the choice", async () => {
    await hold(CORRUPT); await press("Check saved work again"); localStorage.setItem(key, JSON.stringify(draft("Label C")));
    await press("Save this tab’s copy"); expect(readAdviceDraft(scope)).toEqual(draft("Label C")); expect(mayLeave()).toBe(false); expect(container.textContent).toContain("Nothing was replaced.");
  });
});

describe("two noted times that read the same", () => {
  it("says which side of the clock change each one is", async () => {
    const at = (observedAt: string): AdviceDraft => ({ ...draft("Same"), assertion: { ...emptyAssertion(), sourceRef: "Same", observedAt } });
    localStorage.setItem(key, JSON.stringify(at("2026-11-01T08:30:00.000Z"))); await show(); await openForm();
    localStorage.setItem(key, JSON.stringify(at("2026-11-01T09:30:00.000Z")));
    await fill("Which label, tasting or document", "Same."); await press("Check saved work again");
    const row = [...container.querySelectorAll('[aria-labelledby="discovery-conflict-heading"] dl > div')].find(e => e.textContent?.startsWith("When it was noted"))!;
    expect(row.textContent).toMatch(/Saved: .*after the clocks went back.*This tab: .*before the clocks went back/);
  });
  it("includes the time in the last facts sent, and never calls two sends the same", async () => {
    const sent = (operationKey: string, observedAt: string) => draft("Same", { request: { ...assertion, operationKey, command: { ...assertion.command, observedAt } }, label: "Sent wine", status: "uncertain" });
    const differ = async (other: AdviceDraft) => {
      localStorage.setItem(key, JSON.stringify(sent(id(70), "2026-11-01T08:30:00Z"))); await show(); localStorage.setItem(key, JSON.stringify(other));
      await act(async () => window.dispatchEvent(new StorageEvent("storage", { key }))); await press("Check saved work again");
      return container.querySelector('[aria-labelledby="discovery-conflict-heading"]')!.textContent;
    };
    expect(await differ(sent(id(71), "2026-11-01T09:30:00Z"))).toMatch(/after the clocks went back.*before the clocks went back/);
    await act(async () => root.unmount()); root = createRoot(container);
    expect(await differ(sent(id(71), "2026-11-01T08:30:00Z"))).toContain("These read the same here, but they are not the same.");
  });
});

describe("stock that moved while Discover was open", () => {
  const decide = () => act(async () => emitProposalChanged({ businessId: scope.tenantId, venueId: scope.venueId! }));
  const consent = () => container.querySelector<HTMLInputElement>('[aria-label="Consent to share this request with Typesafe JEV"]')!;
  const choose = (name: string) => act(async () => card(name).querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  const searchBox = () => container.querySelector<HTMLInputElement>('input[type="search"]')!;
  async function working() {
    localStorage.setItem(key, JSON.stringify({ ...draft("Mine"), query: "Dinner" })); await show(); await choose("Wine 20"); await openForm();
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(searchBox(), "wine"); searchBox().dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => consent().click()); expect(consent().checked).toBe(true);
  }
  it("keeps the search, open form and consent when only counts changed", async () => {
    stock = [wine(20, { evidence: [{ ...candidate.evidence[0], packageId: id(20) }] }), wine(21)]; await working();
    stock = [{ ...stock[0], sealedPackages: 12 }, wine(21)]; await decide();
    expect(card("Wine 20").textContent).toContain("12sealed bottles");
    expect(searchBox().value).toBe("wine"); expect(field("Which label, tasting or document").value).toBe("Mine"); expect(consent().checked).toBe(true);
  });
  it("asks for consent again when a chosen wine's facts changed, and keeps the rest", async () => {
    const known = wine(20, { evidence: [{ ...candidate.evidence[0], packageId: id(20) }] }); stock = [known, wine(21)]; await working();
    stock = [{ ...known, evidence: [{ ...known.evidence[0], assertionId: id(88) }] }, wine(21)]; await decide();
    expect(consent().checked).toBe(false); expect(searchBox().value).toBe("wine"); expect(field("Which label, tasting or document").value).toBe("Mine");
  });
  it("keeps the screen and says so when stock can't be read again, until it can", async () => {
    await show(); load = () => Response.json({ message: "x" }, { status: 503 }); await decide();
    expect(card("Wine 20")).toBeTruthy(); expect(container.textContent).toContain("The numbers here may be out of date.");
    load = null; await decide(); expect(container.textContent).not.toContain("may be out of date");
  });
  it.each([[401, "Sign in to see the wines in stock."], [403, "This account can't see stock here."], [413, "more wines or recorded facts than Discover can show"]])("says so instead of showing old stock when the read is refused with a %s", async (status, words) => {
    await show(); load = () => Response.json({ message: "x" }, { status }); await decide();
    expect(container.textContent).toContain(words); expect(container.textContent).not.toContain("may be out of date"); expect(card("Wine 20")).toBeUndefined();
    load = null; await press("Try again"); expect(card("Wine 20")).toBeTruthy();
  });
  it("doesn't read another place's stock again for a change that waited here", async () => {
    const other = { ...scope, venueId: id(98) }, at = (s: typeof scope) => `?businessId=${s.tenantId}&venueId=${s.venueId}`;
    load = () => Response.json({ scope, title: "One", observedAt: "2026-10-11T12:00:00Z", canAssertFacts: true, providerStatus: "configured", candidates: stock });
    await act(async () => root.render(<DiscoveryClient selectionQuery={at(scope)} />));
    post = () => new Promise(() => {}); await press("Check stock again", card("Wine 20")); await decide(); expect(loads).toBe(1);
    load = () => Response.json({ scope: other, title: "Two", observedAt: "2026-10-11T12:00:00Z", canAssertFacts: true, providerStatus: "configured", candidates: stock });
    await act(async () => root.render(<DiscoveryClient selectionQuery={at(other)} />)); expect(loads).toBe(2);
    post = () => Response.json({ message: "x" }, { status: 503 }); await press("Check stock again", card("Wine 20")); expect(loads).toBe(2);
  });
  it("shows only the newest of two overlapping reads", async () => {
    await show(); const waiting: ((n: number) => void)[] = [];
    load = () => new Promise(r => waiting.push(n => r(Response.json({ scope, title: "Authorized venue", observedAt: "2026-10-11T12:00:00Z", canAssertFacts: true, providerStatus: "configured", candidates: [wine(20, { sealedPackages: n, openBottles: 0 })] }))));
    await decide(); await decide(); await act(async () => waiting[1](9)); await act(async () => waiting[0](5));
    expect(card("Wine 20").textContent).toContain("9sealed bottles");
  });
  it("shows the counts the check read beside its time", async () => {
    post = () => Response.json({ scope, packageId: id(20), checkedAt: new Date().toISOString(), available: true, sealedPackages: 1, openBottles: 2, destination: `/pilot/service?businessId=${scope.tenantId}&venueId=${scope.venueId}`, seller: "unavailable" });
    await show(); expect(card("Wine 20").textContent).toContain("6sealed bottles");
    await press("Check stock again", card("Wine 20"));
    expect(card("Wine 20").textContent).toContain("1sealed bottle"); expect(card("Wine 20").textContent).not.toContain("6sealed"); expect(card("Wine 20").textContent).toContain("2open bottles"); expect(card("Wine 20").textContent).toContain("In stock as of");
  });
  it.each(["Check stock again", "Continue to service"])("takes a wine that is gone off the list after %s, and drops that notice once it is back in stock", async label => {
    const checked = (left: number) => () => Response.json({ scope, packageId: id(20), checkedAt: new Date().toISOString(), available: left > 0, sealedPackages: left, openBottles: 0, destination: left > 0 ? `/pilot/service?businessId=${scope.tenantId}&venueId=${scope.venueId}` : null, seller: "unavailable" });
    await show(); if (label.startsWith("Continue")) { post = checked(6); await press("Check stock again", card("Wine 20")); }
    post = checked(0); await press(label, card("Wine 20"));
    expect(card("Wine 20")).toBeUndefined(); expect(container.textContent).not.toContain("6sealed bottles"); expect(container.textContent).toContain("is no longer available");
    // Fresh stock without the wine leaves the notice; fresh stock with it takes the notice away.
    stock = [wine(20, { sealedPackages: 0, openBottles: 0 }), wine(21)]; await decide(); expect(container.textContent).toContain("is no longer available");
    stock = [wine(20, { sealedPackages: 3, openBottles: 0 }), wine(21)]; await decide();
    expect(card("Wine 20").textContent).toContain("3sealed bottles"); expect(container.textContent).not.toContain("is no longer available");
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
