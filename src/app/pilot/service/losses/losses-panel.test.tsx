import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { id, scope } from "@/domains/custody/fixtures.test-helper";
import { lastDays, rangeOf } from "./losses-client-api";
import { LossesPanel } from "./losses-panel";

vi.mock("motion/react", () => ({ motion: { button: (props: Record<string, unknown>) => {
  const { children, whileTap: _tap, transition: _transition, ...dom } = props; return createElement("button", dom, children as ReactNode);
} } }));
let root: Root, container: HTMLDivElement;
beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(<LossesPanel actorUserId={id(90)} scope={scope} />));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
/** Opens a folded section, as pressing its heading does. */
const unfold = (heading: string) => act(async () => { const item = [...container.querySelectorAll("details")].find(row => row.querySelector("summary")!.textContent!.startsWith(heading))!; item.open = true; item.dispatchEvent(new Event("toggle")); });
/** What can be read: nothing that is folded away. */
const shown = () => { const copy = container.cloneNode(true) as HTMLElement; for (const item of copy.querySelectorAll("details:not([open])")) for (const child of [...item.children]) if (child.tagName !== "SUMMARY") child.remove(); return copy.textContent!; };
const press = (text: string) => act(async () => [...container.querySelectorAll("button")].find(item => item.textContent === text)!.click());
const status = () => container.querySelector('[role="status"]')!.textContent!;
const setDay = (index: number, value: string) => act(async () => { const input = container.querySelectorAll<HTMLInputElement>('input[type="date"]')[index];
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
const identity = { wineId: id(4), packageId: id(9), producerName: "Producer", wineName: "Syrah", vintageKind: "year", vintageYear: 2020, volumeMl: 750 };
const entry = (ordinal: number, at: string, rest: object) => ({ eventId: id(100 + ordinal), bottleId: id(6), note: null, occurredAt: at, amountMl: 100, wholeBottle: false, identity, ...rest });
function reply(url: string, body: (from: string) => object = () => ({ entryCount: 0, totals: [], entries: [], truncated: false })) {
  const query = new URL(url, "http://localhost").searchParams, from = query.get("from")!;
  return Response.json({ version: 1, actorUserId: id(90), scope, from, to: query.get("to"), ...body(from) });
}

it("asks for nothing until days are chosen, then reads whole days up to the end of the last one", async () => {
  const fetch = vi.fn(async (url: string) => reply(url)); vi.stubGlobal("fetch", fetch);
  expect(status()).toBe("Choose the days to look at."); expect(fetch).not.toHaveBeenCalled();
  await setDay(0, "2026-10-14"); await setDay(1, "2026-10-15"); expect(fetch).not.toHaveBeenCalled(); await press("Show these days");
  const query = new URL(fetch.mock.calls[0][0], "http://localhost").searchParams;
  expect(query.get("from")).toBe(new Date(2026, 9, 14).toISOString()); expect(query.get("to")).toBe(new Date(2026, 9, 16).toISOString());
  expect(query.get("businessId")).toBe(scope.tenantId); expect(status()).toContain("Nothing was recorded as lost or on the house");
});
it("refuses days that are backwards or too far apart before asking", async () => {
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  await setDay(0, "2026-10-14"); await setDay(1, "2026-10-13"); expect(container.querySelector('[role="alert"]')).not.toBeNull();
  await press("Show these days"); expect(fetch).not.toHaveBeenCalled();
  expect(rangeOf({ first: "2024-10-14", last: "2026-10-13" })).toBeNull(); expect(rangeOf({ first: "", last: "2026-10-13" })).toBeNull(); expect(rangeOf({ first: "2026-02-30", last: "2026-03-05" })).toBeNull();
  expect(rangeOf({ first: "2026-10-14", last: "2026-10-14" })).not.toBeNull();
  expect(lastDays(7, new Date(2026, 0, 3, 23, 59))).toEqual({ first: "2025-12-28", last: "2026-01-03" });
});
it("totals each reason in ml and bottles, apart from what was on the house, with no ids on screen", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => reply(url, from => ({ entryCount: 4, truncated: false,
    totals: [{ kind: "write_off", reason: "corked", entries: 2, wholeBottles: 1, amountMl: 1150 }, { kind: "waste", reason: null, entries: 1, wholeBottles: 0, amountMl: 30 }, { kind: "comp", reason: "staff", entries: 1, wholeBottles: 0, amountMl: 100 }],
    entries: [entry(1, from, { kind: "write_off", reason: "corked", amountMl: 750, wholeBottle: true }), entry(2, from, { kind: "write_off", reason: "corked", amountMl: 400 }),
      entry(3, from, { kind: "waste", reason: null, amountMl: 30, note: "Dropped glass" }), entry(4, from, { kind: "comp", reason: "staff" })] }))));
  await press("Today");
  expect(container.querySelector('[aria-label="Lost"]')!.textContent).toBe("LostCorked (2 entries)1,150 ml, including 1 full bottleWaste from open bottles (1 entry)30 ml");
  expect(container.querySelector('[aria-label="On the house"]')!.textContent).toBe("On the houseStaff (1 entry)100 ml");
  await unfold("Losses and comps"); expect(shown()).toContain("1,150 ml"); expect(shown()).not.toContain("Dropped glass"); await unfold("Every entry"); expect(shown()).toContain("Dropped glass");
  // Which bottle and which entry, to look it up in the bottle's history.
  expect(shown()).toContain(`Bottle ${id(6).slice(-6)} · entry ${id(103).slice(-6)}`); expect(container.textContent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
  expect(status()).toContain("4 entries.");
});
it("says when the list is shortened and that the totals are not", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => reply(url, from => ({ entryCount: 900, truncated: true, totals: [{ kind: "comp", reason: "guest", entries: 900, wholeBottles: 0, amountMl: 90000 }], entries: Array.from({ length: 200 }, (_, index) => entry(index, from, { kind: "comp", reason: "guest" })) }))));
  await press("Last 30 days"); expect(shown()).not.toContain("Showing"); await unfold("Losses and comps"); expect(shown()).toContain("Showing the latest 200 of 900. Totals cover all 900.");
  expect(status()).toContain("900 entries, of which the latest 200 are listed.");
});
it("shows loading, then denied, offline and failed as themselves and never as nothing lost", async () => {
  let answer!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(done => { answer = done; }))); await press("Today");
  expect(status()).toContain("Loading losses"); await act(async () => answer(Response.json({}, { status: 403 }))); expect(status()).toContain("so they are hidden");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 401 }))); await press("Load again"); expect(status()).toContain("so they are hidden");
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network"); }));
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false); await press("Load again"); expect(status()).toContain("You’re offline"); online.mockRestore();
  for (const response of [() => new Response("<html>", { status: 404 }), () => new Response("<html>"), () => Response.json({}, { status: 503 }), () => Response.json({ version: 1 })]) {
    vi.stubGlobal("fetch", vi.fn(async () => response())); await press("Load again"); expect(status()).toContain("couldn’t load right now"); expect(container.textContent).not.toContain("Nothing was recorded");
  }
});
it("refuses an answer for another account, and never shows an earlier answer under newly chosen days", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => reply(url, () => ({ actorUserId: id(91), entryCount: 0, totals: [], entries: [], truncated: false })))); await press("Today"); expect(status()).toContain("couldn’t load");
  vi.stubGlobal("fetch", vi.fn(async (url: string) => reply(url, () => ({ from: "2020-01-01T00:00:00.000Z", entryCount: 0, totals: [], entries: [], truncated: false })))); await press("Today"); expect(status()).toContain("couldn’t load");
  vi.stubGlobal("fetch", vi.fn(async (url: string) => reply(url, () => ({ scope: { ...scope, venueId: id(98) }, entryCount: 0, totals: [], entries: [], truncated: false })))); await press("Today"); expect(status()).toContain("couldn’t load");
  const waiting: ((response: Response) => void)[] = [], urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn((url: string) => { urls.push(url); return new Promise<Response>(done => waiting.push(done)); }));
  await press("Today"); await press("Last 7 days"); await act(async () => waiting[0](reply(urls[0]))); expect(status()).toContain("Loading losses");
  await act(async () => waiting[1](reply(urls[1]))); expect(status()).toContain("Nothing was recorded");
});
it("hides an answer once the days are edited, and says when an entry was recorded after it was loaded", async () => {
  const fetch = vi.fn(async (url: string) => reply(url)); vi.stubGlobal("fetch", fetch); await press("Today"); expect(status()).toContain("Nothing was recorded");
  await act(async () => root.render(<LossesPanel actorUserId={id(90)} scope={scope} revision={id(200)} />)); expect(status()).toContain("may be out of date"); expect(fetch).toHaveBeenCalledOnce();
  await press("Load again"); expect(fetch).toHaveBeenCalledTimes(2); expect(status()).not.toContain("out of date");
  await setDay(0, "2026-10-01"); expect(status()).toContain("The days changed"); expect(status()).not.toContain("Nothing was recorded"); expect(container.textContent).not.toContain("Load again");
});
it("never shows one account's or venue's answer under another", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => reply(url))); await press("Today"); expect(status()).toContain("Nothing was recorded");
  await act(async () => root.render(<LossesPanel actorUserId={id(91)} scope={scope} />)); expect(status()).toBe("Choose the days to look at.");
  await act(async () => root.render(<LossesPanel actorUserId={id(90)} scope={{ ...scope, venueId: id(98) }} />)); expect(status()).toBe("Choose the days to look at.");
});
it("takes up to 399 days, names the limit on the fields, and keeps the reload button in place", async () => {
  const first = new Date(2025, 0, 1), last = (days: number) => { const end = new Date(first.getFullYear(), 0, days); return `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-${String(end.getDate()).padStart(2, "0")}`; };
  expect(rangeOf({ first: "2025-01-01", last: last(399) })).not.toBeNull(); expect(rangeOf({ first: "2025-01-01", last: last(400) })).toBeNull();
  await setDay(0, "2025-01-01"); await setDay(1, last(400)); const input = container.querySelector('input[type="date"]')!;
  expect(input.getAttribute("aria-invalid")).toBe("true"); expect(document.getElementById(input.getAttribute("aria-describedby")!)!.textContent).toContain("up to 399 days in all");
  let answer!: (response: Response) => void; const fetch = vi.fn((url: string) => new Promise<Response>(done => { answer = done; void url; })); vi.stubGlobal("fetch", fetch); await press("Today");
  await act(async () => answer(reply(fetch.mock.calls[0][0]))); const again = [...container.querySelectorAll("button")].find(item => item.textContent === "Load again")!; again.focus(); await act(async () => again.click());
  expect(document.activeElement).toBe(again); expect(again.getAttribute("aria-disabled")).toBe("true"); await act(async () => again.click()); expect(fetch).toHaveBeenCalledTimes(2);
});
it("reads the same days again by the clock the device has now", async () => {
  const zone = process.env.TZ; process.env.TZ = "America/New_York";
  try {
    const fetch = vi.fn(async (url: string) => reply(url)); vi.stubGlobal("fetch", fetch); const from = (call: number) => new URL(fetch.mock.calls[call][0], "http://localhost").searchParams.get("from");
    await setDay(0, "2026-10-14"); await setDay(1, "2026-10-14"); await press("Show these days"); expect(from(0)).toBe("2026-10-14T04:00:00.000Z");
    process.env.TZ = "America/Los_Angeles"; await press("Load again"); expect(from(1)).toBe("2026-10-14T07:00:00.000Z"); expect(status()).toContain("Nothing was recorded");
  } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
});
