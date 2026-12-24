import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MotionGlobalConfig } from "motion/react";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { StockLot, StockWorkspace } from "@/domains/custody/stock-read";
import { emitProposalChanged } from "@/lib/pilot/assistant-events";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, mount } from "@/test/render";
import { LiveCellar } from "./live-cellar";

const transport = vi.hoisted(() => ({ load: vi.fn(), read: vi.fn(), leave: vi.fn() }));
vi.mock("../service/physical-client-api", async (original) => ({ ...await original<object>(), loadStock: transport.load }));
vi.mock("@/lib/pilot/read-fetch", () => ({ readFetch: transport.read }));
vi.mock("@/lib/pilot/navigation-events", async (original) => ({ ...await original<object>(), requestWorkspaceNavigation: transport.leave }));
// Vitest imports a photo as a plain path, so next/image has no size to read.
vi.mock("next/image", () => ({ default: () => null }));

const identity = { wineId: bottle.wineId, packageId: id(16), producerName: "Grower", wineName: "Cuvée", vintageKind: "year" as const, vintageYear: 2021, volumeMl: 750 };
const lot = (packageCount: number): StockLot => ({ lotId: bottle.lotId, tenantId: scope.tenantId, venueId: scope.venueId, custodyLocationId: id(30), locationLabel: "Bar",
  packageCount, packageVolumeMl: 750, materializedCount: 0, identity });
const stock = (count: number): StockWorkspace => ({ actorUserId: id(90), scope, context: { businessName: "Business", venueName: "Venue" }, bottles: [], lots: [lot(count)],
  observation: { startedAt: "2026-10-14T12:00:00.000Z", completedAt: "2026-10-14T12:00:02.000Z", consistency: "multiquery" } });
const may = (service: boolean, count: boolean) => transport.read.mockResolvedValue(Response.json({ contexts: [{ kind: "business", tenantId: scope.tenantId, tenantName: "Business", venueId: scope.venueId, venueName: "Venue",
  capabilities: { receive: false, correct: false, service, count, collection: false } }] }));
const total = (from: Element) => from.querySelector("h1 .sr-only")?.textContent;
const links = (from: Element) => [...from.querySelectorAll("a")].map((item) => item.textContent);

// happy-dom reports a cancelled animation as an unhandled error, which a browser does not.
MotionGlobalConfig.skipAnimations = true;
beforeEach(() => {
  transport.load.mockReset(); transport.leave.mockReset().mockReturnValue(false); may(true, true);
  vi.spyOn(window, "matchMedia").mockImplementation((media) => ({ media, matches: true, onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true }));
});
afterEach(async () => { await cleanup(); vi.restoreAllMocks(); });

it("reads stock again when Ask changes it at this venue, and not for another one", async () => {
  transport.load.mockResolvedValueOnce({ kind: "loaded", data: stock(4) }).mockResolvedValueOnce({ kind: "loaded", data: stock(3) });
  const container = await mount(<LiveCellar />);
  expect(total(container)).toBe("4");
  await act(async () => emitProposalChanged({ businessId: scope.tenantId, venueId: id(77) }));
  expect(transport.load).toHaveBeenCalledTimes(1);
  await act(async () => emitProposalChanged({ businessId: scope.tenantId, venueId: scope.venueId }));
  expect(total(container)).toBe("3");
});
it("offers only what this person may do here", async () => {
  transport.load.mockResolvedValue({ kind: "loaded", data: stock(4) }); may(false, true);
  expect(links(await mount(<LiveCellar />))).toEqual(["Count stock"]);
});
it("lets a click for a new tab through without asking to leave", async () => {
  transport.load.mockResolvedValue({ kind: "loaded", data: stock(4) });
  const container = await mount(<LiveCellar />);
  const link = container.querySelector("a")!;
  container.addEventListener("click", (event) => event.preventDefault());
  link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));
  expect(transport.leave).not.toHaveBeenCalled();
});
it("gives a way to refresh, not a number, when the records disagree", async () => {
  const split = stock(4); split.lots.push({ ...lot(1), custodyLocationId: id(31), locationLabel: "Wall", identity: { ...identity, wineName: "Another" } });
  transport.load.mockResolvedValueOnce({ kind: "loaded", data: split }).mockResolvedValueOnce({ kind: "loaded", data: stock(4) });
  const container = await mount(<LiveCellar />);
  expect(total(container)).toBeUndefined();
  await act(async () => [...container.querySelectorAll("button")].find((item) => item.textContent === "Refresh stock")!.click());
  expect(total(container)).toBe("4");
});

it("lets the first screen grow, so a short phone scrolls to the buttons instead of losing them", async () => {
  transport.load.mockResolvedValue({ kind: "loaded", data: stock(4) });
  const hero = (await mount(<LiveCellar />)).querySelector("h1")!.parentElement!;
  expect(hero.className).toContain("min-h-");
  expect(hero.className).not.toMatch(/(^|[\s:])h-|overflow-hidden/);
  const card = hero.lastElementChild!;
  expect(card.querySelectorAll("a").length).toBeGreaterThan(0);
  expect(card.className).not.toMatch(/(^|[\s:])absolute/);
});
it("says the figures may be old once they are a minute old, and not before", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  try {
    vi.setSystemTime("2026-10-14T12:00:03.000Z");
    transport.load.mockResolvedValue({ kind: "loaded", data: stock(4) });
    const container = await mount(<LiveCellar />);
    const refresh = () => [...container.querySelectorAll("button")].filter((item) => item.textContent === "Refresh stock").length;
    expect(refresh()).toBe(0);
    await act(async () => { vi.advanceTimersByTime(75_000); });
    expect(container.textContent).toContain("This may be out of date.");
    expect(refresh()).toBe(1);
  } finally { vi.useRealTimers(); }
});
it("closes an open rack while access is checked again, so the way back in can be reached", async () => {
  transport.load.mockResolvedValueOnce({ kind: "loaded", data: stock(4) }).mockReturnValue(new Promise(() => {}));
  const container = await mount(<LiveCellar />);
  await act(async () => container.querySelector<HTMLButtonElement>("button[class*='group']")!.click());
  expect(container.querySelector("dialog h2")?.textContent).toBe("Bar, 4 sealed");
  await act(async () => requestPilotVisibilityCheck());
  expect(container.textContent).toContain("Checking your access again");
  expect(container.querySelector("dialog")).toBeNull();
});
it("shows where focus lands, and holds the racks still for reduced motion", async () => {
  transport.load.mockResolvedValue({ kind: "loaded", data: stock(4) });
  const container = await mount(<LiveCellar />);
  expect(container.querySelector("h1")!.className).not.toContain("outline-none");
  const hovers = [...container.querySelectorAll("[class*='group-hover:']")].flatMap((item) => item.getAttribute("class")!.split(" ")).filter((name) => /group-hover:.*(translate|scale)/.test(name));
  expect(hovers.length).toBeGreaterThan(0);
  expect(hovers.every((name) => name.startsWith("motion-safe:"))).toBe(true);
  await act(async () => container.querySelector<HTMLButtonElement>("button.group, .group button, button[class*='group']")!.click());
  expect(document.activeElement?.tagName).toBe("H2");
  expect(document.activeElement?.className).not.toContain("outline-none");
  expect(readFileSync(join(process.cwd(), "src/app/pilot/red-field/red-field.css"), "utf8")).not.toMatch(/outline:\s*(none|0)\b/);
});

const refreshButtons = (from: ParentNode) => [...from.querySelectorAll("button")].filter((item) => item.textContent === "Refresh stock");
it("keeps the out-of-date line and Refresh stock inside an open rack", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  try {
    vi.setSystemTime("2026-10-14T12:00:03.000Z");
    transport.load.mockResolvedValue({ kind: "loaded", data: stock(4) });
    const container = await mount(<LiveCellar />);
    await act(async () => { vi.advanceTimersByTime(75_000); });
    await act(async () => container.querySelector<HTMLButtonElement>("button[class*='group']")!.click());
    const sheet = container.querySelector("dialog")!;
    expect(sheet.textContent).toContain("This may be out of date.");
    expect(refreshButtons(sheet)).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});
it("offers Refresh stock after a failed refresh even when stock came with no server time", async () => {
  const bare = { ...stock(4), observation: undefined };
  transport.load.mockResolvedValueOnce({ kind: "loaded", data: bare }).mockResolvedValueOnce({ kind: "unavailable" });
  const container = await mount(<LiveCellar />);
  await act(async () => emitProposalChanged({ businessId: scope.tenantId, venueId: scope.venueId }));
  expect(container.textContent).toContain("Stock couldn’t refresh");
  expect(refreshButtons(container)).toHaveLength(1);
});
it("says the stock time is unknown, in the hero and in an open rack, when stock came with no server time", async () => {
  transport.load.mockResolvedValue({ kind: "loaded", data: { ...stock(4), observation: undefined } });
  const container = await mount(<LiveCellar />);
  expect(container.textContent).toContain("Stock time unknown.");
  await act(async () => container.querySelector<HTMLButtonElement>("button[class*='group']")!.click());
  expect(container.querySelector("dialog")!.textContent).toContain("Stock time unknown.");
});
it("explains the refresh button in a settled rack when another rack is unsettled", async () => {
  const wall = { ...lot(1), lotId: id(41), custodyLocationId: id(31), locationLabel: "Wall", identity: { ...identity, packageId: id(17) } };
  const data = { ...stock(4), lots: [lot(4), wall, { ...wall, lotId: id(42), locationLabel: "Wall racks" }] };
  transport.load.mockResolvedValue({ kind: "loaded", data });
  const container = await mount(<LiveCellar />);
  expect(container.textContent).toContain("Some stock changed while this was loading.");
  const settled = [...container.querySelectorAll<HTMLButtonElement>("button[class*='group']")].find((tile) => tile.textContent?.includes("Bar"))!;
  await act(async () => settled.click());
  const sheet = container.querySelector("dialog")!;
  expect(sheet.textContent).toContain("Some stock changed while this was loading.");
  expect(refreshButtons(sheet)).toHaveLength(1);
});
const statusLines = (from: Element) => [...from.querySelectorAll('[role="status"]')].map((item) => item.textContent);
it("shows one line, not two, in a settled rack when another rack is unsettled and the figures are old", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  try {
    vi.setSystemTime("2026-10-14T12:00:03.000Z");
    const wall = { ...lot(1), lotId: id(41), custodyLocationId: id(31), locationLabel: "Wall", identity: { ...identity, packageId: id(17) } };
    transport.load.mockResolvedValue({ kind: "loaded", data: { ...stock(4), lots: [lot(4), wall, { ...wall, lotId: id(42), locationLabel: "Wall racks" }] } });
    const container = await mount(<LiveCellar />);
    await act(async () => { vi.advanceTimersByTime(75_000); });
    const settled = [...container.querySelectorAll<HTMLButtonElement>("button[class*='group']")].find((tile) => tile.textContent?.includes("Bar"))!;
    await act(async () => settled.click());
    const sheet = container.querySelector("dialog")!;
    expect(statusLines(sheet)).toEqual(["Some stock changed while this was loading."]);
    expect(refreshButtons(sheet)).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});
it("shows that old stock is refreshing in an open rack, and does not restart the read on another tap", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  try {
    vi.setSystemTime("2026-10-14T12:00:03.000Z");
    transport.load.mockResolvedValueOnce({ kind: "loaded", data: stock(4) }).mockReturnValue(new Promise(() => {}));
    const container = await mount(<LiveCellar />);
    await act(async () => { vi.advanceTimersByTime(75_000); });
    await act(async () => container.querySelector<HTMLButtonElement>("button[class*='group']")!.click());
    const sheet = container.querySelector("dialog")!;
    await act(async () => refreshButtons(sheet)[0].click());
    expect(transport.load).toHaveBeenCalledTimes(2);
    expect(statusLines(sheet)).toEqual(["Refreshing…"]);
    expect(refreshButtons(sheet)[0].disabled).toBe(true);
    await act(async () => refreshButtons(sheet)[0].click());
    expect(transport.load).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});
