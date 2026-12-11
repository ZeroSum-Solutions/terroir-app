import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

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
      if (init?.method === "POST") { writes.push(String(init.body)); const submission = receiptSubmissionSchema.parse(JSON.parse(String(init.body))); return Response.json({ canonicalSubmission: JSON.stringify(submission), status: "committed", scope, receipt: { operationKey: submission.operationKey, receiptId: id(50), committedAt: "2026-10-11T00:00:00Z" }, balance: null }); }
      if (url.includes("/lookup")) return Response.json({ scope, result: { kind: "ambiguous", confirmable: false, reason: "no_exact_identity", candidates: [candidate, { ...candidate, packageId: id(32), approvalId: id(33), volumeMl: 1500 }] } });
      return Response.json({ scope });
    }));
    await act(async () => root.render(<ReceivingClient initialScope={scope} />)); await click("Review delivery CSV");
    await type(container.querySelector("textarea")!, 'product,package_count,source_ref\nUncertain label,6,INV-1\nAnother label,2,INV-2');
    await click("Retain all delivery rows");
    await click("Review row 2 against approved products"); expect(writes).toHaveLength(0);
    await click("Search"); expect(container.querySelector('[data-pilot-receiving-confirm]')).toBeNull();
    await click(`Review this approved package ${candidate.packageId}`);
    expect(container.textContent).toContain("750 ml");
    await type(container.querySelector<HTMLInputElement>("#receiving-count")!, "6");
    await type(container.querySelector<HTMLInputElement>("#delivery-arrived")!, "6");
    await type(container.querySelector<HTMLInputElement>("#delivery-excluded")!, "0");
    await click("Confirm delivery comparison");
    await click("Confirm receipt"); expect(writes).toHaveLength(1);
    const sent = JSON.parse(writes[0]); expect(sent.packageId).toBe(candidate.packageId); expect(sent.packageCount).toBe(6); expect(sent.sourceRef).toBe("INV-1");
    expect(container.textContent).toContain("1 recorded · 0 zero accepted · 0 awaiting confirmation · 1 not recorded");
    expect(container.textContent).toContain("Invoice and label OCR is not configured");
  });
  it("retains unsent row edits while moving between imported rows", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ scope })));
    await act(async () => root.render(<ReceivingClient initialScope={scope} />)); await click("Review delivery CSV");
    await type(container.querySelector("textarea")!, 'product,package_count,source_ref\nFirst label,6,INV-1\nSecond label,2,INV-2');
    await click("Retain all delivery rows");
    await click("Review row 2 against approved products");
    await type(container.querySelector<HTMLInputElement>("#receiving-query")!, "Edited first label");
    await click("Review row 3 against approved products"); await click("Review row 2 against approved products");
    expect(container.querySelector<HTMLInputElement>("#receiving-query")!.value).toBe("Edited first label");
    expect(container.textContent).toContain("0 recorded");
  });
});
