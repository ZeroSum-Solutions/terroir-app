import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { AvailabilityPanel } from "./availability-panel";

vi.mock("motion/react", () => ({ motion: { button: (props: Record<string, unknown>) => {
  const { children, whileTap: _tap, transition: _transition, ...dom } = props;
  return createElement("button", dom, children as ReactNode);
} } }));
const observation = { startedAt: "2026-10-14T12:00:00.000Z", completedAt: "2026-10-14T12:00:02.000Z", consistency: "multiquery" as const };
const identity = { wineId: bottle.wineId, packageId: id(16), producerName: "Long Grower Name", wineName: "Same Wine", vintageKind: "non_vintage" as const, vintageYear: null, volumeMl: 750 };
const data: StockWorkspace = { actorUserId: id(90), scope, observation, context: { businessName: "Business", venueName: "Venue" },
  bottles: [{ bottle, custodyLocationId: id(30), locationLabel: "Same bin name", identity }],
  lots: [{ lotId: bottle.lotId, tenantId: scope.tenantId, venueId: scope.venueId, custodyLocationId: id(31),
    locationLabel: "Same bin name", packageCount: 5, materializedCount: 1, packageVolumeMl: 750, identity }] };
let root: Root; let container: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers(); vi.setSystemTime(new Date(observation.completedAt));
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });
const freshness = () => container.querySelector('[aria-label="Availability freshness"]')!.textContent;
describe("read-only observed availability panel", () => {
  it("shows separate exact places, unknown versus observed zero, units and multiquery time without any writer", async () => {
    const refresh = vi.fn(); const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    await act(async () => root.render(<AvailabilityPanel data={data} refresh={refresh} />));
    const rows = [...container.querySelectorAll("li")];
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain(id(30)); expect(rows[1].textContent).toContain(id(31));
    expect(rows[0].textContent).toContain("Unknown"); expect(rows[0].textContent).toContain("400 ml");
    expect(rows[1].textContent).toContain("Sealed packages5"); expect(rows[1].textContent).toContain("Open bottles0");
    expect(container.textContent).toContain("Records may change during these separate queries");
    expect(container.querySelectorAll("time")).toHaveLength(2);
    const button = container.querySelector("button")!;
    expect(button.className).toContain("min-h-11"); expect(button.className).toContain("focus-ring"); expect(button.dataset.motion).toBe("none");
    await act(async () => button.click()); expect(refresh).toHaveBeenCalledOnce(); expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
  it("ages a current observation, labels failed refresh stale and missing time unavailable", async () => {
    await act(async () => root.render(<AvailabilityPanel data={data} refresh={vi.fn()} />));
    expect(freshness()).toContain("Current observation");
    await act(async () => vi.advanceTimersByTime(60_000)); expect(freshness()).toContain("Stale observation");
    await act(async () => root.render(<AvailabilityPanel data={data} refresh={vi.fn()} readState="stale" />));
    expect(freshness()).toContain("Stale observation"); expect(container.querySelectorAll("li")).toHaveLength(2);
    await act(async () => root.render(<AvailabilityPanel data={{ ...data, observation: undefined }} refresh={vi.fn()} />));
    expect(freshness()).toContain("Observation time unavailable");
  });
  it("shows refreshing separately, preserves values and prevents repeated refresh", async () => {
    await act(async () => root.render(<AvailabilityPanel data={data} refresh={vi.fn()} readState="refreshing" />));
    expect(freshness()).toContain("previous observation"); expect(container.querySelector("button")!.disabled).toBe(true);
    expect(container.textContent).toContain("400 ml");
  });
  it("keeps empty and conflicting observations distinct from a known zero", async () => {
    await act(async () => root.render(<AvailabilityPanel data={{ ...data, bottles: [], lots: [] }} refresh={vi.fn()} />));
    expect(container.textContent).toContain("does not establish zero"); expect(container.querySelectorAll("li")).toHaveLength(0);
    const bad = { ...data, bottles: [data.bottles[0], data.bottles[0]] };
    await act(async () => root.render(<AvailabilityPanel data={bad} refresh={vi.fn()} />));
    expect(freshness()).toContain("Availability unavailable"); expect(container.querySelectorAll("li")).toHaveLength(0);
    const zero = { ...data, bottles: [], lots: [{ ...data.lots[0], packageCount: 0 }] };
    await act(async () => root.render(<AvailabilityPanel data={zero} refresh={vi.fn()} />));
    expect(container.textContent).toContain("0 · observed zero");
  });
});


it("resamples the clock on a new observation between periodic ticks", async () => {
  await act(async () => root.render(<AvailabilityPanel data={data} refresh={vi.fn()} />));
  vi.setSystemTime(new Date("2026-10-14T12:00:12.000Z"));
  const updated={...data,observation:{...observation,startedAt:"2026-10-14T12:00:10.000Z",completedAt:"2026-10-14T12:00:12.000Z"}};
  await act(async () => root.render(<AvailabilityPanel data={updated} refresh={vi.fn()} />));
  expect(freshness()).toContain("Current observation"); expect(freshness()).not.toContain("Stale");
});
