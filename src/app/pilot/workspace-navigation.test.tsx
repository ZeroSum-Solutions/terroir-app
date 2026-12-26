import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { announcePilotSessionChange, requestPilotVisibilityCheck, requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { LANE_ENTRIES } from "./shell/lane-entries";
import { WorkspaceNavigation } from "./workspace-navigation";
import type { WorkspaceContext } from "@/domains/personas/workspace-context";

const route = vi.hoisted(() => ({ pathname: "/pilot/service", query: "", push: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname, useSearchParams: () => new URLSearchParams(route.query), useRouter: () => ({ push: route.push }) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
/** Off, as before any lane had a screen, unless a test turns them all on. The lanes' own flags change nothing here. */
const lanes = vi.hoisted(() => ({ ready: false }));
vi.mock("./shell/lane-entries", async (load) => {
  const real = await load<typeof import("./shell/lane-entries")>();
  return { LANE_ENTRIES: Object.fromEntries(Object.entries(real.LANE_ENTRIES).map(([name, entry]) => [name, { ...entry, get ready() { return lanes.ready; } }])) };
});
const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const venue: WorkspaceContext = { kind: "business", tenantId: id(1), tenantName: "Venue owner", venueId: id(2), venueName: "Dining room", capabilities: { receive: false, correct: false, service: true, count: false, collection: false } };
const fullVenue: WorkspaceContext = { ...venue, capabilities: { receive: true, correct: true, service: true, count: true, collection: false } };
const personal: WorkspaceContext = { kind: "personal", tenantId: id(3), tenantName: "Private owner", venueId: null, capabilities: { receive: false, correct: false, service: false, count: false, collection: true } };
const roots: Root[] = [];
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  lanes.ready = false;
  route.pathname = "/pilot/service"; route.query = `businessId=${venue.tenantId}&venueId=${venue.venueId}`; route.push.mockReset();
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });
/** The shell reads two things: these answers are the workspace reads in order, and the account read is always the same. */
function stubWorkspaces(...answers: (Response | Promise<Response>)[]) {
  const workspaces = vi.fn();
  for (const answer of answers) workspaces.mockReturnValueOnce(Promise.resolve(answer));
  vi.stubGlobal("fetch", vi.fn((url: string) => url === "/api/pilot/account" ? Promise.resolve(Response.json({ accountId: id(9), email: "person@example.test" })) : workspaces(url)));
}
/** Follows a link while a screen refuses to be left: was it stopped, and which address was asked about. */
async function followHeld(container: HTMLElement, words: string) {
  let destination: string | undefined;
  const hold = (event: Event) => { event.preventDefault(); destination = (event as CustomEvent<{ destination: string }>).detail.destination; };
  const click = new MouseEvent("click", { bubbles: true, cancelable: true });
  window.addEventListener("terroir:workspace-navigation", hold);
  await act(async () => { [...container.querySelectorAll("a")].find((link) => link.textContent === words)!.dispatchEvent(click); });
  window.removeEventListener("terroir:workspace-navigation", hold);
  return [click.defaultPrevented, destination];
}
async function mount() { const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root); await act(async () => root.render(<WorkspaceNavigation />)); return container; }

describe("authenticated workspace navigation", () => {
  it("shows Today first alongside only authorized business capabilities and preserves exact scope", async () => {
    stubWorkspaces(Response.json({ contexts: [venue, personal] }));
    const container = await mount();
    expect(container.querySelector('a[aria-current="page"]')?.getAttribute("href")).toBe(`/pilot/service?businessId=${venue.tenantId}&venueId=${venue.venueId}`);
    const labels = [...container.querySelectorAll("nav a")].map((link) => link.textContent);
    expect(labels).toEqual(["Today", "Service", "Discover", "Purchasing"]);
    expect(container.querySelector('nav a')?.getAttribute("href")).toBe(`/pilot/today?businessId=${venue.tenantId}&venueId=${venue.venueId}`);
    expect(container.querySelector('a[href*="tenantId="]')).toBeNull();
    expect(container.querySelectorAll('[data-testid="global-ask-trigger"]')).toHaveLength(1);
  });
  it("orders business tabs as Today, Service, Receive, Count, Discover and keeps Collection + Discover for personal", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(Response.json({ contexts: [fullVenue, personal] }))));
    const businessContainer = await mount();
    expect([...businessContainer.querySelectorAll("nav a")].map((link) => link.textContent))
      .toEqual(["Today", "Service", "Receive", "Count", "Discover", "Purchasing"]);

    route.pathname = "/pilot/collection";
    route.query = `tenantId=${personal.tenantId}`;
    const personalContainer = await mount();
    expect([...personalContainer.querySelectorAll("nav a")].map((link) => link.textContent))
      .toEqual(["Collection", "Discover"]);
  });
  it("exposes a subtle Sample tour link when signed out and leaves the tour to its own header", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
    const signedOut = await mount();
    expect(signedOut.querySelector('a[href="/pilot/tour"]')?.textContent).toBe("Sample tour");
    expect(signedOut.querySelector("nav")).toBeNull();
    expect(signedOut.querySelector('[data-testid="global-ask-trigger"]')).toBeNull();

    stubWorkspaces(Response.json({ contexts: [venue] }));
    route.pathname = "/pilot/tour";
    const tour = await mount();
    expect(tour.innerHTML).toBe("");
  });
  it("lets an unsafe recovery store cancel a workspace switch", async () => {
    stubWorkspaces(Response.json({ contexts: [venue, personal] }));
    const container = await mount();
    const refuse = (event: Event) => event.preventDefault(); window.addEventListener("terroir:workspace-navigation", refuse);
    try {
      await act(async () => { const select = container.querySelector("select")!; select.value = `personal:${personal.tenantId}:personal`; select.dispatchEvent(new Event("change", { bubbles: true })); });
      expect(route.push).not.toHaveBeenCalled();
    } finally { window.removeEventListener("terroir:workspace-navigation", refuse); }
  });
  it.each([["/pilot", "/pilot"], ["/pilot/service", "/pilot/collection"]])("on %s, switching workspace opens %s", async (pathname, opens) => {
    stubWorkspaces(Response.json({ contexts: [venue, personal] })); route.pathname = pathname;
    const container = await mount();
    expect(container.querySelector('a[href^="/pilot/start?"]')?.textContent).toBe("Personalize");
    await act(async () => { const select = container.querySelector("select")!; select.value = `personal:${personal.tenantId}:personal`; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(route.push).toHaveBeenCalledExactlyOnceWith(`${opens}?tenantId=${personal.tenantId}`);
  });
  it("keeps the focused section link mounted across same-session navigation", async () => {
    let resolve!: (response: Response) => void;
    stubWorkspaces(Response.json({ contexts: [venue] }), new Promise<Response>((done) => { resolve = done; }));
    const container = await mount(); const link = container.querySelector<HTMLAnchorElement>('nav a')!; link.focus();
    const root = roots[roots.length - 1]; route.pathname = "/pilot/count";
    await act(async () => root.render(<WorkspaceNavigation />));
    expect(container.querySelector('nav a')).toBe(link); expect(document.activeElement).toBe(link);
    await act(async () => resolve(Response.json({ contexts: [venue] })));
  });
  it("handles another tab's session change without publishing credentials", async () => {
    const channels: { onmessage: ((event: MessageEvent) => void) | null; close: () => void }[] = [];
    class Channel { onmessage: ((event: MessageEvent) => void) | null = null; close = vi.fn(); postMessage = vi.fn(); constructor() { channels.push(this); } }
    vi.stubGlobal("BroadcastChannel", Channel);
    let resolve!: (response: Response) => void;
    stubWorkspaces(Response.json({ contexts: [venue] }), new Promise<Response>((done) => { resolve = done; }));
    const container = await mount(); expect(container.textContent).toContain("Dining room");
    await act(async () => channels[0].onmessage?.(new MessageEvent("message", { data: { type: "session-changed", sender: "another-tab" } })));
    expect(container.textContent).not.toContain("Dining room");
    await act(async () => resolve(new Response(null, { status: 401 })));
  });
  it("removes private workspace labels immediately on session change while revalidation is pending", async () => {
    route.pathname = "/pilot/collection"; route.query = `tenantId=${personal.tenantId}`;
    let resolve!: (response: Response) => void;
    const pending = new Promise<Response>((done) => { resolve = done; });
    stubWorkspaces(Response.json({ contexts: [personal] }), pending);
    const container = await mount(); expect(container.textContent).toContain("Private owner");
    await act(async () => announcePilotSessionChange());
    expect(container.textContent).not.toContain("Private owner"); expect(container.querySelector("select")).toBeNull();
    await act(async () => resolve(new Response(null, { status: 401 })));
    expect(container.querySelector("nav")).toBeNull();
  });
  it("still hard-hides navigation labels on the bridge's soft visibility reason", async () => {
    let release!: (response: Response) => void;
    stubWorkspaces(Response.json({ contexts: [personal] }), new Promise<Response>(resolve => { release = resolve; }));
    route.pathname = "/pilot/collection"; route.query = `tenantId=${personal.tenantId}`;
    const container = await mount(); expect(container.textContent).toContain("Private owner");
    await act(async () => { Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" }); document.dispatchEvent(new Event("visibilitychange")); });
    expect(container.textContent).not.toContain("Private owner"); expect(container.querySelector("select")).toBeNull();
    await act(async () => release(Response.json({ contexts: [personal] }))); expect(container.textContent).toContain("Private owner");
  });
});

describe("consumer navigation once the lanes are ready", () => {
  const links = (container: HTMLElement, name: string) => [...container.querySelectorAll(`nav[aria-label="${name}"] a`)].map((link) => link.textContent);
  beforeEach(() => { lanes.ready = true; });

  it("gives a person five tabs and the places inside the open one", async () => {
    route.pathname = "/pilot/storage/unit"; route.query = `tenantId=${personal.tenantId}`;
    stubWorkspaces(Response.json({ contexts: [venue, personal] }));
    const container = await mount();
    expect(links(container, "Workspace sections")).toEqual(["Home", "Cellar", "Discover", "Inbox", "Me"]);
    expect(links(container, "Inside Cellar")).toEqual([LANE_ENTRIES.bottles.label, LANE_ENTRIES.storage.label, LANE_ENTRIES.label.label]);
    expect([...container.querySelectorAll('a[aria-current="page"]')].map((link) => link.textContent)).toEqual(["Cellar", LANE_ENTRIES.storage.label]);
  });
  it("keeps the row's room, with nothing in it to see, while the same person's access is checked again, and lets it go when signed out", async () => {
    route.pathname = "/pilot/storage"; route.query = `tenantId=${personal.tenantId}`;
    let answer!: (response: Response) => void;
    stubWorkspaces(Response.json({ contexts: [personal] }), new Promise<Response>((done) => { answer = done; }));
    const container = await mount();
    const held = () => container.querySelector<HTMLElement>('nav[aria-label="Inside Cellar"]')?.dataset.held;
    expect(held()).toBe("false");
    await act(async () => { requestPilotVisibilityCheck(); });
    expect([held(), container.querySelector(".shell-tabs")]).toEqual(["true", null]);
    await act(async () => { answer(new Response(null, { status: 401 })); });
    expect(held()).toBeUndefined();
    expect(readFileSync(resolve("src/app/pilot/shell/tab-sections.module.css"), "utf8")).toContain('.sections[data-held="true"] { visibility: hidden; }');
  });
  it.each<[string, () => void]>([["someone else may be signed in", () => announcePilotSessionChange()], ["the person goes to a page without a row", () => { route.pathname = "/pilot/account"; requestPilotVisibilityCheck(); }]])("keeps no room when %s", async (_what, change) => {
    route.pathname = "/pilot/storage"; route.query = `tenantId=${personal.tenantId}`;
    stubWorkspaces(Response.json({ contexts: [personal] }), new Promise<Response>(() => {}), new Promise<Response>(() => {}));
    const container = await mount();
    await act(async () => { change(); });
    expect(container.querySelector('nav[aria-label="Inside Cellar"]')).toBeNull();
  });
  it("leaves the restaurant's own navigation as it is", async () => {
    stubWorkspaces(Response.json({ contexts: [fullVenue, personal] }));
    const container = await mount();
    expect([...container.querySelectorAll("nav a")].map((link) => link.textContent)).toEqual(["Today", "Service", "Receive", "Count", "Discover", "Purchasing"]);
  });
  it.each([["signed out", 401], ["signed in with no workspace", 403]])("lets a visitor look round when %s", async (_who, status) => {
    route.pathname = "/pilot/clubs"; route.query = "";
    stubWorkspaces(new Response(null, { status }));
    const container = await mount();
    expect(links(container, "Look around")).toEqual(["Discover", "Producers", "Clubs", "Learn"]);
    expect(container.querySelector('a[aria-current="page"]')?.getAttribute("href")).toBe("/pilot/clubs");
    expect(container.textContent).not.toContain("Workspace navigation is unavailable");
  });
  it("marks the place a visitor is in from a page below it", async () => {
    route.pathname = "/pilot/clubs/event"; route.query = "";
    stubWorkspaces(new Response(null, { status: 401 }));
    const container = await mount();
    expect([...container.querySelectorAll('a[aria-current="page"]')].map((link) => link.textContent)).toEqual(["Clubs"]);
  });
  it.each<[string, () => Response | Promise<Response>]>([["is being read", () => new Promise<Response>(() => {})], ["can't be read", () => new Response(null, { status: 503 })]])("offers no visitor's places while the workspace %s", async (_state, answer) => {
    route.pathname = "/pilot/clubs"; route.query = "";
    stubWorkspaces(answer());
    const container = await mount();
    expect(container.querySelector('nav[aria-label="Look around"]')).toBeNull();
  });
  it("shows a person with a restaurant and a cellar as themselves on a consumer link that names no workspace", async () => {
    route.pathname = "/pilot/wines"; route.query = "id=example";
    stubWorkspaces(Response.json({ contexts: [venue, personal] }));
    const container = await mount();
    expect(links(container, "Workspace sections")).toEqual(["Home", "Cellar", "Discover", "Inbox", "Me"]);
    expect(container.querySelector('a[aria-current="page"]')?.getAttribute("href")).toBe(`/pilot/wines?tenantId=${personal.tenantId}`);
  });
  it.each([
    ["a restaurant page names none", "/pilot/service", ""],
    ["a consumer link names one they can't open", "/pilot/wines", `tenantId=${id(8)}`],
  ])("still asks which workspace when %s", async (_when, pathname, query) => {
    route.pathname = pathname; route.query = query;
    stubWorkspaces(Response.json({ contexts: [venue, personal] }));
    const container = await mount();
    expect(container.querySelector(".shell-tabs")).toBeNull();
    expect(links(container, "Choose a workspace")).toHaveLength(2);
  });
  it("asks before leaving through a tab, with the link's own address", async () => {
    route.pathname = "/pilot/feed"; route.query = `tenantId=${personal.tenantId}`;
    stubWorkspaces(Response.json({ contexts: [personal] }));
    const container = await mount();
    expect(await followHeld(container, "Discover")).toEqual([true, `/pilot/wines?tenantId=${personal.tenantId}`]);
  });
  it.each([
    ["to another wine goes, because the sheet stays", "/pilot/wines?id=a", "/pilot/wines?id=b", true],
    ["is stopped where the person's own cellar would replace a workspace they can't open", `/pilot/wines?tenantId=${id(8)}`, "/pilot/wines?id=b", false],
    ["to another page is stopped, because the venue was picked for this page", `/pilot/wines?tenantId=${personal.tenantId}`, `/pilot/feed?tenantId=${personal.tenantId}`, false],
    ["to a page without a workspace is stopped", `/pilot/service?businessId=${venue.tenantId}&venueId=${venue.venueId}`, "/pilot", false],
  ])("with a question typed in Ask, a move %s", async (_what, from, to, goes) => {
    [route.pathname, route.query] = from.split("?");
    stubWorkspaces(Response.json({ contexts: [venue, personal] }));
    const container = await mount();
    const press = async (words: string) => act(async () => { [...container.querySelectorAll("button")].find((button) => button.textContent?.includes(words))!.click(); });
    await press("Ask Terroir");
    if (route.pathname !== "/pilot/service") await press("Dining room"); // a venue's own page asks about that venue
    const box = container.querySelector<HTMLInputElement>('input[placeholder^="Ask about"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, "Half a thought"); box.dispatchEvent(new Event("input", { bubbles: true })); });
    let went: boolean | undefined;
    act(() => { went = requestWorkspaceNavigation(to); });
    expect(went).toBe(goes);
  });
});
