import { createHash, randomUUID } from "node:crypto";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { freezePhysicalRequest, physicalRecoveryKey, retainPhysicalOutcome } from "@/domains/custody/physical-recovery";
import { countPlanKey, readCountPlan, saveCountPlan } from "@/domains/custody/count-plan-recovery";
import { physicalRequestSchema, canonicalPhysicalRequest } from "@/domains/custody/physical-request";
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
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); localStorage.clear(); vi.unstubAllGlobals(); });
async function mount(element: ReactNode) { const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root); await act(async () => root.render(element)); return { container, root }; }
const beginButton = (container: HTMLElement) => [...container.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.startsWith("Start counting"))!;
const press = (container: HTMLElement, text: string) => { const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === text); if (!found) throw new Error(`Missing button ${text}`); return found; };
async function review(container: HTMLElement) { await act(async () => container.querySelector<HTMLInputElement>('input[data-count-slice-review]')!.click()); }

describe("C10 review and controlled asynchronous boundaries", () => {
  it("requires explicit review and preserves the exact101-target plan when refreshed data changes", async () => {
    const start = vi.fn(); const data = workspace(101); const { container, root } = await mount(<CountSlicePlanner data={data} stockCurrent disabled={false} begin={start} />);
    expect(beginButton(container).disabled).toBe(true); await act(async () => beginButton(container).click()); expect(start).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Part 1 of 2"); await review(container);
    const before = localStorage.getItem(countPlanKey(data.actorUserId, scope));
    await act(async () => beginButton(container).click()); expect(start).toHaveBeenCalledOnce(); expect(start.mock.calls[0][0].bottleIds).toHaveLength(100);
    const changed = workspace(1); changed.bottles[0].bottle.bottleId = id(900);
    await act(async () => root.render(<CountSlicePlanner data={changed} stockCurrent disabled={false} begin={start} />));
    expect(localStorage.getItem(countPlanKey(data.actorUserId, scope))).toBe(before); expect(container.textContent).toContain("of 101 lines counted so far");
    expect(readCountPlan(localStorage, data.actorUserId, scope).plan?.slices[1].selector.bottleIds).toHaveLength(1);
  });
  it("counts sealed bottles by their place, so it only warns about stock that can’t be counted", async () => {
    const data = workspace(3);
    data.bottles[1].bottle = { ...data.bottles[1].bottle, status: "sealed", remainingMl: 750 };
    data.bottles[2].bottle = { ...data.bottles[2].bottle, status: "closed", remainingMl: 0 };
    const lot = { lotId: bottle.lotId, tenantId: scope.tenantId, venueId: scope.venueId, custodyLocationId: id(15), locationLabel: "Repeated place", packageCount: 1, packageVolumeMl: 750, materializedCount: 3, identity };
    data.lots = [lot]; data.unlistedBottles = 0;
    const { container } = await mount(<CountSlicePlanner data={data} stockCurrent disabled={false} begin={vi.fn()} />);
    expect(container.textContent).toContain("0 of 2 lines counted so far");
    expect(container.textContent).toContain("This covers every open and sealed bottle Terroir has on record here.");
    expect(container.textContent).toContain("What’s in this count (2 lines)");
    expect(container.textContent).not.toMatch(/uncounted|Can’t be counted|parts of up to/);
    localStorage.clear();
    const other = { ...data, lots: [lot, { ...lot, lotId: id(70), materializedCount: 0 }] };
    const { container: second } = await mount(<CountSlicePlanner data={other} stockCurrent disabled={false} begin={vi.fn()} />);
    expect(second.textContent).toContain("1 line can’t be counted here and stays uncounted, so this isn’t a count of the whole venue.");
    expect(second.textContent).toContain("Not set up yet");
    localStorage.clear();
    const unchecked = { ...data, lots: [lot, { ...lot, lotId: id(70), packageCount: 0, materializedCount: 0, setUpBefore: null }] };
    const { container: third } = await mount(<CountSlicePlanner data={unchecked as StockWorkspace} stockCurrent disabled={false} begin={vi.fn()} />);
    expect(third.textContent).toContain("Couldn’t check whether bottles of this delivery were set up before"); expect(third.textContent).not.toContain("Not set up yet");
  });
  it("says how much of the venue the plan covers only as far as stock was checked", async () => {
    const show = async (data: StockWorkspace) => { localStorage.clear(); return (await mount(<CountSlicePlanner data={data} stockCurrent disabled={false} begin={vi.fn()} />)).container.textContent; };
    expect(await show({ ...workspace(), unlistedBottles: 4 })).toContain("Terroir also has 4 bottles at a place this page can’t show, for example one that was switched off, so this isn’t a count of the whole venue.");
    for (const unchecked of [workspace(), { ...workspace(), unlistedBottles: null }]) {
      const said = await show(unchecked); expect(said).toContain("couldn’t be checked"); expect(said).not.toContain("on record here");
    }
  });
  it("claims nothing about the whole venue from stock that isn’t the latest", async () => {
    const data = { ...workspace(), unlistedBottles: 0 }, { container, root } = await mount(<CountSlicePlanner data={data} stockCurrent={false} disabled begin={vi.fn()} />);
    expect(container.textContent).toContain("isn’t the latest"); expect(container.textContent).not.toContain("on record here");
    await act(async () => root.render(<CountSlicePlanner data={data} stockCurrent disabled={false} begin={vi.fn()} />)); expect(container.textContent).toContain("on record here");
  });
  it("stops claiming everything when stock changed after the plan was saved, and keeps the plan", async () => {
    const all = "This covers every open and sealed bottle Terroir has on record here.", key = countPlanKey(id(90), scope);
    const { container, root } = await mount(<CountSlicePlanner data={{ ...workspace(6), unlistedBottles: 0 }} stockCurrent disabled={false} begin={vi.fn()} />);
    expect(container.textContent).toContain(all); await review(container); const saved = localStorage.getItem(key);
    const fresh = { ...workspace(10), unlistedBottles: 0 }; fresh.bottles = fresh.bottles.slice(1);
    await act(async () => root.render(<CountSlicePlanner data={fresh} stockCurrent disabled={false} begin={vi.fn()} />));
    expect(container.textContent).not.toContain(all); expect(container.textContent).toContain("Stock now has 4 lines this plan doesn’t count");
    expect(container.textContent).toContain("1 line still to count has changed since the plan was made"); expect(localStorage.getItem(key)).toBe(saved);
  });
  it("keeps the plan while its start waits for an answer in another tab", async () => {
    const data = workspace(), { container } = await mount(<CountSlicePlanner data={data} stockCurrent disabled={false} begin={vi.fn()} />); await review(container);
    const key = countPlanKey(id(90), scope), saved = localStorage.getItem(key), slice = readCountPlan(localStorage, id(90), scope).plan!.slices[0];
    const request = physicalRequestSchema.parse({ version: 1, actorUserId: id(90), scope, operationKey: slice.beginOperationKey, action: "begin_count", command: slice.selector });
    freezePhysicalRequest(localStorage, "count", request, null); retainPhysicalOutcome(localStorage, "count", request, "uncertain");
    await review(container); expect(localStorage.getItem(key)).toBe(saved); expect(container.textContent).toContain("This count is being started, here or in another tab");
  });
  it("offers nothing that takes a part out of the plan before its start is answered: another tab may be sending it", async () => {
    const { container, root } = await mount(<CountSlicePlanner data={{ ...workspace(101), unlistedBottles: 0 }} stockCurrent disabled={false} begin={vi.fn()} />); await review(container);
    const buttons = () => [...container.querySelectorAll("button")].map(button => button.textContent); expect(buttons()).toEqual(["Start counting (100 lines)"]);
    await act(async () => root.render(<CountSlicePlanner data={{ ...workspace(105), unlistedBottles: 0 }} stockCurrent disabled={false} begin={vi.fn()} />));
    expect(container.textContent).toContain("Stock now has 4 lines this plan doesn’t count"); expect(buttons()).toEqual(["Start counting (100 lines)"]);
    expect(container.textContent).toContain("Finish the parts of this plan, then plan a new count to take the changes in.");
  });
  it("says the device is full instead of asking to finish parts that are finished", async () => {
    const data = workspace(), { container } = await mount(<CountSlicePlanner data={data} stockCurrent disabled={false} begin={vi.fn()} />); await review(container);
    const saved = readCountPlan(localStorage, id(90), scope); saveCountPlan(localStorage, { ...saved.plan!, currentIndex: 1, slices: [{ ...saved.plan!.slices[0], status: "complete", sessionId: id(5) }] }, saved.raw);
    const { container: second } = await mount(<CountSlicePlanner data={data} stockCurrent disabled={false} begin={vi.fn()} />), backing = window.localStorage;
    vi.spyOn(window, "localStorage", "get").mockReturnValue({ getItem: backing.getItem.bind(backing), removeItem: backing.removeItem.bind(backing), setItem: () => { throw new DOMException("full", "QuotaExceededError"); } } as unknown as Storage);
    await act(async () => press(second, "Plan a new count from current stock").click());
    expect(second.textContent).toContain("no room left"); expect(second.textContent).not.toContain("Finish or set aside every part");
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
