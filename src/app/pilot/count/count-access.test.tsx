import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { countFormKey, freshCountForm, saveCountForm } from "@/domains/custody/count-form";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { VenueAccessProvider } from "../service/venue-access";
import { CountClient } from "./count-client";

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
const contexts = (count: boolean) => ({ contexts: [{ kind: "business", tenantId: scope.tenantId, tenantName: "Business A", venueId: scope.venueId, venueName: "Venue A",
  capabilities: { receive: true, correct: false, service: false, count, collection: false } }] });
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
const mount = () => act(async () => root.render(<VenueAccessProvider><CountClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} /></VenueAccessProvider>));
const buttonNamed = (text: string) => [...container.querySelectorAll("button")].find(item => item.textContent?.trim() === text) ?? null;
const posts = (fetch: ReturnType<typeof transport>) => fetch.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST");

describe("count access on the screen", () => {
  it("offers starting a count once the venue grants Stock count", async () => {
    transport(async () => Response.json(contexts(true))); await mount();
    expect(container.querySelector('[aria-label="Count plan"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Your access"]')).toBeNull();
    expect(container.querySelector('[aria-current="step"]')?.textContent).toContain("Start a count");
  });
  it.each([[true, 1], [false, 0]])("links back to Service only for someone who can use it (%s)", async (service, links) => {
    const answer = contexts(true); answer.contexts[0]!.capabilities.service = service;
    transport(async () => Response.json(answer)); await mount();
    expect([...container.querySelectorAll("a")].filter(link => link.textContent === "Back to Service")).toHaveLength(links);
  });
  it("explains a missing Stock count grant with a way back and offers no count action", async () => {
    const fetch = transport(async () => Response.json(contexts(false))); await mount();
    const note = container.querySelector('[aria-label="Your access"]')!;
    expect(note.textContent).toContain("You can’t count stock here");
    expect(note.querySelector("a")?.textContent).toBe("Go to Receive stock");
    expect(container.querySelector('[aria-label="Count plan"]')).toBeNull();
    expect(container.querySelector('[aria-current="step"]')).toBeNull();
    expect(container.querySelector("input[data-count-slice-review]")).toBeNull();
    expect(buttonNamed("Record count")).toBeNull();
    expect(posts(fetch)).toHaveLength(0);
  });
  it("keeps a saved count readable but locked without the grant, and never clears it", async () => {
    saveCountForm(localStorage, freshCountForm(workspace.actorUserId, { version: 1, kind: "count_session", sessionId: id(50), operationKey: id(51), scope,
      cutoff: "2026-10-11T23:00:00Z", bottles: [bottle], lots: [] }));
    const saved = localStorage.getItem(countFormKey(workspace.actorUserId, scope));
    const fetch = transport(async () => Response.json(contexts(false))); await mount();
    const input = container.querySelector<HTMLInputElement>("input[data-count-key]")!;
    expect(input).not.toBeNull(); expect(input.disabled).toBe(true);
    expect(container.querySelector<HTMLInputElement>("input[data-count-review-key]")!.disabled).toBe(true);
    expect(container.querySelector('[aria-label="Finish the count"]')).toBeNull();
    expect(buttonNamed("Record count")).toBeNull(); expect(buttonNamed("Discard this count and start over")).toBeNull();
    expect(localStorage.getItem(countFormKey(workspace.actorUserId, scope))).toBe(saved);
    expect(posts(fetch)).toHaveLength(0);
  });
  it("offers nothing to start while access is still being checked", async () => {
    transport(() => new Promise<Response>(() => {})); await mount();
    expect(container.textContent).toContain("Checking what you can do here");
    expect(container.querySelector('[aria-label="Count plan"]')).toBeNull();
  });
});
