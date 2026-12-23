import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { announcePilotSessionChange, requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { WorkspaceNavigation } from "./workspace-navigation";
import type { WorkspaceContext } from "@/domains/personas/workspace-context";

const route = vi.hoisted(() => ({ pathname: "/pilot/service", query: "", push: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname, useSearchParams: () => new URLSearchParams(route.query), useRouter: () => ({ push: route.push }) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const venue: WorkspaceContext = { kind: "business", tenantId: id(1), tenantName: "Venue owner", venueId: id(2), venueName: "Dining room", capabilities: { receive: false, correct: false, service: true, count: false, collection: false } };
const fullVenue: WorkspaceContext = { ...venue, capabilities: { receive: true, correct: true, service: true, count: true, collection: false } };
const personal: WorkspaceContext = { kind: "personal", tenantId: id(3), tenantName: "Private owner", venueId: null, capabilities: { receive: false, correct: false, service: false, count: false, collection: true } };
const roots: Root[] = [];
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  route.pathname = "/pilot/service"; route.query = `businessId=${venue.tenantId}&venueId=${venue.venueId}`; route.push.mockReset();
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });
/** The shell reads two things: these answers are the workspace reads in order, and the account read is always the same. */
function stubWorkspaces(...answers: (Response | Promise<Response>)[]) {
  const workspaces = vi.fn();
  for (const answer of answers) workspaces.mockReturnValueOnce(Promise.resolve(answer));
  vi.stubGlobal("fetch", vi.fn((url: string) => url === "/api/pilot/account" ? Promise.resolve(Response.json({ accountId: id(9), email: "person@example.test" })) : workspaces(url)));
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
  it("exposes a subtle Sample tour link when signed out and omits global Ask on /pilot/tour and /pilot/design", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
    const signedOut = await mount();
    expect(signedOut.querySelector('a[href="/pilot/tour"]')?.textContent).toBe("Sample tour");
    expect(signedOut.querySelector("nav")).toBeNull();
    expect(signedOut.querySelector('[data-testid="global-ask-trigger"]')).toBeNull();

    stubWorkspaces(Response.json({ contexts: [venue] }));
    route.pathname = "/pilot/tour";
    const tour = await mount();
    expect(tour.querySelector('[data-testid="global-ask-trigger"]')).toBeNull();
    expect(tour.querySelector('a[href="/pilot/tour"]')).toBeNull();

    route.pathname = "/pilot/design";
    const design = await mount();
    expect(design.innerHTML).toBe("");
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
  it("names a venue added after its first read once the page asks for another check", async () => {
    const terrace: WorkspaceContext = { ...venue, venueId: id(4), venueName: "Terrace" };
    stubWorkspaces(Response.json({ contexts: [venue] }), Response.json({ contexts: [venue, terrace] }));
    route.pathname = "/pilot/setup";
    const container = await mount();
    const named = () => container.querySelector("header")!.getAttribute("data-has-venue");
    expect(named()).toBe("true");
    route.query = `businessId=${terrace.tenantId}&venueId=${terrace.venueId}`;
    await act(async () => roots[roots.length - 1].render(<WorkspaceNavigation />));
    expect(named()).toBe("false");
    await act(async () => requestPilotVisibilityCheck());
    expect(named()).toBe("true");
    expect(container.textContent).toContain("Terrace");
  });
});
