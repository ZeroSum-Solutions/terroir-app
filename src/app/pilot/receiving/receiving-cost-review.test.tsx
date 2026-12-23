import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ReceivingCostReview, ReceivingCostAcknowledgement } from "./receiving-cost-review";
import { upgradeCostDraft } from "@/domains/pilot/receiving/cost-contract";
import type { useReceivingCost } from "./use-receiving-cost";
const id = "10000000-0000-4000-8000-000000000001";
const scope = { actorUserId: id, businessId: id, venueId: id };
function view(patch: Partial<ReturnType<typeof useReceivingCost>> = {}): ReturnType<typeof useReceivingCost> {
  return { canExposePrivate: true, costFreeAllowed: false, accessStatus: () => "verified", canDispatchRecord: vi.fn(), hasBoundPending: false, suspendAccess: vi.fn(), verifyAccess: vi.fn(), unavailableAccess: vi.fn(), purgeAccess: vi.fn(), verification: "verified", boundPending: false, identity: id, checking: false, outstanding: 0, retentionUncertain: false, phase: "idle", allowed: true, blocked: false, record: null, draft: null, notice: null, enable: vi.fn(), edit: vi.fn(), syncBase: vi.fn(), prepare: vi.fn(), complete: vi.fn(), settleLeftover: vi.fn(), abandon: vi.fn(), canLeave: vi.fn(), retryRetention: vi.fn(), setAmount: vi.fn(), setCurrency: vi.fn(), setConfirmed: vi.fn(), ...patch };
}
describe("C8 cost review licensed controls", () => {
  it("does not render private values without the fresh combined capability", () => {
    const cost = view({ allowed: false, draft: { ...upgradeCostDraft({ version: 1, scope, query: "", packageCount: "1", sourceRef: "", attempt: null }), costAmount: "123.45" } });
    expect(renderToStaticMarkup(<ReceivingCostReview cost={cost} disabled={false} />)).toBe("");
  });
  it("labels per-package zero explicitly and locks an already prepared review", async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const draft = { ...upgradeCostDraft({ version: 1, scope, query: "", packageCount: "1", sourceRef: "", attempt: null }), costAmount: "0.00", costConfirmed: true };
    const host = document.createElement("div"), root = createRoot(host);
    await act(async () => root.render(<ReceivingCostReview cost={view({ draft })} disabled />));
    expect(host.textContent).toContain("USD 0.00 per package"); expect(host.querySelector("fieldset")?.disabled).toBe(true);
    expect(host.querySelector('input[type="checkbox"]')?.parentElement?.className).toContain("min-h-11");
    expect(host.querySelector("input")?.getAttribute("inputmode")).toBe("decimal");
    await act(async () => root.unmount());
  });
  it("offers a guarded discard only for a prepared private request", async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const draft = { ...upgradeCostDraft({ version: 1, scope, query: "", packageCount: "1", sourceRef: "", attempt: null }), costAmount: "1.00", costConfirmed: true };
    const abandon = vi.fn(), record = (state: "draft" | "prepared") => ({ id, revision: 2, state, scope, draft, submission: null }) as unknown as ReturnType<typeof useReceivingCost>["record"];
    const render = async (cost: ReturnType<typeof useReceivingCost>, canDiscard: boolean) => { const host = document.createElement("div"), root = createRoot(host); await act(async () => root.render(<ReceivingCostReview cost={cost} disabled canDiscard={canDiscard} />)); return { host, root }; };
    const draftOnly = await render(view({ draft, record: record("draft"), abandon }), true); expect(draftOnly.host.textContent).not.toContain("Discard if not in stock"); await act(async () => draftOnly.root.unmount());
    const locked = await render(view({ draft, record: record("prepared"), abandon }), false); expect(locked.host.querySelector("button")?.disabled).toBe(true); await act(async () => locked.root.unmount());
    const open = await render(view({ draft, record: record("prepared"), abandon }), true); const button = open.host.querySelector("button")!;
    expect(button.textContent).toBe("Discard if not in stock"); expect(open.host.textContent).toContain("isn’t confirmed as in stock yet"); expect(open.host.textContent).not.toContain("haven’t been saved to stock"); expect(button.disabled).toBe(false); await act(async () => button.click()); expect(abandon).toHaveBeenCalledTimes(1); await act(async () => open.root.unmount());
  });
  it("offers to discard a cost that is still only being entered, without claiming anything about stock", async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const draft = { ...upgradeCostDraft({ version: 1, scope, query: "", packageCount: "1", sourceRef: "", attempt: null }), costAmount: "1.00" };
    const abandon = vi.fn(), record = { id, revision: 2, state: "draft", scope, draft, submission: null } as unknown as ReturnType<typeof useReceivingCost>["record"];
    const render = async (canDiscard: boolean, patch: Partial<ReturnType<typeof useReceivingCost>> = {}) => { const host = document.createElement("div"), root = createRoot(host);
      await act(async () => root.render(<ReceivingCostReview cost={view({ draft, record, abandon, ...patch })} disabled canDiscard={canDiscard} />)); return { host, root, button: [...host.querySelectorAll("button")].find(item => item.textContent === "Discard this cost") }; };
    const busy = await render(false); expect(busy.button?.disabled).toBe(true); expect(busy.host.textContent).not.toContain("in stock"); await act(async () => busy.root.unmount());
    const open = await render(true); expect(open.button?.disabled).toBe(false); await act(async () => open.button!.click()); expect(abandon).toHaveBeenCalledTimes(1); await act(async () => open.root.unmount());
    const unkept = await render(true, { record: null }); expect(unkept.button).toBeUndefined(); await act(async () => unkept.root.unmount());
  });
  it("offers to finish a discard, and doesn’t say the cost isn’t kept", () => {
    const draft = { ...upgradeCostDraft({ version: 1, scope, query: "", packageCount: "1", sourceRef: "", attempt: null }), costAmount: "12.00" };
    const record = { id, revision: 3, state: "abandoned", scope, draft, submission: null } as unknown as ReturnType<typeof useReceivingCost>["record"];
    const shown = renderToStaticMarkup(<ReceivingCostReview cost={view({ draft, record, blocked: true, retentionUncertain: true })} disabled />);
    expect(shown).toContain("Finish discarding"); expect(shown).not.toContain("kept yet"); expect(shown).not.toContain("Try keeping the cost again"); expect(shown).not.toContain("12.00");
  });
  it("carries basis and null/zero distinction through the authorized acknowledgement label", () => {
    const submission = { operationKey: id, approvalId: id, packageId: id, packageCount: 1, packageVolumeMl: 750, sourceRef: "ref", expectedActorUserId: id };
    expect(renderToStaticMarkup(<ReceivingCostAcknowledgement canonical={JSON.stringify({ ...submission, cost: { costMinor: "0", currency: "JPY", basis: "per_package" } })} />)).toContain("JPY 0 per package");
    expect(renderToStaticMarkup(<ReceivingCostAcknowledgement canonical={JSON.stringify({ ...submission, cost: null })} />)).toContain("No cost entered.");
    expect(renderToStaticMarkup(<ReceivingCostAcknowledgement canonical={JSON.stringify(submission)} />)).toBe("");
  });
});
