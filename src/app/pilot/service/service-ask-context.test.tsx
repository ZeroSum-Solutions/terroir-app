import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { bottle, id, scope, secondBottle } from "@/domains/custody/fixtures.test-helper";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { useAssistantEntity } from "@/lib/pilot/assistant-entity";
import { ServiceClient } from "./service-client";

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
  expect(onScreen()).toMatchObject({ ...venue, kind: "bottle", id: bottle.bottleId, label: "Wine, 2021, Bin A5" });
  await choose(secondBottle.bottleId);
  expect(onScreen()).toMatchObject({ kind: "bottle", id: secondBottle.bottleId });
  await render(false);
  expect(onScreen()).toBeNull();
});
