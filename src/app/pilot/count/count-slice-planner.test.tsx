import { createHash, randomUUID } from "node:crypto";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { physicalRecoveryKey } from "@/domains/custody/physical-recovery";
import { countPlanKey, readCountPlan } from "@/domains/custody/count-plan-recovery";
import { physicalRequestSchema, canonicalPhysicalRequest } from "@/domains/custody/physical-request";
import { createCountPlan } from "@/domains/custody/count-plan";
import { CountClient } from "./count-client";
import { CountSlicePlanner } from "./count-slice-planner";

vi.mock("motion/react", () => {
  const element = (tag: string) => function Motion(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency,
      animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  }; return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});
const identity = { wineId: bottle.wineId, packageId: id(16), producerName: "Grower", wineName: "Repeated wine", vintageKind: "unknown" as const, vintageYear: null, volumeMl: 750 };
const workspace = (count = 1): StockWorkspace => ({ actorUserId: id(90), scope, context: { businessName: "Business", venueName: "Venue" }, lots: [],
  bottles: Array.from({ length: count }, (_, i) => ({ bottle: { ...bottle, bottleId: id(100 + i) }, custodyLocationId: id(15), locationLabel: "Repeated place", identity })) });
const roots: Root[] = [];
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear();
  vi.stubGlobal("crypto", { randomUUID, subtle: { digest: async (_name: string, bytes: ArrayBuffer) => Uint8Array.from(createHash("sha256").update(new Uint8Array(bytes)).digest()).buffer } });
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: () => true });
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function mount(element: ReactNode) { const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root); await act(async () => root.render(element)); return { container, root }; }
const beginButton = (container: HTMLElement) => [...container.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.startsWith("Start counting"))!;
async function review(container: HTMLElement) { await act(async () => container.querySelector<HTMLInputElement>('input[data-count-slice-review]')!.click()); }

describe("C10 review and controlled asynchronous boundaries", () => {
  it("requires explicit review and preserves the exact101-target plan when refreshed data changes", async () => {
    const start = vi.fn(); const data = workspace(101); const { container, root } = await mount(<CountSlicePlanner data={data} disabled={false} begin={start} retained={() => true} />);
    expect(beginButton(container).disabled).toBe(true); await act(async () => beginButton(container).click()); expect(start).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Part 1 of 2"); await review(container);
    const before = localStorage.getItem(countPlanKey(data.actorUserId, scope));
    await act(async () => beginButton(container).click()); expect(start).toHaveBeenCalledOnce(); expect(start.mock.calls[0][0].bottleIds).toHaveLength(100);
    const changed = workspace(1); changed.bottles[0].bottle.bottleId = id(900);
    await act(async () => root.render(<CountSlicePlanner data={changed} disabled={false} begin={start} retained={() => true} />));
    expect(localStorage.getItem(countPlanKey(data.actorUserId, scope))).toBe(before); expect(container.textContent).toContain("of 101 lines counted so far");
    expect(readCountPlan(localStorage, data.actorUserId, scope).plan?.slices[1].selector.bottleIds).toHaveLength(1);
  });
  it("counts sealed bottles by their place, so it only warns about stock that can’t be counted", async () => {
    const data = workspace(3);
    data.bottles[1].bottle = { ...data.bottles[1].bottle, status: "sealed", remainingMl: 750 };
    data.bottles[2].bottle = { ...data.bottles[2].bottle, status: "closed", remainingMl: 0 };
    const lot = { lotId: bottle.lotId, tenantId: scope.tenantId, venueId: scope.venueId, custodyLocationId: id(15), locationLabel: "Repeated place", packageCount: 1, packageVolumeMl: 750, materializedCount: 3, identity };
    data.lots = [lot];
    const { container } = await mount(<CountSlicePlanner data={data} disabled={false} begin={vi.fn()} retained={() => true} />);
    expect(container.textContent).toContain("0 of 2 lines counted so far");
    expect(container.textContent).toContain("This covers every open and sealed bottle Terroir has on record here.");
    expect(container.textContent).toContain("What’s in this count (2 lines)");
    expect(container.textContent).not.toMatch(/uncounted|Can’t be counted|parts of up to/);
    localStorage.clear();
    const other = { ...data, lots: [lot, { ...lot, lotId: id(70), materializedCount: 0 }] };
    const { container: second } = await mount(<CountSlicePlanner data={other} disabled={false} begin={vi.fn()} retained={() => true} />);
    expect(second.textContent).toContain("1 line can’t be counted here and stays uncounted, so this isn’t a count of the whole venue.");
    expect(second.textContent).toContain("Not set up yet");
  });
  it("refuses to change the plan when another tab started the count", async () => {
    const start = vi.fn(); const data = workspace(1); const { container } = await mount(<CountSlicePlanner data={data} disabled={false} begin={start} retained={() => false} />);
    const key = countPlanKey(data.actorUserId, scope); const before = localStorage.getItem(key);
    await review(container);
    expect(container.textContent).toContain("A count was started from another tab"); expect(localStorage.getItem(key)).toBe(before);
    expect(start).not.toHaveBeenCalled();
  });
  it("refuses to plan a new count when another tab started the count", async () => {
    const data = workspace(1); const done = createCountPlan(data, () => randomUUID(), "2026-12-11T10:00:00Z");
    const finished = { ...done, currentIndex: done.slices.length, slices: done.slices.map(slice => ({ ...slice, status: "complete" as const, sessionId: id(500), reviewed: true })) };
    const key = countPlanKey(data.actorUserId, scope); localStorage.setItem(key, JSON.stringify(finished)); const before = localStorage.getItem(key);
    const { container } = await mount(<CountSlicePlanner data={data} disabled={false} begin={vi.fn()} retained={() => false} />);
    const plan = [...container.querySelectorAll("button")].find(button => button.textContent === "Plan a new count from current stock")!;
    await act(async () => plan.click());
    expect(container.textContent).toContain("A count was started from another tab"); expect(localStorage.getItem(key)).toBe(before);
  });
  it("invalidates account generation while recovery SHA is held, before any POST or journal write", async () => {
    let user = id(90); const transport = vi.fn(async () => Response.json({ ...workspace(), actorUserId: user })); vi.stubGlobal("fetch", transport);
    const { container } = await mount(<CountClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />);
    await review(container); const before = localStorage.getItem(countPlanKey(id(90), scope)); const hold = deferred<ArrayBuffer>();
    vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(() => hold.promise);
    await act(async () => beginButton(container).click());
    user = id(91); await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    await act(async () => hold.resolve(new Uint8Array(32).buffer));
    expect(transport.mock.calls.some((call: unknown[]) => (call[1] as RequestInit | undefined)?.method === "POST")).toBe(false);
    expect(localStorage.getItem(physicalRecoveryKey(id(90), scope, "count"))).toBeNull(); expect(localStorage.getItem(countPlanKey(id(90), scope))).toBe(before);
  });
  it("keeps changed raw journal bytes after a delayed acknowledgement and never creates a form", async () => {
    const data = workspace(); const hold = deferred<void>(); let captured = "";
    const transport = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(data); captured = String(init.body); await hold.promise;
      const request = physicalRequestSchema.parse(JSON.parse(captured)); if (request.action !== "begin_count") throw new Error("fixture");
      return Response.json({ actorUserId: data.actorUserId, scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request),
        receipt: { version: 2, kind: "count_session", operationKey: request.operationKey, sessionId: id(500), cutoff: "2026-10-15T06:00:00Z", scope,
          bottles: [data.bottles[0].bottle], lots: [], display: { bottles: [{ bottleId: id(100), locationLabel: "Repeated place", wineName: "Repeated wine" }], lots: [] }, selector: request.command, replayed: false } });
    }); vi.stubGlobal("fetch", transport);
    const { container } = await mount(<CountClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />);
    await review(container); await act(async () => beginButton(container).click());
    const key = physicalRecoveryKey(data.actorUserId, scope, "count"); const changed = localStorage.getItem(key)! + "\n"; localStorage.setItem(key, changed);
    await act(async () => hold.resolve()); expect(localStorage.getItem(key)).toBe(changed);
    expect(container.querySelector('input[inputmode="numeric"]')).toBeNull(); expect(container.textContent).toContain("The saved count changed in another tab");
    expect(transport.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });
});
