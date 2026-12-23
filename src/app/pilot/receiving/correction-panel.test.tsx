import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { id } from "@/domains/custody/fixtures.test-helper";
import type { ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import { CorrectionPanel } from "./correction-panel";
import {readCorrectionState} from "@/domains/pilot/receiving/correction-recovery";
vi.mock("motion/react", () => { const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
  const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency, animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
  return createElement(tag, dom, children as ReactNode); }; return { motion: { button: element("button"), section: element("section"), span: element("span") } }; });
const scope = { actorUserId: id(90), businessId: id(1), venueId: id(2) };
const row: ReceiptHistoryRow = { receiptId: id(20), businessId: scope.businessId, venueId: scope.venueId, packageId: id(30), sourceRef: "INV", receivedAt: "2026-10-11T00:00:00Z", correctsReceiptId: null,
  packageCount: 6, packageVolumeMl: 750, producerName: "Original producer", wineName: "Original wine", vintageKind: "year", vintageYear: 2021, reversed: false, reversedAt: null, correctionEventId: null };
const roots: Root[] = [];
beforeEach(() => { localStorage.clear(); (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true }); });
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });
async function mount(canCorrect = true, history = row) { const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root); await act(async () => root.render(<CorrectionPanel scope={scope} canCorrect={canCorrect} canReplace={canCorrect} candidate={null} refresh={() => {}}>{correct => correct(history)}</CorrectionPanel>)); return { root, container }; }
function button(container: HTMLElement, label: string) { const result = [...container.querySelectorAll<HTMLButtonElement>("button")].find((element) => element.textContent?.trim() === label); if (!result) throw new Error(`Missing ${label}`); return result; }
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function type(element: HTMLInputElement, value: string) { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value); element.dispatchEvent(new Event("input", { bubbles: true })); }); }
describe("persisted receipt correction workflow", () => {
  it("does not downgrade a late confirmation when a reopened same-payload retry loses acknowledgement",async()=>{const settles:Array<(r:Response)=>void>=[];const sent:string[]=[];vi.stubGlobal("fetch",vi.fn((_u:string,init:RequestInit)=>{sent.push(String(init.body));return new Promise<Response>(resolve=>settles.push(resolve));}));const first=await mount();await click(button(first.container,"Correct this receipt"));await type(first.container.querySelector<HTMLInputElement>("input")!,"Original reviewed reason");await click(button(first.container,"Save correction"));await act(async()=>first.root.unmount());roots.splice(roots.indexOf(first.root),1);const second=await mount();await click(button(second.container,"Check and send again"));expect(sent[1]).toBe(sent[0]);const submission=JSON.parse(sent[0]);await act(async()=>settles[0](Response.json({scope,canonicalSubmission:sent[0],status:"committed",result:{version:1,operationId:id(41),operationKey:submission.operationKey,kind:"reverse",receiptId:null,reversedReceiptId:row.receiptId,eventIds:[id(42)],committedAt:"2026-10-11T01:00:00Z"}})));await act(async()=>settles[1](Response.json({},{status:503})));expect(readCorrectionState(scope).journal?.status).toBe("confirmed");expect(second.container.textContent).toContain("The correction is recorded");});
  it("survives lost acknowledgement/reload with original labels and byte-identical retry", async () => {
    const sent: string[] = []; vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(String(init.body)); if (sent.length === 1) throw new Error("lost acknowledgement"); const submission = JSON.parse(sent[0]);
      return Response.json({ scope, canonicalSubmission: sent[0], status: "committed", result: { version: 1, operationId: id(41), operationKey: submission.operationKey, kind: "reverse", receiptId: null, reversedReceiptId: row.receiptId, eventIds: [id(42)], committedAt: "2026-10-11T01:00:00Z" } });
    }));
    const first = await mount(); await click(button(first.container, "Correct this receipt"));
    const reason = first.container.querySelectorAll<HTMLInputElement>("input")[0]; await type(reason, "Wrong quantity");
    await act(async () => { button(first.container, "Save correction").click(); button(first.container, "Save correction").click(); });
    expect(sent).toHaveLength(1); expect(first.container.textContent).toContain("It may already be recorded");
    await act(async () => first.root.unmount()); roots.splice(roots.indexOf(first.root), 1);
    const second = await mount(true, { ...row, wineName: "Changed current label" });
    expect(second.container.textContent).toContain("Original wine");
    await click(button(second.container, "Check and send again")); expect(sent[1]).toBe(sent[0]);
    expect(second.container.textContent).toContain("The correction is recorded");
  });
  it("says before and after a refusal that a counted delivery is put right by counting again", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code: "STOCK_REVERSAL_UNAVAILABLE", message: "Refused" }, { status: 409 })));
    const { container } = await mount(); await click(button(container, "Correct this receipt"));
    expect(container.textContent).toContain("While a confirmed count still includes a delivery, it can’t be taken back or changed, not even its reference. If the assistant made that count and it can still be undone, undo it first. Otherwise count what is really there. Check what stock shows now, including a delivery that replaced this one, and receive only bottles that stock doesn’t show.");
    await type(container.querySelectorAll<HTMLInputElement>("input")[0], "Wrong quantity"); await click(button(container, "Save correction"));
    expect(container.textContent).toContain("counted since they arrived. While a confirmed count still includes a delivery, it can’t be taken back or changed, not even its reference. If the assistant made that count and it can still be undone, undo it first. Otherwise count what is really there. Check what stock shows now, including a delivery that replaced this one, and receive only bottles that stock doesn’t show.");
    expect(button(container, "Clear and reload receipts").disabled).toBe(false);
  });
  it("does not expose fresh correction controls without authenticated capability", async () => {
    const { container } = await mount(false); expect(container.textContent).toBe(""); expect(container.querySelector("button")).toBeNull();
  });
});
