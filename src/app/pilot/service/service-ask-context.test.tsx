import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { bottle, id, scope, secondBottle } from "@/domains/custody/fixtures.test-helper";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { useAssistantEntity } from "@/lib/pilot/assistant-entity";
import { ServiceClient } from "./service-client";
import { VenueAccessProvider } from "./venue-access";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency,
      animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const workspace: StockWorkspace = { actorUserId: id(90), scope, context: { businessName: "Business A", venueName: "Venue A" }, lots: [],
  bottles: [bottle, secondBottle].map((physical) => ({ bottle: physical, custodyLocationId: id(15), locationLabel: "Bin A5",
    identity: { wineId: physical.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine", vintageKind: "year", vintageYear: 2021, volumeMl: physical.capturedCapacityMl } })) };
const venue = { businessId: scope.tenantId, venueId: scope.venueId };
let container: HTMLDivElement;
let root: Root;
function Ask() { return <output data-ask>{JSON.stringify(useAssistantEntity(venue))}</output>; }
const onScreen = () => JSON.parse(container.querySelector("[data-ask]")!.textContent!) as unknown;
const render = (service: boolean) => act(async () => root.render(<><Ask />{service ? <ServiceClient initialScope={venue} /> : null}</>));
const choose = (bottleId: string) => act(async () => container.querySelector<HTMLButtonElement>(`[data-bottle-id="${bottleId}"] [data-bottle-action="history"]`)!.click());

beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(workspace)));
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("tells Ask Terroir which bottle is chosen in Service, until the screen is left", async () => {
  await render(true);
  expect(onScreen()).toBeNull();
  await choose(bottle.bottleId);
  expect(onScreen()).toMatchObject({ ...venue, kind: "bottle", id: bottle.bottleId, label: `Wine, 2021, Bin A5, bottle ${bottle.bottleId.slice(-6)}` });
  await choose(secondBottle.bottleId);
  expect(onScreen()).toMatchObject({ kind: "bottle", id: secondBottle.bottleId, label: `Wine, 2021, Bin A5, bottle ${secondBottle.bottleId.slice(-6)}` });
  await render(false);
  expect(onScreen()).toBeNull();
});

it("leaves the bottle reference out when no other bottle here has the same words", async () => {
  const [one, two] = workspace.bottles;
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...workspace, bottles: [one, { ...two, locationLabel: "Rack 2" }] })));
  await render(true);
  await choose(bottle.bottleId);
  expect(onScreen()).toMatchObject({ id: bottle.bottleId, label: "Wine, 2021, Bin A5" });
});

const access = (service: boolean) => Response.json({ contexts: [{ kind: "business", tenantId: scope.tenantId, tenantName: "Business A", venueId: scope.venueId, venueName: "Venue A",
  capabilities: { receive: true, correct: true, service, count: true, collection: false } }] });
const renderWithAccess = () => act(async () => root.render(<><Ask /><VenueAccessProvider><ServiceClient initialScope={venue} /></VenueAccessProvider></>));

it.each(["still loading", "failed"])("names no bottle while the page is hidden for an access check, with stock %s", async (how) => {
  let stock: () => Response | Promise<Response> = () => Response.json(workspace), workspaces = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => { if (!url.startsWith("/api/pilot/workspaces")) return stock(); workspaces++; return access(true); }));
  await renderWithAccess();
  await vi.waitFor(() => expect(container.querySelector("[data-bottle-id]")).not.toBeNull());
  await choose(bottle.bottleId);
  expect(onScreen()).toMatchObject({ id: bottle.bottleId });
  const waiting: ((response: Response) => void)[] = [];
  stock = () => how === "failed" ? Response.json({}, { status: 503 }) : new Promise<Response>((resolve) => { waiting.push(resolve); });
  const before = workspaces;
  await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
  await vi.waitFor(() => expect(workspaces).toBeGreaterThan(before));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(container.textContent).toContain("Checking your access again");
  expect(onScreen()).toBeNull();
  stock = () => Response.json(workspace);
  await act(async () => how === "failed" ? [...container.querySelectorAll("button")].find((item) => item.textContent === "Check access again")!.click() : waiting.forEach((land) => land(Response.json(workspace))));
  await vi.waitFor(() => expect(onScreen()).toMatchObject({ id: bottle.bottleId }));
});

it("names a sealed bottle picked to be moved by someone who can't pour", async () => {
  const sealed = { ...workspace, bottles: workspace.bottles.map((row) => ({ ...row, bottle: { ...row.bottle, status: "sealed" as const, remainingMl: row.bottle.capturedCapacityMl } })) };
  const places = { actorUserId: workspace.actorUserId, scope, places: [{ placeId: id(11), parentId: null, kind: "venue", name: "Venue A", active: true }], permissions: { managePlaces: true, placeSealed: true } };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.startsWith("/api/pilot/workspaces") ? access(false) : Response.json(url.startsWith("/api/pilot/places") ? places : sealed)));
  await renderWithAccess();
  const press = (text: string) => act(async () => [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === text)!.click());
  await vi.waitFor(() => expect(container.textContent).toContain("You can’t record pours"));
  await press("Places and moving bottles");
  const pick = (label: string, value: string) => act(async () => { const select = container.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`)!; select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
  await vi.waitFor(() => expect(container.querySelector('[aria-label="Place action"]:not([disabled])')).not.toBeNull());
  await pick("Place action", "move");
  expect(onScreen()).toBeNull();
  await pick("Sealed bottle to move", bottle.bottleId);
  expect(onScreen()).toMatchObject({ kind: "bottle", id: bottle.bottleId });
});
