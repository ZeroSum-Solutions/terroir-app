import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { canonicalServicePayload, previewServiceCommand } from "@/domains/custody/physical-command";
import { canonicalPhysicalRequest, physicalRequestSchema } from "@/domains/custody/physical-request";
import { ServiceClient } from "../service-client";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency, animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});
let root: Root, container: HTMLElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear();
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const press = (text: string) => act(async () => [...container.querySelectorAll("button")].find(item => item.textContent?.trim() === text)!.click());
const type = (label: string, value: string) => act(async () => { const input = [...container.querySelectorAll("form label")].find(item => item.textContent?.startsWith(label))!.querySelector("input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
const losses = () => [...container.querySelectorAll("details")].find(item => item.querySelector("summary")?.textContent?.startsWith("Losses and comps"))!.textContent!;

it("asks for losses only when days are chosen, and says they are behind once waste is recorded here", async () => {
  let current = bottle, asked = 0;
  const identity = { wineId: bottle.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine", vintageKind: "year", vintageYear: 2021, volumeMl: bottle.capturedCapacityMl };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const request = physicalRequestSchema.parse(JSON.parse(String(init.body))); if (request.action !== "service") throw new Error("fixture");
      current = previewServiceCommand(request.command, bottle, scope);
      return Response.json({ actorUserId: id(90), scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request),
        receipt: { version: 1, kind: "physical_service", ...scope, operationKey: request.operationKey, canonicalPayload: canonicalServicePayload(request.command), eventId: id(21), replayed: false, postState: current } });
    }
    if (url.startsWith("/api/pilot/service/losses")) { asked++; const query = new URL(url, "http://localhost").searchParams; return Response.json({ version: 1, actorUserId: id(90), scope, from: query.get("from"), to: query.get("to"), entryCount: 0, totals: [], entries: [], truncated: false }); }
    return Response.json({ actorUserId: id(90), scope, context: { businessName: "Business A", venueName: "Venue A" }, lots: [], bottles: [{ bottle: current, custodyLocationId: id(15), locationLabel: "Bin A5", identity }] });
  }));
  await act(async () => root.render(<ServiceClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />));
  expect(asked).toBe(0); await press("Today"); expect(losses()).toContain("Nothing was recorded as lost");
  await act(async () => container.querySelector<HTMLButtonElement>(`[data-bottle-id="${bottle.bottleId}"] [data-bottle-action="waste"]`)!.click());
  await type("Amount wasted", "50"); await type("Why was it wasted?", "Dropped glass"); expect(losses()).not.toContain("out of date");
  await press("Record waste"); await vi.waitFor(async () => { await act(async () => {}); expect(losses()).toContain("may be out of date"); });
  await press("Load again"); expect(losses()).not.toContain("out of date"); expect(asked).toBe(2);
});
