import { createHash, randomUUID } from "node:crypto";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalCountSessionPayload } from "@/domains/custody/count-session";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { canonicalPhysicalRequest, physicalRequestSchema } from "@/domains/custody/physical-request";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { NO_SALES_ACCESS } from "@/domains/pilot/reconciliation/plain-words";
import { TourDemoPreviews } from "../../tour/tour-demo-previews";
import { CountClient } from "../count-client";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency, animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});

const identity = { wineId: bottle.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine", vintageKind: "year" as const, vintageYear: 2021, volumeMl: 750 };
const stock: StockWorkspace = { actorUserId: id(90), scope, context: { businessName: "Business A", venueName: "Venue A" },
  bottles: [{ bottle, custodyLocationId: id(15), locationLabel: "Bin A5", identity }], lots: [] };
const wine = (counted: number) => ({ status: "available", packageId: id(16), label: "Wine · 2021 · 750 ml", citations: [], linkedCount: 0, candidates: [],
  expected: 700, counted, variance: counted - 700, unexplained: counted - 700 });
const compared = (counted: number) => ({ actorUserId: id(90), scope, isSyntheticDemo: false, posIncluded: true,
  openingAt: "2026-10-10T23:00:00Z", cutoff: "2026-10-11T23:00:00Z", packages: [wine(counted)] });

let root: Root, container: HTMLDivElement, comparisons: number, recorded: boolean, posts: string[];
/** What stock answers from now on, and what a comparison waits for. */
let stockAnswer: () => Response, held: Promise<void> | undefined, salesAllowed: boolean;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("crypto", { randomUUID, subtle: { digest: async (_algorithm: string, input: ArrayBuffer) => Uint8Array.from(createHash("sha256").update(new Uint8Array(input)).digest()).buffer } });
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as MediaQueryList);
  localStorage.clear(); comparisons = 0; recorded = false; posts = []; held = undefined; salesAllowed = true; stockAnswer = () => Response.json(stock);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== "POST") {
      if (!url.startsWith("/api/pilot/reconciliation")) return stockAnswer();
      comparisons += 1; await held;
      return Response.json(salesAllowed ? compared(recorded ? 700 : 650) : { ...compared(650), posIncluded: false, packages: [] });
    }
    const request = physicalRequestSchema.parse(JSON.parse(String(init.body))); posts.push(request.action);
    const envelope = { actorUserId: request.actorUserId, scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request) };
    if (request.action === "begin_count") return Response.json({ ...envelope, receipt: { version: 2, selector: request.command,
      display: { bottles: [{ bottleId: bottle.bottleId, locationLabel: "Bin A5", wineName: "Wine" }], lots: [] }, kind: "count_session",
      operationKey: request.operationKey, sessionId: id(50), scope, replayed: false, cutoff: "2026-10-11T23:00:00Z", bottles: [bottle], lots: [] } });
    if (request.action !== "count") throw new Error("fixture");
    recorded = true; afterRecording();
    return Response.json({ ...envelope, receipt: { version: 2, kind: "physical_count", ...scope, sessionId: id(50), operationKey: request.operationKey,
      canonicalPayload: canonicalCountSessionPayload(request.command), replayed: false, sealedEntries: [],
      entries: request.command.entries.map((entry, index) => ({ entryOrdinal: index, eventId: id(60 + index), postState: { ...bottle, remainingMl: entry.targetRemainingMl, stateVersion: entry.expectedVersion + 1 } })) } });
  }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); });
const tap = (element: HTMLElement) => act(async () => element.click());
const press = (start: string) => tap([...container.querySelectorAll("button")].find(item => item.textContent?.startsWith(start))!);
const summary = () => container.querySelector("[data-variance-summary]")?.textContent;

const tooLarge = () => Response.json({ code: "stock_too_large", message: "Too much stock to load at once.", actorUserId: id(90), scope }, { status: 413 });
let afterRecording = () => {};
afterEach(() => { afterRecording = () => {}; });
async function countEverything() {
  await act(async () => root.render(<CountClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />));
  await tap(container.querySelector<HTMLInputElement>("input[data-count-slice-review]")!); await press("Start counting");
  for (const line of container.querySelectorAll<HTMLInputElement>("input[data-count-review-key]")) if (!line.checked) await tap(line);
}

describe("the count comparison on Stock count", () => {
  it.each([
    ["can’t be reached", () => Response.json({}, { status: 503 }), "Stock couldn’t refresh."],
    ["is too large to load", tooLarge, "more stock records than this screen can load"],
  ] as const)("is read again after a count is recorded even when stock %s", async (_name, answer, notice) => {
    await countEverything(); const before = comparisons; let release = () => {};
    afterRecording = () => { stockAnswer = answer; held = new Promise(resolve => { release = resolve; }); };
    await press("Record count");
    expect(posts).toEqual(["begin_count", "count"]); expect(container.textContent).toContain(notice);
    // The comparison from before the count is never left looking current.
    expect(comparisons).toBe(before + 1); expect(summary()).toBe("1 wine short.");
    expect(container.textContent).toContain("This is the last comparison.");
    await act(async () => release());
    expect(summary()).toBe("Everything matches: 1 wine."); expect(container.textContent).not.toContain("This is the last comparison.");
  });

  it("checks access to sales again on returning to the tab, even when stock is too large to load", async () => {
    await act(async () => root.render(<CountClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />));
    expect(summary()).toBe("1 wine short.");
    stockAnswer = tooLarge; salesAllowed = false; let release = () => {}; held = new Promise(resolve => { release = resolve; });
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
    expect(comparisons).toBe(2); expect(container.textContent).toContain("more stock records than this screen can load"); expect(summary()).toBeUndefined();
    await act(async () => release());
    expect(summary()).toBe(NO_SALES_ACCESS);
  });

  it("sits above sales records, and is read again once a person records a count", async () => {
    await act(async () => root.render(<CountClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />));
    expect(summary()).toBe("1 wine short."); expect(posts).toEqual([]);
    const text = container.textContent!; expect(text.indexOf("How your last counts compare")).toBeLessThan(text.indexOf("Sales records"));
    await tap(container.querySelector<HTMLInputElement>("input[data-count-slice-review]")!); await press("Start counting");
    for (const line of container.querySelectorAll<HTMLInputElement>("input[data-count-review-key]")) if (!line.checked) await tap(line);
    const before = comparisons; expect(summary()).toBe("1 wine short.");
    await press("Record count");
    expect(posts).toEqual(["begin_count", "count"]); expect(comparisons).toBe(before + 1);
    expect(summary()).toBe("Everything matches: 1 wine.");
  });
});

describe("the sample comparison in the tour", () => {
  it("still renders on the server, marked as invented and in the same words", async () => {
    const html = renderToString(<TourDemoPreviews />); container.innerHTML = html;
    const panel = container.querySelector('section[aria-label="How your last counts compare"]')!;
    expect(panel.textContent).toContain("This is an invented example, not your stock.");
    expect(panel.textContent).toContain("Not explained yet75 ml");
    // The same text on the server and in any reader's browser: the sample names its own clock.
    expect(panel.querySelector("[data-variance-window]")!.textContent!.replace(/\s/g, " ")).toContain("From Dec 20, 4:00 PM to Dec 20, 11:30 PM.");
  });
});
