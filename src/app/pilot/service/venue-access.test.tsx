import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { readServiceForm, saveServiceForm } from "@/domains/custody/service-form";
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
    expect(note.textContent).toContain("Ask the restaurant’s owner");
    const link = note.querySelector("a")!;
    expect(link.textContent).toBe("Go to Receive stock");
    expect(link.getAttribute("href")).toBe(`/pilot/receiving?businessId=${scope.tenantId}&venueId=${scope.venueId}`);
    const heard = vi.fn();
    const refuse = (event: Event) => { heard((event as CustomEvent).detail); event.preventDefault(); };
    window.addEventListener("terroir:workspace-navigation", refuse);
    try {
      const press = (init: MouseEventInit = {}) => { const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init }); link.dispatchEvent(event); return event; };
      expect(press({ ctrlKey: true }).defaultPrevented).toBe(false);
      expect(heard).not.toHaveBeenCalled();
      expect(press().defaultPrevented).toBe(true);
      expect(heard).toHaveBeenCalledOnce();
    } finally { window.removeEventListener("terroir:workspace-navigation", refuse); }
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
    // The note says stock can be looked up below, so that section opens even when the answer comes after the page.
    expect(container.querySelector<HTMLDetailsElement>("details")?.open).toBe(true);
  });
  it("keeps an unanswered pour but never resends it once Service access is gone", async () => {
    let service = true; const sent: string[] = [];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") { sent.push(String(init.body)); throw new Error("lost"); }
      return url.startsWith("/api/pilot/workspaces") ? Response.json(contexts(service)) : Response.json(workspace);
    });
    vi.stubGlobal("fetch", fetch); await mount();
    await act(async () => container.querySelector<HTMLButtonElement>('[data-bottle-action="pour"]')!.click());
    await act(async () => { const input = container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "100"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    const retry = () => [...container.querySelectorAll("button")].find(button => button.textContent === "Check and send again")!;
    await vi.waitFor(() => expect(retry().disabled).toBe(false)); expect(sent).toHaveLength(1);
    const kept = JSON.stringify(localStorage);
    service = false; await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    await vi.waitFor(() => expect(container.textContent).toContain("You can’t record pours"));
    expect(retry().disabled).toBe(true); await act(async () => retry().click());
    expect(container.querySelector('[aria-label="Entries kept on this device"]')!.textContent).toContain("Pour, 100 ml · waiting for confirmation");
    expect(sent).toHaveLength(1); expect(container.textContent).toContain("sending it again needs Service access"); expect(JSON.stringify(localStorage)).toBe(kept);
  });
  it("lets someone who lost Service access see and remove what they had started, which frees moving bottles", async () => {
    const draft = { bottle, action: "pour" as const, amount: "75", reason: "", sameBottlePresent: false, preservationMethod: "none" as const };
    saveServiceForm(localStorage, { version: 1, actorUserId: workspace.actorUserId, scope, selectedId: bottle.bottleId, forms: { [bottle.bottleId]: draft } });
    const places = { actorUserId: workspace.actorUserId, scope, places: [{ placeId: id(11), parentId: null, kind: "venue", name: "Venue A", active: true }], permissions: { managePlaces: true, placeSealed: true } };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.startsWith("/api/pilot/workspaces") ? contexts(false) : url.startsWith("/api/pilot/places") ? places : workspace)));
    await mount();
    const kept = () => container.querySelector('[aria-label="Entries kept on this device"]');
    await vi.waitFor(() => expect(kept()?.textContent).toContain("Pour, 75 ml · not recorded"));
    const press = (text: string) => act(async () => [...container.querySelectorAll("button")].find(button => button.textContent?.trim() === text)!.click());
    await press("Places and moving bottles");
    const action = () => container.querySelector<HTMLSelectElement>('[aria-label="Place action"]');
    await vi.waitFor(() => expect(action()).not.toBeNull()); expect(action()!.disabled).toBe(true);
    await press("Remove entry");
    expect(kept()).toBeNull(); expect(readServiceForm(localStorage, workspace.actorUserId, scope)!.forms).toEqual({});
    await vi.waitFor(() => expect(action()!.disabled).toBe(false));
    expect(document.activeElement?.getAttribute("role")).toBe("status");
  });
  it("lets someone who may move sealed bottles, but not pour, choose one to move", async () => {
    const sealed = { ...bottle, status: "sealed", remainingMl: bottle.capturedCapacityMl }, root_ = id(11), bin = id(15), other = id(17);
    const place = (placeId: string, parentId: string | null, kind: string, name: string) => ({ placeId, parentId, kind, name, active: true });
    const places = { actorUserId: workspace.actorUserId, scope, places: [place(root_, null, "venue", "Venue A"), place(bin, root_, "bin", "Bin A5"), place(other, root_, "bin", "Bin B1")], permissions: { managePlaces: false, placeSealed: true } };
    const stock = { ...workspace, bottles: [{ ...workspace.bottles[0], bottle: sealed }] };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.startsWith("/api/pilot/workspaces") ? contexts(false) : url.startsWith("/api/pilot/places") ? places : stock)));
    await mount();
    const field = (label: string) => container.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`)!;
    const press = (text: string) => act(async () => [...container.querySelectorAll("button")].find(button => button.textContent?.trim() === text)!.click());
    const choose = (label: string, value: string) => act(async () => { const select = field(label); select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await press("Places and moving bottles"); await vi.waitFor(() => expect(field("Place action")).not.toBeNull());
    await choose("Place action", "move"); expect(field("Sealed bottle to move").options).toHaveLength(2);
    await choose("Sealed bottle to move", sealed.bottleId); await press("Use this bottle");
    expect(container.textContent).toContain(`Moving bottle ${sealed.bottleId.slice(-6)} from Bin A5`);
    expect(actions()).toHaveLength(0); expect(container.querySelector("form")).toBeNull();
  });
});
