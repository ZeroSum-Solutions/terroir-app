import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSINESS, DIGEST, PROPOSAL, VENUE, executedResult, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { MAX_COST_MINOR } from "@/domains/pilot/receiving/cost";
import { ProposalCard, formatCost, formatProposalWine, statusText } from "./proposal-card";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotion(props: Record<string, unknown>) {
    const { children, whileTap: _w, transition: _t, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button") } };
});

const scope = { businessId: BUSINESS, venueId: VENUE };
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(),
    removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = (name: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === name);
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

async function render(proposal = proposalView(), onChange = vi.fn(), canDecide?: boolean) {
  await act(async () => root.render(<ProposalCard proposal={proposal} scope={scope} onChange={onChange} onRead={onChange} canDecide={canDecide} />));
  return onChange;
}

describe("ProposalCard", () => {
  it("confirms with the digest the person reviewed and shows authoritative wine identity and venue", async () => {
    const executed = proposalView({ status: "executed", result: executedResult() });
    const fetchMock = vi.fn().mockResolvedValue(answer(200, { scope, proposal: executed }));
    vi.stubGlobal("fetch", fetchMock);
    const onChange = await render();
    expect(container.textContent).toContain("Receive 2 bottles");
    expect(container.textContent).toContain("Sample Estate · Sample Reserve · 2019 · 750 ml bottle");
    expect(container.textContent).toContain("Synthetic Venue A1");
    expect(container.textContent).toContain("Adds +2 to venue stock when confirmed.");
    await act(async () => button("Confirm receipt")!.click());
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/pilot/agent/proposals/confirm?businessId=${BUSINESS}&venueId=${VENUE}`);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ proposalId: PROPOSAL, digest: DIGEST });
    expect(onChange).toHaveBeenCalledWith(executed, proposalView());
  });

  it("hides undo when stock is ineligible or actor lacks correction rights, and never renders ? for unknown counts", async () => {
    await render(proposalView({
      status: "executed",
      undoEligible: false,
      canUndo: false,
      result: executedResult(),
      summary: {
        ...proposalView().summary,
        packageCount: null,
      },
    }));
    expect(container.textContent).toContain("Receive unknown quantity");
    expect(container.textContent).not.toContain("?");
    expect(button("Undo receipt")).toBeUndefined();
    expect(container.textContent).toContain("Undo is unavailable");

    await render(proposalView({
      status: "executed",
      undoEligible: true,
      canUndo: false,
      result: executedResult(),
    }));
    expect(button("Undo receipt")).toBeUndefined();
    expect(container.textContent).toContain("Added +2 to venue stock.");
    expect(container.textContent).toContain("Only someone who can correct receipts at this venue can undo this.");
  });

  it("asks for a reason before undo, and retries undo with the same key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(answer(503, { message: "unavailable" }));
    vi.stubGlobal("fetch", fetchMock);
    await render(proposalView({ status: "executed", result: executedResult() }));
    await act(async () => button("Undo receipt")!.click());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Add a short reason first.");
    const input = container.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Miscount");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Undo receipt")!.click());
    await act(async () => button("Undo receipt")!.click());
    const keys = fetchMock.mock.calls.map((call) => JSON.parse(call[1].body).undoKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(container.textContent).not.toContain("Not saved");
    expect(container.textContent).toContain("There was no clear answer, so this may already have been saved.");
    await act(async () => button("Show the latest")!.click());
    expect(container.textContent).toContain("The latest couldn’t load. This may already have been saved or changed. Try again.");
  });

  it("shows a refusal in plain words and offers no action on a closed proposal", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(409, { code: "AGENT_PROPOSAL_DIGEST_MISMATCH", message: "This proposal changed." })));
    await render();
    await act(async () => button("Confirm receipt")!.click());
    expect(container.querySelector("[role=alert] p")?.textContent).toBe("This proposal changed.");
    expect(button("Show the latest")).toBeDefined();
    await render(proposalView({ status: "stale" }));
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(container.textContent).toContain("No stock changed.");
    expect(container.textContent).not.toContain("Adds +");
    await render(proposalView({ status: "failed", failureCode: "STOCK_APPROVAL_UNAVAILABLE" }));
    expect(container.textContent).toContain("This product is no longer approved for this venue.");
    expect(container.textContent).not.toContain("STOCK_APPROVAL_UNAVAILABLE");
    await render(proposalView({ status: "executed", undoState: "undone", result: executedResult() }));
    expect(container.textContent).toContain("Reversed (+2 receipt undone).");
  });

  it("names statuses, preserves exact bigint cost precision, and handles unknown wine names", () => {
    expect(statusText(proposalView({ status: "executed", undoState: "undone" }))).toBe("Undone");
    expect(statusText(proposalView({ status: "failed" }))).toBe("Not saved");
    expect(formatCost({ costMinor: "1250", currency: "EUR", basis: "per_package" })).toBe("EUR 12.50 per package");
    expect(formatCost({ costMinor: MAX_COST_MINOR.toString(), currency: "USD", basis: "per_package" })).toBe("USD 92233720368547758.07 per package");
    expect(formatCost({ costMinor: "1250", currency: "USD", basis: "bad" })).toBeNull();
    expect(formatCost(null)).toBeNull();
    expect(formatProposalWine({ ...proposalView().summary, producerName: null, wineName: null })).toBe("Unknown wine");
  });

  it("offers no confirm or reject to someone known to lack receiving, and says who decides", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await render(proposalView(), vi.fn(), false);
    expect(button("Confirm receipt")).toBeUndefined();
    expect(button("Reject")).toBeUndefined();
    expect(container.querySelector("input")).toBeNull();
    expect(container.textContent).toContain("Someone with receiving access confirms or rejects this.");
    expect(container.textContent).toContain("Adds +2 to venue stock when confirmed.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows when it was sent in the venue's reading style, never as a raw timestamp", async () => {
    await render(proposalView({ createdAt: "2026-03-03T14:05:00Z" }));
    expect(container.textContent).not.toContain("2026-03-03T");
    expect(container.textContent).toMatch(/Mar [34]/);
  });

  it("keeps decisions on a prepared-cost proposal, which its creator decides under the private grant", async () => {
    await render(proposalView({ kind: "receive.commit_prepared_cost", createdByMe: true }), vi.fn(), false);
    expect(button("Confirm receipt")).toBeDefined();
    expect(container.textContent).not.toContain("Someone with receiving access");
  });

  it("reads the receipt again when a confirm had no clear answer, and shows that it was saved", async () => {
    const executed = proposalView({ status: "executed", result: executedResult() });
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error("connection lost")).mockResolvedValue(answer(200, { scope, proposal: executed }));
    vi.stubGlobal("fetch", fetchMock);
    const onChange = await render();
    await act(async () => button("Confirm receipt")!.click());
    expect(container.querySelector("[role=alert]")?.textContent).toContain("this may already have been saved");
    await act(async () => button("Show the latest")!.click());
    expect(fetchMock.mock.calls[1][0]).toBe(`/api/pilot/agent/proposals?businessId=${BUSINESS}&venueId=${VENUE}&proposalId=${PROPOSAL}`);
    expect(onChange).toHaveBeenCalledWith(executed, proposalView());
    expect(container.querySelector("[role=alert]")).toBeNull();
  });

  it("says a receipt is still waiting when the latest shows nothing was saved", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(answer(503, {})).mockResolvedValue(answer(200, { scope, proposal: proposalView() })));
    await render();
    await act(async () => button("Confirm receipt")!.click());
    await act(async () => button("Show the latest")!.click());
    expect(container.querySelector("[role=alert]")?.textContent).toContain("Checked just now: this is still waiting for a decision.");
    expect(button("Confirm receipt")!.disabled).toBe(false);
  });

  it("names a confirmed count as a reason a receipt can't be undone", async () => {
    await render(proposalView({ status: "executed", undoEligible: false, canUndo: false, result: executedResult() }));
    expect(container.textContent).toContain("While a confirmed count still includes a delivery, it can’t be taken back or changed, not even its reference. If the assistant made that count and it can still be undone, undo it first. Otherwise count what is really there. Check what stock shows now, including a delivery that replaced this one, and receive only bottles that stock doesn’t show.");
  });

  it("keeps Show cost after a failed read, and says no access only when the server does", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(answer(503, {})).mockResolvedValueOnce(answer(403, {})));
    await render(proposalView({ createdByMe: true, summary: { ...proposalView().summary, hasCost: true } }));
    await act(async () => button("Show cost")!.click());
    expect(container.textContent).toContain("The cost couldn’t load. Try again.");
    expect(container.textContent).not.toContain("not available to you");
    await act(async () => button("Show cost")!.click());
    expect(container.textContent).toContain("Cost is not available to you.");
  });

  it("offers the latest when an undo is refused because the bottles were used since", async () => {
    const executed = proposalView({ status: "executed", result: executedResult() });
    const blocked = { ...executed, undoEligible: false, canUndo: false };
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(answer(409, { code: "STOCK_REVERSAL_UNAVAILABLE", message: "Bottles from this receipt were already used." }))
      .mockResolvedValueOnce(answer(200, { scope, proposal: blocked })));
    const onChange = await render(executed);
    await act(async () => {
      const input = container.querySelector("input")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Wrong delivery");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Undo receipt")!.click());
    await act(async () => button("Show the latest")!.click());
    expect(onChange).toHaveBeenCalledWith(blocked, executed);
    expect(container.textContent).not.toContain("this has not been undone");
  });

  it("keeps the warning that a confirm may have been saved when Reject is pressed with no reason", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(503, {})));
    await render();
    await act(async () => button("Confirm receipt")!.click());
    await act(async () => button("Reject")!.click());
    expect(container.textContent).toContain("Add a short reason first.");
    expect(container.textContent).toContain("this may already have been saved");
    expect(button("Show the latest")).toBeDefined();
  });

  it("doesn't bring an old message back when undo is blocked and then allowed again", async () => {
    const executed = proposalView({ status: "executed", result: executedResult() });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(503, {})));
    await render(executed);
    await act(async () => {
      const input = container.querySelector("input")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Wrong delivery");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Undo receipt")!.click());
    expect(container.querySelector("[role=alert]")).not.toBeNull();
    await render({ ...executed, undoEligible: false, canUndo: false });
    await render(executed);
    expect(container.querySelector("[role=alert]")).toBeNull();
  });
});
