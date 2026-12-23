import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

// Receiving is granted here; the access gate has its own tests.
vi.mock("./receive-access-api", async (original) => ({ ...await original<typeof import("./receive-access-api")>(), loadReceiveAccess: async () => ({ canReceive: true, canCorrect: true }) }));
// Legacy no-cost interactions: the new separately tested cost capability is absent.
vi.mock("./cost-api", async (original) => ({ ...await original<typeof import("./cost-api")>(), loadCostPermission: async () => false }));
import { id } from "@/domains/custody/fixtures.test-helper";
import { receiptSubmissionSchema } from "@/domains/pilot/receiving/review-draft";
import { ReceivingClient } from "./receiving-client";
vi.mock("motion/react", () => { const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) { const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency, animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props; return createElement(tag, dom, children as ReactNode); }; return { motion: { button: element("button"), section: element("section"), span: element("span") } }; });
const scope = { actorUserId: id(90), businessId: id(1), venueId: id(2), businessName: "Business", venueName: "Venue", role: "staff" };
const candidate = { approvalId: id(30), packageId: id(31), producerName: "Producer", wineName: "Approved wine", vintageKind: "year", vintageYear: 2021, packageKind: "bottle", volumeMl: 750, countryCode: null, canonicalIdentity: "producer approved wine 2021 750 ml" };
let root: Root; let container: HTMLDivElement;
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true }); container = document.createElement("div"); document.body.append(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function button(label: string) { const result = [...container.querySelectorAll<HTMLButtonElement>("button")].find((element) => element.textContent?.trim() === label); if (!result) throw new Error(`Missing ${label}`); return result; }
async function click(label: string) { await act(async () => button(label).click()); }
async function type(element: HTMLInputElement | HTMLTextAreaElement, value: string) { await act(async () => { Object.getOwnPropertyDescriptor(element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(element, value); element.dispatchEvent(new Event("input", { bubbles: true })); }); }
describe("reviewed CSV rows in actual receiving workflow", () => {
  it("requires manual approved format selection, records one row and leaves the rest explicitly unsent", async () => {
    const writes: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      // Asking for suggestions only reads; without them each row is still matched by hand.
      if (url.includes("/receiving/match")) return Response.json({}, { status: 404 });
      if (init?.method === "POST") { writes.push(String(init.body)); const submission = receiptSubmissionSchema.parse(JSON.parse(String(init.body))); return Response.json({ canonicalSubmission: JSON.stringify(submission), status: "committed", scope, receipt: { operationKey: submission.operationKey, receiptId: id(50), committedAt: "2026-10-11T00:00:00Z" }, balance: null }); }
      if (url.includes("/lookup")) return Response.json({ scope, result: { kind: "ambiguous", confirmable: false, reason: "no_exact_identity", candidates: [candidate, { ...candidate, packageId: id(32), approvalId: id(33), volumeMl: 1500 }] } });
      return Response.json({ scope });
    }));
    await act(async () => root.render(<ReceivingClient initialScope={scope} />)); await click("Paste a delivery list");
    await type(container.querySelector("textarea")!, 'product,package_count,source_ref\nUncertain label,6,INV-1\nAnother label,2,INV-2');
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click()); await click("Load the list");
    await click("Match row 2 to a wine"); expect(writes).toHaveLength(0);
    await click("Find wine"); expect(container.querySelector('[data-pilot-receiving-confirm]')).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>(`[data-pilot-receiving-choose="${candidate.packageId}"]`)!.click());
    expect(container.textContent).toContain("750 ml");
    await type(container.querySelector<HTMLInputElement>("#receiving-count")!, "6");
    await type(container.querySelector<HTMLInputElement>("#delivery-arrived")!, "6");
    await type(container.querySelector<HTMLInputElement>("#delivery-excluded")!, "0");
    await click("These numbers are right");
    await click("Save to stock"); expect(writes).toHaveLength(1);
    const sent = JSON.parse(writes[0]); expect(sent.packageId).toBe(candidate.packageId); expect(sent.packageCount).toBe(6); expect(sent.sourceRef).toBe("INV-1");
    expect(container.textContent).toContain("1 saved · 0 none accepted · 0 waiting for an answer · 1 not saved yet");
    expect(container.textContent).toContain("Photos of invoices can’t be read yet.");
  });
  it("retains unsent row edits while moving between imported rows", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ scope })));
    await act(async () => root.render(<ReceivingClient initialScope={scope} />)); await click("Paste a delivery list");
    await type(container.querySelector("textarea")!, 'product,package_count,source_ref\nFirst label,6,INV-1\nSecond label,2,INV-2');
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click()); await click("Load the list");
    await click("Match row 2 to a wine");
    await type(container.querySelector<HTMLInputElement>("#receiving-query")!, "Edited first label");
    await click("Match row 3 to a wine"); await click("Match row 2 to a wine");
    expect(container.querySelector<HTMLInputElement>("#receiving-query")!.value).toBe("Edited first label");
    expect(container.textContent).toContain("0 saved");
  });
});
describe("saying what the numbers of a list count", () => {
  const WORDS = "The numbers in this list count single containers, not cases.", LIST = "wine,qty,Ships as,Pack size\nRiver Red,2,CS,12x750ml";
  const box = () => [...container.querySelectorAll("label")].find((label) => label.textContent?.trim() === WORDS)?.querySelector("input") ?? null;
  const area = () => container.querySelector("textarea")!;
  const state = () => ({ ticked: box()!.checked, canLoad: !button("Load the list").disabled });
  const tick = async () => { await act(async () => box()!.click()); expect(state()).toEqual({ ticked: true, canLoad: true }); };
  const choose = async (file: { name: string; size: number; text: () => Promise<string> }) => { const input = container.querySelector<HTMLInputElement>('input[type="file"]')!; Object.defineProperty(input, "files", { value: [file], configurable: true }); await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); }); };
  beforeEach(async () => { vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("/receiving/match") ? Response.json({}, { status: 404 }) : Response.json({ scope }))); await act(async () => root.render(<ReceivingClient initialScope={scope} />)); await click("Paste a delivery list"); });
  it("loads nothing until the person ticks it, and asks again whenever the text changes, even back to the same words", async () => {
    await type(area(), LIST); expect(state()).toEqual({ ticked: false, canLoad: false });
    await click("Load the list"); expect(container.textContent).not.toContain("Row 2:");
    await tick(); await type(area(), `${LIST} `); expect(state()).toEqual({ ticked: false, canLoad: false });
    await tick(); await type(area(), `${LIST}`); expect(state()).toEqual({ ticked: false, canLoad: false });
    await tick(); await type(area(), "other"); await type(area(), LIST); expect(state()).toEqual({ ticked: false, canLoad: false });
  });
  it("asks again for a chosen file, also one with the same words, and while it is still being read", async () => {
    await type(area(), LIST); await tick(); let arrive = (_text: string) => {}; const slow = new Promise<string>((resolve) => { arrive = resolve; });
    await choose({ name: "list.csv", size: 60, text: () => slow }); expect(state()).toEqual({ ticked: false, canLoad: false });
    await tick(); await act(async () => { arrive(LIST); await slow; }); expect(area().value).toBe(LIST); expect(state()).toEqual({ ticked: false, canLoad: false });
  });
  it("lets a slow file change nothing once the person typed or chose something else", async () => {
    let arrive = (_text: string) => {}; const slow = new Promise<string>((resolve) => { arrive = resolve; }), other = "wine,qty\nRiver Red,12";
    await choose({ name: "slow.csv", size: 60, text: () => slow }); await type(area(), other); await tick();
    await act(async () => { arrive(LIST); await slow; }); expect(area().value).toBe(other); expect(state()).toEqual({ ticked: true, canLoad: true });
    let late = (_text: string) => {}; const slower = new Promise<string>((resolve) => { late = resolve; });
    await choose({ name: "slower.csv", size: 60, text: () => slower }); await choose({ name: "quick.csv", size: 60, text: async () => LIST }); await tick();
    await act(async () => { late(other); await slower; }); expect(area().value).toBe(LIST); expect(state()).toEqual({ ticked: true, canLoad: true });
  });
  it("gives the box a 44px row to touch, a visible focus and a size that never shrinks", async () => {
    expect(box()!.closest("label")!.className).toMatch(/(?:^| )min-h-11(?: |$)/); for (const name of ["focus-ring", "shrink-0"]) expect(box()!.classList.contains(name)).toBe(true);
  });
  it("asks again after a list was loaded and cleared", async () => {
    await type(area(), LIST); await tick(); await click("Load the list"); expect(container.textContent).toContain("Row 2:"); expect(box()).toBeNull();
    await click("Clear this list"); expect(area().value).toBe(""); expect(state()).toEqual({ ticked: false, canLoad: false }); await type(area(), LIST); expect(state()).toEqual({ ticked: false, canLoad: false });
  });
  it("asks again when the same file is chosen again, as a browser reports it, and after a clear", async () => {
    // A browser fires no change event when the chosen file is the one the field already holds.
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!; let held = ""; Object.defineProperty(input, "value", { get: () => held, set: (value: string) => { held = value; }, configurable: true });
    const pick = async () => { if (held === "list.csv") return; held = "list.csv"; await choose({ name: "list.csv", size: 60, text: async () => LIST }); };
    await pick(); await type(area(), "wine,qty\nRiver Red,12"); await tick(); await pick(); expect(area().value).toBe(LIST); expect(state()).toEqual({ ticked: false, canLoad: false });
    await tick(); await click("Load the list"); await click("Clear this list"); await pick(); expect(area().value).toBe(LIST); expect(state()).toEqual({ ticked: false, canLoad: false });
  });
  it("asks again after a load that was refused", async () => {
    await type(area(), "wine,qty,unit\nRiver Red,2,箱"); await tick(); await click("Load the list"); expect(container.textContent).toContain("No row of this list could be read."); expect(state()).toEqual({ ticked: false, canLoad: false });
  });
  it("names the columns that are not read beside the box, before anything is loaded", async () => {
    await type(area(), "wine,qty\nRiver Red,2"); expect(box()!.getAttribute("aria-describedby")).toBeNull();
    await type(area(), LIST); expect(document.getElementById(box()!.getAttribute("aria-describedby")!)!.textContent).toContain("Ships as, Pack size");
  });
});
