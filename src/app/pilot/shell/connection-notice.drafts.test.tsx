import { act, createElement, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countProposalSummary, proposalView, BUSINESS, VENUE } from "@/domains/agents/proposal-view.test-helper";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { candidate as adviceCandidate, scope as adviceScope } from "@/domains/pilot/advice/fixtures.test-helper";
import { READ_LIMIT_MS } from "@/lib/pilot/read-fetch";

const route = vi.hoisted(() => ({ pathname: "/pilot/service", query: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname, useSearchParams: () => new URLSearchParams(route.query), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotion(props: Record<string, unknown>) {
    const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, animate: _a, transition: _t, whileTap: _w, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});
vi.mock("../receiving/receive-access-api", async (original) => ({ ...await original<typeof import("../receiving/receive-access-api")>(), loadReceiveAccess: async () => ({ canReceive: true, canCorrect: true }) }));
vi.mock("../receiving/cost-api", async (original) => ({ ...await original<typeof import("../receiving/cost-api")>(), loadCostPermission: async () => false }));
const { WorkspaceNavigation } = await import("../workspace-navigation");
const { TodayClient } = await import("../today/today-client");
const { ProposalCard } = await import("../today/proposal-card");
const { CollectionClient } = await import("../collection/collection-client");
const { DiscoveryClient } = await import("../discovery/discovery-client");
const { ReceivingClient } = await import("../receiving/receiving-client");
const { VenueAccessProvider } = await import("../service/venue-access");
const { ServiceClient } = await import("../service/service-client");
const { CountClient } = await import("../count/count-client");

type Reply = (url: string, init?: RequestInit) => Response | Promise<Response>;
const never = () => new Promise<Response>(() => undefined);
let root: Root; let container: HTMLDivElement;
/** Requests as they were sent; `answer` can be swapped while a screen is open. */
let answer: Reply; let sent: { url: string; init?: RequestInit }[];
async function pass(ms: number) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
async function show(screen: ReactElement) { await act(async () => root.render(screen)); await pass(0); }
async function reconnect() { for (const name of ["offline", "online"]) await act(async () => { window.dispatchEvent(new Event(name)); }); await pass(0); }
async function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value); field.dispatchEvent(new Event("input", { bubbles: true })); });
}
function button(text: string) {
  const found = [...container.querySelectorAll("button")].find((node) => node.textContent?.trim() === text || node.getAttribute("aria-label") === text);
  if (!found) throw new Error(`Missing button: ${text}`); return found;
}
async function press(text: string) { await act(async () => button(text).click()); await pass(0); }
function field(label: string) {
  const found = [...container.querySelectorAll("label")].find((node) => node.textContent?.startsWith(label));
  const input = found?.querySelector("input") ?? (found?.htmlFor ? document.getElementById(found.htmlFor) : null);
  if (!(input instanceof HTMLInputElement)) throw new Error(`Missing field: ${label}`); return input;
}
async function expectUntouched(input: () => HTMLInputElement | HTMLTextAreaElement, value: string) {
  const before = input(), reads = sent.length;
  await reconnect(); await pass(READ_LIMIT_MS);
  expect(sent).toHaveLength(reads); expect(input()).toBe(before); expect(before.isConnected).toBe(true); expect(before.value).toBe(value);
}

beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); localStorage.clear(); sessionStorage.clear();
  route.pathname = "/pilot/service"; route.query = "";
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  sent = []; answer = never;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { sent.push({ url, init }); return answer(url, init); }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); });

describe("Ask Terroir while the menu checks access again", () => {
  const context = { kind: "business", tenantId: id(1), tenantName: "Business A", venueId: id(2), venueName: "Dining room", capabilities: { receive: true, correct: true, service: true, count: true, collection: false } };
  it.each<[string, Reply]>([["never answers", never], ["fails", () => Response.json({}, { status: 503 })]])("keeps the sent question and the next one being typed when that check %s", async (_name, recheck) => {
    route.query = `businessId=${id(1)}&venueId=${id(2)}`;
    answer = () => Response.json({ contexts: [context] });
    await show(<WorkspaceNavigation />);
    answer = (url) => url.includes("/agent/") ? never() : recheck(url);
    route.pathname = "/pilot/count"; await show(<WorkspaceNavigation />);
    expect(sent.filter(({ url }) => url.includes("/workspaces"))).toHaveLength(2);
    await press("Ask Terroir");
    const drawer = container.querySelector('[data-testid="global-ask-drawer"]')!, question = drawer.querySelector<HTMLInputElement>('input[type="text"]')!;
    await type(question, "What is open?");
    await act(async () => question.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    const post = sent.find(({ init }) => init?.method === "POST")!; expect(post.url).toContain("/agent/turn");
    await type(question, "And what is running low?");
    await pass(READ_LIMIT_MS);
    expect(container.querySelector('[data-testid="global-ask-drawer"]')).toBe(drawer); expect(question.isConnected).toBe(true);
    expect(question.value).toBe("And what is running low?"); expect(post.init!.signal!.aborted).toBe(false);
    expect(container.textContent).not.toContain("Workspace navigation is unavailable."); expect(container.textContent).toContain("Dining room");
  });
  it("still clears the menu when the repeat check says the person is signed out", async () => {
    answer = () => Response.json({ contexts: [context] }); await show(<WorkspaceNavigation />);
    answer = () => new Response(null, { status: 401 }); route.pathname = "/pilot/count"; await show(<WorkspaceNavigation />);
    expect(container.textContent).not.toContain("Dining room");
  });
});

describe("Today with a half-typed reason", () => {
  const venue = { businessId: BUSINESS, venueId: VENUE };
  const receipt = proposalView(), count = countProposalSummary({ id: id(70) });
  const isCount = (url: string) => url.includes("kind=count");
  const loaded: Reply = (url) => Response.json(url.includes("/workspaces") ? { contexts: [] } : { scope: venue, proposals: isCount(url) ? [count] : [receipt] });
  const reasonIn = (selector: string) => () => container.querySelector<HTMLInputElement>(`${selector} input`)!;
  const receiptReason = reasonIn("[data-proposal-id]"), countReason = reasonIn("[data-count-proposal-id]");
  const changed = async () => { await act(async () => { window.dispatchEvent(new Event("terroir:proposal-changed")); }); };
  async function open() { answer = loaded; await show(<TodayClient initialScope={venue} />); await type(receiptReason(), "Wrong vintage"); await type(countReason(), "Counted twice"); }

  it("keeps every card, says the list is old and recovers on Retry when a refresh never answers", async () => {
    await open(); const kept = [receiptReason(), countReason()];
    answer = never; await changed(); await pass(READ_LIMIT_MS);
    expect([receiptReason(), countReason()]).toEqual(kept); expect(kept.map((input) => input.value)).toEqual(["Wrong vintage", "Counted twice"]);
    expect(container.textContent).toContain("Today couldn't refresh."); expect(container.textContent).toContain("This list may be out of date.");
    expect(container.textContent).not.toContain("up to date."); expect(container.textContent).not.toContain("Today can't load right now.");
    await expectUntouched(receiptReason, "Wrong vintage");
    answer = loaded; await press("Retry");
    expect(container.textContent).not.toContain("Today couldn't refresh."); expect(receiptReason()).toBe(kept[0]); expect(receiptReason().value).toBe("Wrong vintage");
  });
  it("keeps the count cards when only the count list never answers", async () => {
    await open(); const kept = countReason();
    answer = (url) => isCount(url) ? never() : loaded(url); await changed(); await pass(READ_LIMIT_MS);
    expect(container.textContent).toContain("Count reviews can't load right now."); expect(countReason()).toBe(kept); expect(kept.value).toBe("Counted twice");
    await changed(); await pass(READ_LIMIT_MS); expect(countReason()).toBe(kept);
  });
  it("shows the unavailable state when nothing was listed, and drops the cards when access is lost", async () => {
    answer = (url) => url.includes("/workspaces") ? loaded(url) : Response.json({ scope: venue, proposals: [] }); await show(<TodayClient initialScope={venue} />);
    answer = never; await changed(); await pass(READ_LIMIT_MS); expect(container.textContent).toContain("Today can't load right now.");
    answer = loaded; await press("Try again"); expect(receiptReason()).not.toBeNull();
    answer = () => new Response(null, { status: 403 }); await changed(); await pass(0); expect(container.querySelector("article")).toBeNull();
  });
  it("reads nothing on reconnect while a reason is typed", async () => { await open(); await expectUntouched(receiptReason, "Wrong vintage"); });
  it("ends a stalled amounts check and a stalled cost, so each can be asked for again", async () => {
    answer = (url) => isCount(url) || url.includes("/workspaces") ? loaded(url)
      : Response.json({ scope: venue, proposals: [proposalView({ summary: { ...receipt.summary, hasCost: true } })] });
    await show(<TodayClient initialScope={venue} />);
    answer = never; await press("Show cost"); await press("Check the amounts");
    await pass(READ_LIMIT_MS);
    expect(container.textContent).toContain("The cost couldn’t load. Try again."); expect(container.textContent).not.toContain("Cost is not available to you.");
    expect(container.textContent).toContain("The amounts couldn’t load. Try again.");
    expect(button("Check the amounts").disabled).toBe(false); expect(button("Show cost").disabled).toBe(false);
    const costReads = () => sent.filter(({ url }) => url.includes("/cost?")); expect(costReads()).toHaveLength(1);
    answer = () => Response.json({ cost: { version: 1, id: receipt.id, cost: { costMinor: "1250", currency: "EUR", basis: "per_package" } } });
    await press("Show cost"); expect(costReads()).toHaveLength(2);
    expect(container.textContent).toContain("EUR 12.50 per package"); expect(container.textContent).not.toContain("The cost couldn’t load.");
  });
  it.each<[string, Reply, boolean]>([
    ["401", () => Response.json({}, { status: 401 }), true], ["403", () => Response.json({}, { status: 403 }), true],
    ["503", () => Response.json({}, { status: 503 }), false], ["unreadable", () => new Response("<html>"), false],
    ["network failure", () => { throw new TypeError("network"); }, false],
  ])("says the cost is not theirs to see only when the server refuses: %s", async (_name, reply, refused) => {
    await show(<ProposalCard proposal={proposalView({ summary: { ...receipt.summary, hasCost: true } })} scope={venue} onChange={vi.fn()} onRead={vi.fn()} />);
    answer = reply; await press("Show cost");
    expect(container.textContent!.includes("Cost is not available to you.")).toBe(refused);
    expect(container.textContent!.includes("The cost couldn’t load. Try again.")).toBe(!refused);
    expect([...container.querySelectorAll("button")].some((node) => node.textContent?.trim() === "Show cost")).toBe(!refused);
  });
});

describe("a reconnect beside other open entries", () => {
  it("leaves a collection form alone", async () => {
    answer = () => Response.json({ actorUserId: id(90), scope: { actorId: id(91), tenantId: id(1) }, tenantName: "Private cellar", locations: [], bottles: [], identities: [], photos: [] });
    await show(<CollectionClient selector={`?tenantId=${id(1)}`} />); await press("Grow your collection");
    await type(field("Producer"), "Half a name"); await expectUntouched(() => field("Producer"), "Half a name");
  });

  const stockList = { scope: adviceScope, title: "Venue", observedAt: "2026-10-11T12:00:00Z", canAssertFacts: true, providerStatus: "configured", candidates: [adviceCandidate] };
  const request = () => container.querySelector("textarea")!;
  it("leaves a discovery request alone", async () => {
    answer = () => Response.json(stockList); await show(<DiscoveryClient />);
    await type(request(), "Dinner"); await expectUntouched(request, "Dinner");
  });
  it("does not reload discovery over a request this browser could not save", async () => {
    answer = () => Response.json(stockList); await show(<DiscoveryClient />);
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
    await type(request(), "Held dinner"); full.mockRestore(); const before = JSON.stringify({ ...localStorage });
    answer = () => { throw new TypeError("network"); }; await show(<DiscoveryClient selectionQuery={`?tenantId=${id(1)}`} />);
    expect(container.textContent).toContain("This tab has unsaved work"); expect(container.textContent).not.toContain("Held dinner"); expect(container.querySelector("textarea")).toBeNull();
    const reads = sent.length; await reconnect(); expect(sent).toHaveLength(reads); expect(JSON.stringify({ ...localStorage })).toBe(before);
    answer = () => Response.json(stockList); await show(<DiscoveryClient />); expect(request().value).toBe("Held dinner");
  });
  it.each([[401, false], [403, false], [409, false], [503, true]])("reloads discovery after a %s answer: %s", async (status, reloads) => {
    answer = () => Response.json({}, { status }); await show(<DiscoveryClient />); const reads = sent.length;
    await reconnect(); expect(sent.length > reads).toBe(reloads);
  });

  const receivingScope = { actorUserId: id(90), businessId: id(1), businessName: "Business A", venueId: id(2), venueName: "Venue A", role: "staff" };
  const query = () => container.querySelector<HTMLInputElement>("#receiving-query")!;
  const receiving: Reply = (url) => url.includes("/catalog") ? Response.json({ scope: receivingScope, catalog: [] }) : Response.json({}, { status: 503 });
  async function openReceiving() { answer = receiving; await show(<ReceivingClient initialScope={{ businessId: id(1), venueId: id(2) }} />); await type(query(), "Clos"); }
  it("leaves a receiving search alone", async () => { await openReceiving(); await expectUntouched(query, "Clos"); });
  it("does not reload receiving while its access check is suspended over kept entries", async () => {
    await openReceiving();
    answer = never; await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
    await pass(READ_LIMIT_MS); expect(container.textContent).toContain("Your latest entries are kept on this screen.");
    const reads = sent.length; await reconnect(); expect(sent).toHaveLength(reads);
    answer = receiving; await press("Retry checking access"); expect(query().value).toBe("Clos"); expect(container.textContent).not.toContain("Keep this page open until");
  });
});

describe("Service and Count after a stalled start", () => {
  const stock: StockWorkspace = { actorUserId: id(90), scope, context: { businessName: "Business A", venueName: "Venue A" }, lots: [], bottles: [{ bottle, custodyLocationId: id(15), locationLabel: "Bin A5",
    identity: { wineId: bottle.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine", vintageKind: "year", vintageYear: 2021, volumeMl: 750 } }] };
  const venue = { businessId: scope.tenantId, venueId: scope.venueId };
  const granted = { contexts: [{ kind: "business", tenantId: scope.tenantId, tenantName: "Business A", venueId: scope.venueId, venueName: "Venue A", capabilities: { receive: true, correct: false, service: true, count: true, collection: false } }] };
  const working: Reply = (url) => Response.json(url.includes("/workspaces") ? granted : stock);
  const screens: [string, ReactElement, string][] = [
    ["Service", <ServiceClient key="service" initialScope={venue} />, '[data-bottle-action="pour"]'],
    ["Count", <CountClient key="count" initialScope={venue} />, '[aria-label="Count plan"]'],
  ];
  it.each(screens)("brings back both the stock and the actions in %s on reconnect", async (_name, screen, action) => {
    await show(<VenueAccessProvider>{screen}</VenueAccessProvider>); await pass(READ_LIMIT_MS);
    expect(container.textContent).toContain("Stock couldn’t load right now.");
    answer = working; await reconnect(); await pass(100);
    expect(container.querySelector(action)).not.toBeNull(); expect(container.textContent).not.toContain("We couldn’t check what you can do");
  });
  it.each([[401, false], [403, false], [503, true]])("checks access again on reconnect after a %s answer: %s", async (status, reloads) => {
    answer = (url) => url.includes("/workspaces") ? Response.json({}, { status }) : working(url);
    await show(<VenueAccessProvider>{screens[0][1]}</VenueAccessProvider>); expect(container.textContent).toContain("We couldn’t check what you can do");
    const reads = sent.length; await reconnect(); expect(sent.length > reads).toBe(reloads);
  });
  it("keeps a typed pour while only the access check is read again", async () => {
    answer = working; await show(<VenueAccessProvider>{screens[0][1]}</VenueAccessProvider>);
    await act(async () => container.querySelector<HTMLButtonElement>('[data-bottle-action="pour"]')!.click()); await pass(0);
    const amount = () => container.querySelector<HTMLInputElement>('input[inputmode="numeric"]'); await type(amount()!, "125");
    answer = (url) => url.includes("/workspaces") ? never() : working(url);
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); }); await pass(READ_LIMIT_MS);
    expect(container.textContent).toContain("We couldn’t check what you can do");
    answer = working; await reconnect(); await pass(100); expect(amount()?.value).toBe("125");
  });
});
