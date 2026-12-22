import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { ServiceClient } from "./service-client";
import { VenueAccessProvider } from "./venue-access";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotion(props: Record<string, unknown>) {
    const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, animate: _a, transition: _t, whileTap: _w, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});
const workspace: StockWorkspace = { actorUserId: id(90), scope, context: { businessName: "Business A", venueName: "Venue A" }, lots: [],
  bottles: [{ bottle, custodyLocationId: id(15), locationLabel: "Bin A5",
    identity: { wineId: bottle.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine", vintageKind: "year", vintageYear: 2021, volumeMl: 750 } }] };
const caps = (service: boolean) => ({ receive: true, correct: false, service, count: false, collection: false });
const contexts = (service: boolean) => ({ contexts: [{ kind: "business", tenantId: scope.tenantId, tenantName: "Business A", venueId: scope.venueId, venueName: "Venue A", capabilities: caps(service) }] });
let root: Root; let container: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function transport(workspaces: () => Promise<Response>) {
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => url.startsWith("/api/pilot/workspaces") ? workspaces() : Response.json(workspace));
  vi.stubGlobal("fetch", fetch); return fetch;
}
const mount = () => act(async () => root.render(<VenueAccessProvider><ServiceClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} /></VenueAccessProvider>));
const actions = () => container.querySelectorAll("[data-bottle-action]");
const posts = (fetch: ReturnType<typeof transport>) => fetch.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST");

describe("service access on the screen", () => {
  it("shows pour actions only once the venue grants Service", async () => {
    const fetch = transport(async () => Response.json(contexts(true))); await mount();
    expect(container.querySelector(`[data-bottle-id="${bottle.bottleId}"] [data-bottle-action="pour"]`)).not.toBeNull();
    expect(container.textContent).not.toContain("You can’t");
    expect(posts(fetch)).toHaveLength(0);
  });
  it("explains a missing Service grant, offers a way to what the person can do and keeps stock view-only", async () => {
    const fetch = transport(async () => Response.json(contexts(false))); await mount();
    expect(actions()).toHaveLength(0); expect(container.querySelector("form")).toBeNull();
    expect(container.querySelector('[aria-label="Open bottles"]')).toBeNull();
    const note = container.querySelector('[aria-label="Your access"]')!;
    expect(note.textContent).toContain("You can’t record pours, waste, or open and close bottles here");
    expect(note.textContent).toContain("Ask a manager");
    const link = note.querySelector("a")!;
    expect(link.textContent).toBe("Go to Receive stock");
    expect(link.getAttribute("href")).toBe(`/pilot/receiving?businessId=${scope.tenantId}&venueId=${scope.venueId}`);
    expect(container.textContent).not.toMatch(/Set up received bottles/);
    expect(container.querySelector<HTMLDetailsElement>("details")?.open).toBe(true);
    expect(container.textContent).toContain("Every wine here");
    expect(posts(fetch)).toHaveLength(0);
  });
  it("offers no action while access is still being checked", async () => {
    transport(() => new Promise<Response>(() => {})); await mount();
    expect(actions()).toHaveLength(0);
    expect(container.textContent).toContain("Checking what you can do here…");
  });
  it("lets the person check again when the access read fails", async () => {
    let ok = false;
    transport(async () => ok ? Response.json(contexts(true)) : new Response("{}", { status: 503 })); await mount();
    expect(actions()).toHaveLength(0);
    ok = true;
    const again = [...container.querySelectorAll("button")].find(button => button.textContent === "Check again")!;
    await act(async () => again.click());
    expect(actions().length).toBeGreaterThan(0);
  });
  it("hides actions at once after a session change until the new access read lands", async () => {
    let answer: (value: Response) => void = () => {}; let calls = 0;
    transport(() => ++calls === 1 ? Promise.resolve(Response.json(contexts(true))) : new Promise<Response>(resolve => { answer = resolve; }));
    await mount(); expect(actions().length).toBeGreaterThan(0);
    await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    expect(container.querySelectorAll("[data-bottle-action]")).toHaveLength(0);
    await act(async () => answer(Response.json(contexts(false))));
    expect(actions()).toHaveLength(0); expect(container.textContent).toContain("You can’t record pours");
  });
});
