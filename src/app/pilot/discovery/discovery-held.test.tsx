import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdviceScope } from "@/domains/pilot/advice/contract";
import { DISCOVER_TOO_LARGE_MESSAGE } from "@/domains/pilot/advice/limits";
import { adviceStorageKey, emptyAssertion, readAdviceDraft, type AdviceDraft } from "@/domains/pilot/advice/recovery";
import { assertion, candidate, id, receipt, scope } from "@/domains/pilot/advice/fixtures.test-helper";
import { emitProposalChanged } from "@/lib/pilot/assistant-events";
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("motion/react", () => { const element = (tag: string) => function MockMotion(props: Record<string, unknown>) { const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, onLayoutAnimationComplete: _o, animate: _a, transition: _t, whileTap: _w, ...dom } = props; return createElement(tag, dom, children as ReactNode); }; return { motion: { button: element("button"), section: element("section"), span: element("span") } }; });
import { DiscoveryClient } from "./discovery-client";
import { reveal } from "./reveal.test-helper";
import { OtherHeldWork } from "./held-work";

const NOTE = "Which label, tasting or document", CHECK = "Check saved work again", DISCARD = "Discard it", DISCARD_OWN = "Discard this tab’s copy", KEEP_OWN = "Save this tab’s copy", YES = "Yes, discard it";
const key = adviceStorageKey(scope), otherVenue: AdviceScope = { ...scope, venueId: id(77) }, otherPerson: AdviceScope = { ...scope, actorUserId: id(90), actorId: id(91) };
let root: Root, container: HTMLDivElement, answer: () => Response | Promise<Response>, posts: number;
/** Each venue has its own stock, with one package that both hold under different words and counts. */
const elsewhere = { ...candidate, wineName: "Elsewhere wine", sealedPackages: 41 };
const stockOf = (who: AdviceScope) => () => Response.json({ scope: who, title: "Authorized venue", observedAt: "2026-10-11T12:00:00Z", canAssertFacts: true, providerStatus: "configured", candidates: [who.venueId === scope.venueId ? candidate : elsewhere] });
const offline = () => { throw new TypeError("network"); }, waiting = () => new Promise<Response>(() => {});
const refuse = (status: number, who?: AdviceScope) => () => Response.json({ message: status === 413 ? DISCOVER_TOO_LARGE_MESSAGE : "No", ...(who ? { scope: who } : {}) }, { status });
const draft = (sourceRef: string, journal: AdviceDraft["journal"] = null): AdviceDraft => ({ scope, query: "", task: "pairing", assertion: { ...emptyAssertion(), sourceRef }, journal });
const unanswered = { request: assertion, label: "Sent wine", status: "uncertain" as const };
const find = (label: string) => [...container.querySelectorAll<HTMLElement>("button,a")].find(e => e.textContent?.trim() === label);
const press = async (label: string) => { const found = find(label); if (!found) throw new Error(`Missing ${label}: ${container.textContent}`); await reveal(found); await act(async () => found.click()); };
const field = (label: string) => container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`);
const fill = (value: string) => act(async () => { const e = field(NOTE)!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(e, value); e.dispatchEvent(new Event("input", { bubbles: true })); });
const openForm = () => act(async () => [...container.querySelectorAll("button")].find(b => b.textContent?.startsWith("Record wine facts"))!.click());
const show = (query = "") => act(async () => root.render(<DiscoveryClient selectionQuery={query} />));
const mayLeave = () => window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true }));
/** Another tab changed what is saved. */
const changedElsewhere = () => act(async () => { window.dispatchEvent(new StorageEvent("storage", { key })); });
/** Coming back to this tab: nothing says that the account changed. */
const comeBack = () => act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
const proposal = () => act(async () => { emitProposalChanged({ businessId: scope.tenantId, venueId: scope.venueId! }); });
const nothingShown = () => { for (const words of ["Label A", "Label B", "Sent wine", "wine facts that were sent", "Two versions"]) expect(container.textContent).not.toContain(words); expect(container.querySelector(`[value="Label A"]`)).toBeNull(); };

beforeEach(() => {
  localStorage.clear(); push.mockClear(); posts = 0; answer = stockOf(scope);
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => { if (init?.method === "POST") posts++; return answer(); }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** This tab holds Label A while the browser has something else saved: another version, or bytes that can't be read. */
async function hold(saved: string = JSON.stringify(draft("Label B"))) {
  localStorage.setItem(key, JSON.stringify(draft("Start"))); await show(); await openForm();
  localStorage.setItem(key, saved); await fill("Label A"); expect(mayLeave()).toBe(false);
}
async function discardAndLeave() {
  const before = localStorage.getItem(key); await press(DISCARD); expect(mayLeave()).toBe(false); await press(YES);
  expect(mayLeave()).toBe(true); expect(localStorage.getItem(key)).toBe(before); nothingShown();
}

/** This tab holds Label A only because the browser couldn't save it: what is saved hasn't changed since. */
async function holdUnsaved() {
  localStorage.setItem(key, JSON.stringify(draft("Start"))); await show(); await openForm();
  const real = window.localStorage, full = vi.spyOn(window, "localStorage", "get").mockReturnValue({ getItem: k => real.getItem(k), setItem: () => { throw new Error("full"); }, removeItem: k => real.removeItem(k), clear: () => real.clear(), key: n => real.key(n), length: real.length });
  await fill("Label A"); full.mockRestore(); expect(mayLeave()).toBe(false); expect(readAdviceDraft(scope)).toEqual(draft("Start"));
}

describe("held work after access was refused", () => {
  it.each([401, 403])("asks the server again before it compares versions of a list that is too large, and hides them on a %s", async status => {
    await hold(); answer = refuse(413, scope); await comeBack(); await press(CHECK); expect(container.textContent).toContain("This tab: Label A");
    answer = refuse(status); await press(CHECK); nothingShown(); expect(readAdviceDraft(scope)).toEqual(draft("Label B")); await discardAndLeave();
  });

  it("asks the server again before the first comparison too", async () => {
    await hold(); answer = refuse(413, scope); await comeBack();
    answer = refuse(413, otherPerson); await press(CHECK); nothingShown(); expect(readAdviceDraft(scope)).toEqual(draft("Label B"));
  });

  it.each([["a 500", refuse(500)], ["no connection", offline], ["a 401", refuse(401)], ["a 403", refuse(403)], ["a 413 without a name", refuse(413)]])("is written nowhere while nobody is named, after %s", async (_name, reply) => {
    await holdUnsaved(); const before = localStorage.getItem(key); answer = reply; await comeBack(); await press(CHECK);
    nothingShown(); expect(localStorage.getItem(key)).toBe(before); expect(mayLeave()).toBe(false);
    expect(container.textContent).toContain("Saved work couldn't be checked."); expect(container.textContent).not.toContain("You can leave this page.");
    answer = stockOf(scope); await press("Try again"); await press(CHECK); expect(readAdviceDraft(scope)).toEqual(draft("Label A")); expect(mayLeave()).toBe(true);
  });

  it.each([401, 403])("can be settled after a %s once a list that is too large names its owner, and by nobody else", async status => {
    await hold(); answer = refuse(status); await comeBack();
    answer = refuse(413, otherPerson); await press("Try again"); nothingShown(); expect(find(CHECK)).toBeUndefined();
    answer = refuse(413, scope); await press("Try again"); nothingShown(); await press(CHECK); expect(container.textContent).toContain("This tab: Label A");
    await press("Use this tab’s version"); expect(readAdviceDraft(scope)).toEqual(draft("Label A")); expect(mayLeave()).toBe(true); expect(container.textContent).toContain("You can leave this page.");
  });

  it("stays hidden when the answer that names its owner was asked for before the refusal", async () => {
    localStorage.setItem(key, JSON.stringify(draft("Start", unanswered))); await show();
    let facts: (r: Response) => void = () => {}, named: (r: Response) => void = () => {};
    answer = () => new Promise(done => { facts = done; }); await press("Send the same facts again");
    localStorage.setItem(key, JSON.stringify(draft("Label B"))); await changedElsewhere();
    answer = () => new Promise(done => { named = done; }); await press(CHECK);
    await act(async () => facts(refuse(403)())); nothingShown(); expect(container.querySelector("article")).toBeNull();
    await act(async () => named(refuse(413, scope)())); nothingShown(); expect(container.textContent).toContain("can't record wine facts here"); expect(readAdviceDraft(scope)).toEqual(draft("Label B"));
  });

  it("takes the comparison away at once on another try, another place and another sign-in", async () => {
    for (const leave of [() => press("Try again"), () => show(`?businessId=${scope.tenantId}&venueId=${id(77)}`), () => act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); })]) {
      answer = stockOf(scope); await act(async () => root.render(null)); await hold(); answer = refuse(413, scope); await comeBack(); await press(CHECK); expect(container.textContent).toContain("This tab: Label A");
      answer = waiting; await leave(); nothingShown(); expect(container.textContent).toContain("Loading wines in stock");
    }
  });

  it.each([["stock", stockOf(scope)], ["a list that is too large", refuse(413, scope)]])("forgets what it said about the saved copy after a refusal or a change in another tab, beside %s", async (_name, own) => {
    await hold(); answer = own; await comeBack();
    const refused = async () => { await press(CHECK); localStorage.setItem(key, JSON.stringify(draft(`Label ${Math.random()}`))); await press("Use this tab’s version"); expect(container.textContent).toContain("Nothing was replaced."); };
    await refused(); await changedElsewhere(); expect(container.textContent).not.toContain("Nothing was replaced."); nothingShown();
    await refused(); answer = refuse(403); await press(CHECK); expect(container.textContent).not.toContain("Nothing was replaced."); nothingShown();
  });

  it("doesn't load stock again when the connection returns after the check already loaded it", async () => {
    await holdUnsaved(); answer = offline; await comeBack(); answer = stockOf(scope); await press(CHECK);
    expect(readAdviceDraft(scope)).toEqual(draft("Label A")); expect(container.textContent).toContain(candidate.wineName);
    const reads = vi.mocked(fetch).mock.calls.length; await act(async () => { window.dispatchEvent(new Event("online")); }); expect(vi.mocked(fetch).mock.calls).toHaveLength(reads);
  });

  it.each([["the same list that is too large", refuse(413, scope)], ["the owner's stock", stockOf(scope)]])("asks again before it compares, after another try is answered with %s", async (_name, next) => {
    await hold(); answer = refuse(413, scope); await comeBack(); await press(CHECK);
    localStorage.setItem(key, JSON.stringify(draft("Label C"))); await press("Use this tab’s version"); expect(container.textContent).toContain("Nothing was replaced."); expect(container.textContent).toContain("This tab: Label A");
    answer = next; await press("Try again"); expect(container.textContent).not.toContain("This tab: Label A"); expect(container.textContent).not.toContain("Nothing was replaced.");
    await press(CHECK); expect(container.textContent).toContain("Saved: Label C");
  });

  it("isn't brought back by itself after what was saved is cleared", async () => {
    await holdUnsaved(); localStorage.removeItem(key); await press(CHECK);
    expect(localStorage.getItem(key)).toBeNull(); expect(container.textContent).toContain("This tab’s copy isn’t saved in this browser.");
    await press(KEEP_OWN); expect(readAdviceDraft(scope)).toEqual(draft("Label A")); expect(mayLeave()).toBe(true);
  });

  it("doesn't let a late wine facts answer write anything until its owner is named again", async () => {
    localStorage.setItem(key, JSON.stringify(draft("Start", unanswered))); await show(); const before = localStorage.getItem(key);
    let late: (r: Response) => void = () => {}; answer = () => new Promise(done => { late = done; }); await press("Send the same facts again");
    answer = refuse(401); await comeBack(); await act(async () => late(Response.json({ scope, canonicalRequest: JSON.stringify(assertion), receipt })));
    expect(localStorage.getItem(key)).toBe(before); nothingShown(); expect(container.textContent).toContain("Sign in to see");
  });

  it.each([[401, "return"], [403, "return"], [401, "proposal"], [403, "proposal"]])("is hidden after a %s on a %s, until its owner's stock loads again", async (status, way) => {
    await hold(); await press(CHECK); expect(container.textContent).toContain("This tab: Label A");
    answer = refuse(status); await (way === "return" ? comeBack() : proposal());
    nothingShown(); expect(container.textContent).not.toContain(candidate.wineName); expect(container.textContent).toContain(status === 401 ? "Sign in to see" : "This account can't see stock here");
    await press(CHECK); nothingShown(); expect(mayLeave()).toBe(false); expect(readAdviceDraft(scope)).toEqual(draft("Label B"));
    answer = stockOf(scope); await press("Try again"); await press(CHECK);
    expect(container.textContent).toContain("Saved: Label B"); await press("Use this tab’s version");
    expect(readAdviceDraft(scope)).toEqual(draft("Label A")); expect(mayLeave()).toBe(true);
  });

  it.each([401, 403])("is hidden when checking it again gets a %s", async status => {
    await hold(); answer = refuse(status); await press(CHECK);
    nothingShown(); expect(container.textContent).not.toContain(candidate.wineName); await discardAndLeave();
  });

  it("leaves signing in open, in another tab so nothing is lost, and here once it is discarded", async () => {
    await hold(); answer = refuse(401); await comeBack();
    const link = find("Sign in in another tab") as HTMLAnchorElement; expect(link.getAttribute("href")).toBe("/pilot"); expect(link.target).toBe("_blank");
    expect(find("Go to sign-in")).toBeUndefined();
    await discardAndLeave(); await press("Go to sign-in"); expect(push).toHaveBeenCalledWith("/pilot");
  });

  it.each([500, 413])("stays hidden after a %s that doesn't say whose stock it is", async status => {
    await hold(); answer = refuse(status); await comeBack(); await press(CHECK); nothingShown(); await discardAndLeave();
  });

  it("stays hidden when the list is too large and the server names someone else", async () => {
    await hold(); answer = refuse(413, otherPerson); await comeBack(); expect(find(CHECK)).toBeUndefined(); nothingShown(); await discardAndLeave();
  });
});

describe("work in memory and answers that come late", () => {
  /** The owner's unanswered send is in this tab, beside another version of it, on a list that is too large. */
  async function ownerOnTooLarge() {
    localStorage.setItem(key, JSON.stringify(draft("Label A", unanswered))); await show();
    localStorage.setItem(key, JSON.stringify(draft("Label B"))); await changedElsewhere();
    answer = refuse(413, scope); await comeBack(); await press(CHECK); expect(container.textContent).toContain("Two versions");
  }
  it.each([["different", "stock", JSON.stringify(draft("Label C")), stockOf(otherPerson), candidate.wineName], ["cleared", "stock", null, stockOf(otherPerson), candidate.wineName], ["cleared", "a list that is too large", null, refuse(413, otherPerson), DISCOVER_TOO_LARGE_MESSAGE]])("never reaches someone else when what its owner saved is %s and they get %s", async (_saved, _what, saved, theirs, onScreen) => {
    await ownerOnTooLarge(); if (saved) localStorage.setItem(key, saved); else localStorage.removeItem(key);
    answer = theirs; await press(CHECK); expect(container.textContent).toContain(onScreen);
    nothingShown(); expect(localStorage.getItem(key)).toBe(saved); expect(find(CHECK)).toBeUndefined(); expect(mayLeave()).toBe(false); expect(container.textContent).not.toContain("saved in this browser");
  });

  it.each([["unsent work, back to what it was", null, JSON.stringify(draft("Start"))], ["an unanswered send, cleared", unanswered, null]])("isn't saved by itself after a choice that no longer holds, with %s", async (_name, journal, now) => {
    if (journal) await ownerOnTooLarge(); else { await holdUnsaved(); localStorage.setItem(key, JSON.stringify(draft("Label B"))); await press(CHECK); }
    if (now) localStorage.setItem(key, now); else localStorage.removeItem(key);
    await press("Use the saved version"); expect(localStorage.getItem(key)).toBe(now); expect(container.textContent).toContain("Nothing was replaced."); expect(mayLeave()).toBe(false);
    if (now) { await press(CHECK); expect(localStorage.getItem(key)).toBe(now); expect(container.textContent).toContain("Saved: Start"); await press("Use this tab’s version"); }
    else await press(KEEP_OWN);
    expect(readAdviceDraft(scope).assertion.sourceRef).toBe("Label A"); expect(mayLeave()).toBe(true);
  });

  /** A request that is answered when the returned function is called. */
  const later = () => { let reply: (r: Response) => void = () => {}; answer = () => new Promise(done => { reply = done; }); return (r: Response) => act(async () => reply(r)); };
  it.each([["a check", CHECK, 401, draft("Label B")], ["a check", CHECK, 403, draft("Label B")], ["a refresh", "Refresh stock", 401, draft("Label B", unanswered)]])("keeps stock from %s when an older send is refused afterwards", async (_name, button, status, saved) => {
    localStorage.setItem(key, JSON.stringify(draft("Start", unanswered))); await show(); const facts = later(); await press("Send the same facts again");
    localStorage.setItem(key, JSON.stringify(saved)); await changedElsewhere(); answer = stockOf(scope); await press(button); expect(container.textContent).toContain(candidate.wineName);
    await facts(refuse(status)()); expect(container.textContent).toContain(candidate.wineName); expect(container.textContent).not.toContain("Sign in to see"); expect(readAdviceDraft(scope)).toEqual(saved);
  });

  it("stops an older check for a newer one, and ignores its refusal", async () => {
    await hold(); const older = later(); await press(CHECK); const signal = vi.mocked(fetch).mock.lastCall![1]!.signal!;
    await changedElsewhere(); expect(signal.aborted).toBe(false); const newer = later(); await press(CHECK); expect(signal.aborted).toBe(true);
    await older(refuse(401)()); await newer(stockOf(scope)()); expect(container.textContent).toContain(candidate.wineName); expect(container.textContent).toContain("This tab: Label A");
  });

  it("ignores an older check's refusal whose words arrive during a newer check", async () => {
    await hold(); const older = later(); await press(CHECK); let words!: ReadableStreamDefaultController; await older(new Response(new ReadableStream({ start: c => { words = c; } }), { status: 403 }));
    await changedElsewhere(); const newer = later(); await press(CHECK); await act(async () => { words.close(); }); expect(container.textContent).not.toContain("can't see stock here");
    await newer(stockOf(scope)()); expect(container.textContent).toContain(candidate.wineName); expect(container.textContent).toContain("This tab: Label A");
  });

  it("takes everything away when an older check was refused and the newer one can't be read", async () => {
    await hold(); const older = later(); await press(CHECK); let words!: ReadableStreamDefaultController; await older(new Response(new ReadableStream({ start: c => { words = c; } }), { status: 403 }));
    await changedElsewhere(); const newer = later(); await press(CHECK); await act(async () => { words.error(new Error("stopped")); }); await newer(refuse(500)()); expect(container.textContent).toContain("can't see stock here"); nothingShown(); expect(container.textContent).not.toContain(candidate.wineName);
  });

  it("keeps stock read behind the screen, and the place a list that is too large names, when an older send is refused afterwards", async () => {
    for (const newer of ["stock", "too large"]) {
      await act(async () => root.render(null)); answer = stockOf(scope); localStorage.setItem(key, JSON.stringify(draft("Start", unanswered))); await show(); const facts = later(); await press("Send the same facts again");
      localStorage.setItem(key, JSON.stringify(draft("Label B", newer === "stock" ? unanswered : null))); await changedElsewhere();
      if (newer === "stock") { answer = stockOf(scope); await proposal(); } else { answer = refuse(413, scope); await press(CHECK); expect(container.textContent).toContain("Two versions"); }
      await facts(refuse(401)()); expect(container.textContent).not.toContain("Sign in to see"); expect(container.textContent).toContain(newer === "stock" ? candidate.wineName : "Two versions");
    }
  });

  it("stops a check when the screen goes away", async () => {
    await hold(); later(); await press(CHECK); const signal = vi.mocked(fetch).mock.lastCall![1]!.signal!; await act(async () => root.render(null)); expect(signal.aborted).toBe(true);
  });
});

describe("what it says about held work", () => {
  it.each([["a 401", refuse(401)], ["no connection", offline]])("speaks of no unsaved edits when there are none, after %s", async (_name, reply) => {
    localStorage.setItem(key, "{not a draft"); await show(); answer = reply; await press(CHECK); expect(container.textContent).not.toContain("unsaved edits"); expect(mayLeave()).toBe(true);
  });

  it("blames another tab only when the saved copy changed after this tab read it", async () => {
    await holdUnsaved(); const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("full"); }); await press(CHECK); full.mockRestore();
    expect(container.textContent).toContain("Saved: Start"); expect(container.textContent).not.toContain("Another tab saved"); expect(container.textContent).toContain("different from this tab’s");
    localStorage.setItem(key, JSON.stringify(draft("Label B"))); await press(CHECK); expect(container.textContent).toContain("Another tab saved something different.");
  });

  it("sends nobody to the menu while held work keeps it shut", async () => {
    await hold(); answer = refuse(409); await comeBack(); expect(container.textContent).not.toContain("Choose where to look in the menu"); expect(container.textContent).toContain("Discard that work here, or go back");
    await discardAndLeave(); expect(container.textContent).toContain("Choose where to look in the menu, then try again.");
  });

  it("says that other work is from elsewhere once a list that is too large names a place", async () => {
    await hold(); answer = refuse(413, otherVenue); await comeBack(); expect(container.textContent).toContain("from another account or place"); expect(container.textContent).not.toContain("are confirmed");
  });
});

describe("held work beside another place or person", () => {
  it("asks for both yeses again once the server names someone else", async () => {
    await hold(); answer = refuse(413); await comeBack(); await press(DISCARD); expect(find(YES)).toBeDefined();
    answer = refuse(413, otherPerson); await press(CHECK); expect(find(YES)).toBeUndefined(); expect(find(DISCARD)).toBeDefined(); expect(mayLeave()).toBe(false);
  });

  it("is discarded only after a second yes, which counts only for the work it was asked about", async () => {
    await hold(); answer = stockOf(otherVenue); await comeBack(); await press(DISCARD); expect(mayLeave()).toBe(false); await press("Keep it"); expect(find(YES)).toBeUndefined(); expect(mayLeave()).toBe(false); await discardAndLeave();
    const first = draft("Label A"), second = draft("Label B"), dropped = vi.fn(); const list = (held: AdviceDraft[]) => act(async () => root.render(<OtherHeldWork held={held} confirmed busy={false} onReturn={null} onDiscard={dropped}/>));
    await list([first]); await press(DISCARD); expect(find(YES)).toBeDefined(); await list([second]); expect(find(YES)).toBeUndefined(); await list([first]); expect(find(YES)).toBeUndefined();
    await list([first, second]); await press("Discard all 2"); await list([first]); expect(find(YES)).toBeUndefined(); expect(dropped).not.toHaveBeenCalled(); await press(DISCARD); await press(YES); expect(dropped).toHaveBeenCalledOnce();
  });

  it.each([["stock is shown", () => stockOf(otherPerson)], ["their list is too large", () => refuse(413, otherPerson)]])("is never written by someone else while %s, and waits for its owner", async (_when, theirs) => {
    await holdUnsaved(); answer = theirs(); await comeBack(); expect(find(CHECK)).toBeUndefined(); expect(find("Go back to where it was typed")).toBeUndefined();
    nothingShown(); expect(readAdviceDraft(scope)).toEqual(draft("Start")); expect(mayLeave()).toBe(false);
    answer = stockOf(scope); await comeBack(); await press(CHECK);
    expect(readAdviceDraft(scope)).toEqual(draft("Label A")); expect(mayLeave()).toBe(true);
  });

  it("is hidden when someone else's stock arrives behind the screen", async () => {
    await hold(); await press(CHECK); expect(container.textContent).toContain("This tab: Label A");
    answer = stockOf(otherPerson); await proposal(); nothingShown();
    expect(find(CHECK)).toBeUndefined(); expect(readAdviceDraft(scope)).toEqual(draft("Label B")); await discardAndLeave();
  });

  it.each([["two versions", JSON.stringify(draft("Label B"))], ["an unreadable saved copy", "{not a draft"]])("is never offered at another venue, and doesn't trap the person, with %s", async (_name, saved) => {
    await hold(saved); answer = stockOf(otherVenue); await comeBack();
    expect(container.textContent).toContain(elsewhere.wineName); expect(container.textContent).not.toContain(candidate.wineName); nothingShown();
    expect(find(KEEP_OWN)).toBeUndefined(); expect(find(CHECK)).toBeUndefined(); expect(localStorage.getItem(key)).toBe(saved); expect(localStorage.getItem(adviceStorageKey(otherVenue))).toBeNull();
    await discardAndLeave();
  });

  it.each([["stock is shown", stockOf(otherVenue)], ["the list is too large", refuse(413, otherVenue)]])("isn't saved from another venue of the same person while %s, and says the way back", async (_when, there) => {
    await holdUnsaved(); const before = localStorage.getItem(key); answer = there; await comeBack();
    expect(find(CHECK)).toBeUndefined(); expect(localStorage.getItem(key)).toBe(before); expect(mayLeave()).toBe(false);
    await press("Go back to where it was typed"); expect(push).toHaveBeenCalledWith(`/pilot/discovery?businessId=${scope.tenantId}&venueId=${scope.venueId}`);
    answer = refuse(413, scope); await comeBack(); expect(find("Go back to where it was typed")).toBeUndefined(); expect(find(CHECK)).toBeDefined();
  });

  it("offers someone else at another venue no way back to it", async () => {
    await holdUnsaved(); answer = stockOf({ ...otherPerson, venueId: id(77) }); await comeBack();
    expect(find(DISCARD)).toBeDefined(); expect(find("Go back to where it was typed")).toBeUndefined(); expect(find(CHECK)).toBeUndefined();
  });

  it("leaves someone else's forms open when stock can't be read again", async () => {
    await holdUnsaved(); answer = stockOf(otherPerson); await comeBack(); answer = refuse(500); await proposal();
    expect(find(CHECK)).toBeUndefined(); expect(container.querySelector("textarea")!.disabled).toBe(false); expect(container.textContent).not.toContain("couldn't be saved in this browser");
    await openForm(); await fill("Theirs"); expect(readAdviceDraft(otherPerson).assertion.sourceRef).toBe("Theirs");
  });

  it("counts everything that is hidden, and says when some of it is left", async () => {
    await hold(); answer = stockOf(otherVenue); await comeBack(); await openForm();
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("full"); }); await fill("Label A"); full.mockRestore();
    answer = refuse(401); await comeBack(); expect(find(DISCARD)).toBeUndefined(); expect(find("Discard all 2")).toBeDefined(); expect(container.textContent).toContain("removes all 2 pieces");
    answer = refuse(413, scope); await press("Try again"); await press(CHECK); await press("Use this tab’s version");
    expect(container.textContent).toContain("Other unsaved work is still in this tab."); expect(container.textContent).not.toContain("You can leave this page."); expect(mayLeave()).toBe(false);
    answer = refuse(401); await comeBack(); await press(DISCARD); await press(YES); expect(mayLeave()).toBe(true);
  });

  it("isn't brought back by a late wine facts answer after it was discarded", async () => {
    localStorage.setItem(key, JSON.stringify(draft("Start", unanswered))); await show();
    let late: (r: Response) => void = () => {}; answer = () => new Promise(done => { late = done; }); await press("Send the same facts again");
    localStorage.removeItem(key); await changedElsewhere(); answer = stockOf(otherPerson); await comeBack(); await press(DISCARD); await press(YES); expect(mayLeave()).toBe(true);
    await act(async () => late(Response.json({ scope, canonicalRequest: JSON.stringify(assertion), receipt })));
    expect(mayLeave()).toBe(true); expect(find(DISCARD)).toBeUndefined(); expect(localStorage.getItem(key)).toBeNull();
  });

  it("comes back when the person goes back to the venue where it was typed", async () => {
    await hold(); answer = stockOf(otherVenue); await comeBack();
    await press("Go back to where it was typed"); expect(push).toHaveBeenCalledWith(`/pilot/discovery?businessId=${scope.tenantId}&venueId=${scope.venueId}`);
    answer = stockOf(scope); await show(`?businessId=${scope.tenantId}&venueId=${scope.venueId}`); await press(CHECK);
    expect(container.textContent).toContain("This tab: Label A");
  });

  it.each([["two versions", JSON.stringify(draft("Label B", unanswered))], ["an unreadable saved copy", "{not a draft"]])("is never shown to someone else at the same venue, and doesn't trap them, with %s", async (_name, saved) => {
    localStorage.setItem(key, JSON.stringify(draft("Start", unanswered))); await show();
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    await act(async () => { const e = container.querySelector("textarea")!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(e, "Label A"); e.dispatchEvent(new Event("input", { bubbles: true })); });
    full.mockRestore(); expect(mayLeave()).toBe(false);
    localStorage.setItem(key, saved); answer = stockOf(otherPerson); await comeBack();
    nothingShown(); expect(find("Go back to where it was typed")).toBeUndefined(); expect(find(KEEP_OWN)).toBeUndefined();
    await openForm(); await fill("Theirs"); expect(readAdviceDraft(otherPerson).assertion.sourceRef).toBe("Theirs");
    expect(find(CHECK)).toBeUndefined(); expect(localStorage.getItem(key)).toBe(saved); expect(posts).toBe(0);
    await discardAndLeave(); expect(field(NOTE)!.value).toBe("Theirs");
  });

  it("comes back to its owner after someone else was here", async () => {
    await hold(); answer = stockOf(otherPerson); await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); }); nothingShown();
    answer = stockOf(scope); await comeBack(); await press(CHECK); expect(container.textContent).toContain("This tab: Label A");
  });
});

describe("a saved copy that can't be read", () => {
  const aside = () => Object.keys(localStorage).filter(k => k.startsWith(`${key}:unreadable:`)).map(k => localStorage.getItem(k));
  it("is replaced by this tab's copy only when the person says so, and is kept beside it", async () => {
    await hold("{not a draft"); await press(CHECK);
    expect(localStorage.getItem(key)).toBe("{not a draft"); expect(container.textContent).toContain("The copy saved in this browser can’t be read.");
    await press(KEEP_OWN);
    expect(readAdviceDraft(scope)).toEqual(draft("Label A")); expect(aside()).toEqual(["{not a draft"]); expect(mayLeave()).toBe(true); expect(field(NOTE)!.value).toBe("Label A");
    await fill("After"); expect(readAdviceDraft(scope).assertion.sourceRef).toBe("After");
  });
  it("stays when this tab's copy is discarded", async () => {
    await hold("{not a draft"); await press(CHECK); await press(DISCARD_OWN);
    expect(localStorage.getItem(key)).toBe("{not a draft"); expect(mayLeave()).toBe(true); expect(container.textContent).not.toContain("Label A");
  });
  it("replaces nothing when the saved copy changed after the question", async () => {
    await hold("{not a draft"); await press(CHECK); localStorage.setItem(key, JSON.stringify(draft("Label B"))); await press(KEEP_OWN);
    expect(readAdviceDraft(scope)).toEqual(draft("Label B")); expect(container.textContent).toContain("Nothing was replaced."); expect(container.textContent).toContain("Saved: Label B"); expect(aside()).toEqual([]);
  });
  it.each([["repaired", "{not a draft", KEEP_OWN], ["changed", JSON.stringify(draft("Label B")), "Use this tab’s version"]])("isn't asked about again when it was %s to this tab's copy", async (_name, saved, choice) => {
    await hold(saved); await press(CHECK); localStorage.setItem(key, JSON.stringify(draft("Label A"))); await press(choice);
    expect(container.textContent).not.toContain("Nothing was replaced."); expect(container.textContent).not.toContain("isn’t saved"); expect(mayLeave()).toBe(true); expect(field(NOTE)!.value).toBe("Label A");
  });
  it("is discarded only after a second yes, and then this tab's copy is saved", async () => {
    await hold("{not a draft"); await press(CHECK); await press("Discard the unreadable copy");
    expect(container.textContent).toContain("may hold wine facts that were sent and never confirmed"); expect(localStorage.getItem(key)).toBe("{not a draft");
    await press("Keep it"); await press("Discard the unreadable copy"); await press("Yes, discard the unreadable copy");
    expect(readAdviceDraft(scope)).toEqual(draft("Label A")); expect(aside()).toEqual([]); expect(mayLeave()).toBe(true);
  });
  it("isn't discarded when it changed after the question", async () => {
    await hold("{not a draft"); await press(CHECK); await press("Discard the unreadable copy"); localStorage.setItem(key, "{something else"); await press("Yes, discard the unreadable copy");
    expect(localStorage.getItem(key)).toBe("{something else"); expect(container.textContent).toContain("Nothing was replaced."); expect(mayLeave()).toBe(false);
    expect(find("Yes, discard the unreadable copy")).toBeUndefined(); expect(find("Discard the unreadable copy")).toBeDefined();
  });
  it("can be discarded when this tab has typed nothing", async () => {
    localStorage.setItem(key, "{not a draft"); await show(); await press(CHECK); await press("Discard the unreadable copy"); await press("Yes, discard the unreadable copy");
    expect(localStorage.getItem(key)).toBeNull(); expect(find(CHECK)).toBeUndefined(); await openForm(); await fill("Fresh"); expect(readAdviceDraft(scope).assertion.sourceRef).toBe("Fresh");
  });
  it("can be set aside for a fresh start when this tab has typed nothing", async () => {
    localStorage.setItem(key, "{not a draft"); await show(); await press(CHECK); await press("Keep a copy and start fresh");
    expect(aside()).toEqual(["{not a draft"]); await openForm(); await fill("Fresh"); expect(readAdviceDraft(scope).assertion.sourceRef).toBe("Fresh");
  });
  it("warns its owner before facts without an answer are discarded", async () => {
    localStorage.setItem(key, JSON.stringify(draft("Start", unanswered))); await show(); localStorage.setItem(key, "{not a draft");
    await act(async () => window.dispatchEvent(new StorageEvent("storage", { key }))); await press(CHECK);
    expect(container.textContent).toContain("It holds wine facts that were sent and got no clear answer.");
  });
});
