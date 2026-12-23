import { createHash, randomUUID } from "node:crypto";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { canonicalPhysicalRequest, physicalRequestSchema } from "@/domains/custody/physical-request";
import { countFormKey, readCountForm } from "@/domains/custody/count-form";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { readCountReviews } from "./count-progress";
import { CountFastEntryControls, CountRecentStrip } from "./count-fast-entry-controls";
import { CountClient } from "./count-client";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency,
      animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});

const roots: Root[] = [];
const identity = { wineId: bottle.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine",
  vintageKind: "year" as const, vintageYear: 2021, volumeMl: 750 };
const workspace: StockWorkspace = { actorUserId: id(90), scope, context: { businessName: "Business A", venueName: "Venue A" },
  bottles: [{ bottle, custodyLocationId: id(15), locationLabel: "Bin A5", identity },
    { bottle: { ...bottle, bottleId: id(32), lotId: id(30), status: "sealed", remainingMl: 750, stateVersion: 0 }, custodyLocationId: id(31), locationLabel: "Bin B1", identity }],
  lots: [{ lotId: id(30), tenantId: scope.tenantId, venueId: scope.venueId, custodyLocationId: id(31),
    locationLabel: "Bin B1", packageCount: 6, packageVolumeMl: 750, materializedCount: 1, identity }] };
const sent: string[] = [];
const transport = vi.fn(async (_url: string, init?: RequestInit) => {
  if (init?.method !== "POST") return Response.json(workspace);
  sent.push(String(init.body));
  const request = physicalRequestSchema.parse(JSON.parse(String(init.body)));
  if (request.action !== "begin_count" || request.command.version !== 2) throw new Error("fixture");
  return Response.json({ actorUserId: request.actorUserId, scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request),
    receipt: { version: 2, selector: request.command, display: { bottles: [{ bottleId: bottle.bottleId, locationLabel: "Bin A5", wineName: "Wine" }],
      lots: request.command.lotLocations.map(pair => ({ ...pair, locationLabel: "Bin B1", wineName: "Wine" })) }, kind: "count_session",
    operationKey: request.operationKey, sessionId: id(50), scope, replayed: false, cutoff: "2026-10-11T23:00:00Z", bottles: [bottle],
    lots: request.command.lotLocations.map(pair => ({ ...pair, packageCount: 6, postingVersion: 2 })) } });
});

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("crypto", { randomUUID, subtle: { digest: async (_algorithm: string, input: ArrayBuffer) => Uint8Array.from(createHash("sha256").update(new Uint8Array(input)).digest()).buffer } });
  vi.stubGlobal("fetch", transport); sent.length = 0; localStorage.clear();
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.innerHTML = ""; vi.restoreAllMocks(); localStorage.clear(); vi.unstubAllGlobals();
});

async function render(node: ReactNode) {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root); await act(async () => root.render(node)); return { container, root };
}
function named(container: ParentNode, name: string) {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.getAttribute("aria-label") === name || item.textContent?.trim() === name);
  if (!found) throw new Error(`Missing button ${name}`); return found;
}
function starting(container: ParentNode, prefix: string) {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].filter(item => item.getAttribute("aria-label")?.startsWith(prefix));
  if (found.length !== 1) throw new Error(`Expected one button starting ${prefix}`); return found[0];
}
async function tap(element: HTMLElement) { await act(async () => element.click()); }
const lotInput = (container: ParentNode) => container.querySelector<HTMLInputElement>(`input[data-count-key="lot:${id(30)}:${id(31)}"]`)!;
const bottleInput = (container: ParentNode) => container.querySelector<HTMLInputElement>(`input[data-count-key="bottle:${bottle.bottleId}"]`)!;

describe("CountFastEntryControls", () => {
  it("renders sealed steps as non-submitting buttons, clamps and keeps an explicit zero", async () => {
    const onValue = vi.fn(); const submit = vi.fn((event: Event) => event.preventDefault());
    const { container } = await render(<form onSubmit={event => submit(event.nativeEvent)}><CountFastEntryControls kind="lot" max={1000} value="5" subject="Wine at Bin B1" disabled={false} onValue={onValue} /></form>);
    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.map(item => item.textContent)).toEqual(["-1", "+1", "+6", "+12", "Set 0"]);
    for (const item of buttons) { expect(item.getAttribute("type")).toBe("button"); expect(item.className).toContain("min-h-11"); expect(item.getAttribute("aria-label")).toContain("Wine at Bin B1"); }
    for (const item of buttons) await tap(item);
    expect(onValue.mock.calls.map(call => call[0])).toEqual(["4", "6", "11", "17", "0"]); expect(submit).not.toHaveBeenCalled();
  });
  it("disables steps that don’t fit in full, and everything when input is disabled", async () => {
    const view = (value: string, disabled = false, max = 1000) => <CountFastEntryControls kind="lot" max={max} value={value} subject="S" disabled={disabled} onValue={() => undefined} />;
    const { container, root } = await render(view("0"));
    const state = () => [...container.querySelectorAll("button")].map(item => item.disabled);
    expect(state()).toEqual([true, false, false, false, false]);
    await act(async () => root.render(view("1000"))); expect(state()).toEqual([false, true, true, true, false]);
    await act(async () => root.render(view("995"))); expect(state()).toEqual([false, false, true, true, false]);
    await act(async () => root.render(view("", false))); expect(state()).toEqual([true, false, false, false, false]);
    await act(async () => root.render(view("3", true))); expect(state()).toEqual([true, true, true, true, true]);
  });
  it("shows bottle presets with their whole ml and steps by tenths", async () => {
    const onValue = vi.fn();
    const { container } = await render(<CountFastEntryControls kind="bottle" max={750} value="375" subject="Wine at Bin A5" disabled={false} onValue={onValue} />);
    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.map(item => item.textContent)).toEqual(["Empty · 0 ml", "1/4 · 188 ml", "1/2 · 375 ml", "3/4 · 563 ml", "Full · 750 ml", "Previous tenth · 300 ml", "Next tenth · 450 ml"]);
    expect(named(container, "3/4 · 563 ml for Wine at Bin A5").getAttribute("type")).toBe("button");
    for (const item of buttons) await tap(item);
    expect(onValue.mock.calls.map(call => call[0])).toEqual(["0", "188", "375", "563", "750", "300", "450"]);
  });
  it("disables tenth steps at empty and full", async () => {
    const view = (value: string) => <CountFastEntryControls kind="bottle" max={1500} value={value} subject="S" disabled={false} onValue={() => undefined} />;
    const { container, root } = await render(view("0"));
    expect(named(container, "Previous tenth · 0 ml for S").disabled).toBe(true); expect(named(container, "Next tenth · 150 ml for S").disabled).toBe(false);
    expect(named(container, "1/4 · 375 ml for S")).toBeTruthy();
    await act(async () => root.render(view("1500")));
    expect(named(container, "Previous tenth · 1350 ml for S").disabled).toBe(false); expect(named(container, "Next tenth · 1500 ml for S").disabled).toBe(true);
  });
});

describe("CountRecentStrip", () => {
  it("renders nothing without entries, disambiguates tails, focuses visible inputs, and clears hidden warnings when visibility returns", async () => {
    const empty = await render(<CountRecentStrip entries={[]} />); expect(empty.container.innerHTML).toBe("");
    const entries = [
      { key: "lot:a", wine: "Wine", place: "Bin", value: "6", unit: "pkg" as const, tail: "…00000001" },
      { key: "gone", wine: "Wine", place: "Bin", value: "6", unit: "pkg" as const, tail: "…00000002" },
    ];
    const { container, root } = await render(<><input data-count-key="lot:a" /><CountRecentStrip entries={entries} visibleKeys={new Set(["lot:a"])} /></>);
    expect(container.textContent).toContain("Wine · 6 sealed");
    await tap(named(container, "Go to Wine at Bin, ref …00000001, entered 6 sealed"));
    expect(document.activeElement).toBe(container.querySelector('input[data-count-key="lot:a"]'));
    await tap(named(container, "Go to Wine at Bin, ref …00000002, entered 6 sealed"));
    expect(container.textContent).toContain("hidden by the current filters");
    await act(async () => root.render(<><input data-count-key="lot:a" /><input data-count-key="gone" /><CountRecentStrip entries={entries} visibleKeys={new Set(["lot:a", "gone"])} /></>));
    expect(container.textContent).not.toContain("hidden by the current filters");
    await act(async () => root.render(<><input data-count-key="lot:a" disabled /><CountRecentStrip entries={entries} visibleKeys={new Set(["lot:a"])} disabled /></>));
    expect([...container.querySelectorAll("button")].every(item => item.disabled)).toBe(true);
  });
});

describe("fast entry on the count screen", () => {
  it("retains every tap before the next one, survives a remount and never marks a review", async () => {
    const first = await render(<CountClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />);
    const review = document.querySelector<HTMLInputElement>("input[data-count-slice-review]"); if (review && !review.checked) await tap(review);
    await tap([...first.container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.startsWith("Start counting"))!);
    expect(lotInput(first.container).value).toBe("6"); expect(bottleInput(first.container).value).toBe("400");
    const stored = () => readCountForm(localStorage, workspace.actorUserId, scope)!;
    const lotKey = `${id(30)}:${id(31)}`;
    await tap(starting(first.container, "+6 sealed bottles for Producer Wine · 2021 · 750 ml at Bin B1, ref …"));
    expect(stored().sealedTargets[lotKey]).toBe("12");
    await tap(starting(first.container, "-1 sealed bottle for Producer Wine · 2021 · 750 ml at Bin B1, ref …"));
    expect(stored().sealedTargets[lotKey]).toBe("11");
    await tap(starting(first.container, "1/2 · 375 ml for Producer Wine · 2021 · 750 ml at Bin A5, ref …"));
    expect(stored().openTargets[bottle.bottleId]).toBe("375");
    expect([...first.container.querySelectorAll<HTMLInputElement>("input[data-count-review-key]")].every(input => !input.checked)).toBe(true);
    expect(readCountReviews(localStorage, stored())).toEqual({});
    expect(first.container.textContent).toContain("Producer Wine · 2021 · 750 ml · 375 ml"); expect(first.container.textContent).toContain("Producer Wine · 2021 · 750 ml · 11 sealed");
    expect(sent).toHaveLength(1);
    const raw = localStorage.getItem(countFormKey(workspace.actorUserId, scope));
    await act(async () => first.root.unmount()); roots.splice(roots.indexOf(first.root), 1);
    const second = await render(<CountClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />);
    expect(localStorage.getItem(countFormKey(workspace.actorUserId, scope))).toBe(raw);
    expect(lotInput(second.container).value).toBe("11"); expect(bottleInput(second.container).value).toBe("375");
    expect(second.container.textContent).not.toContain("Recently entered");
    expect(sent).toHaveLength(1);
  });
});
