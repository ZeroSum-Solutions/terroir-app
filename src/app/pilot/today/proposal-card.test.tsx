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
  await act(async () => root.render(<ProposalCard proposal={proposal} scope={scope} onChange={onChange} canDecide={canDecide} />));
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
    expect(onChange).toHaveBeenCalledWith(executed);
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
    expect(container.textContent).toContain("Not saved. Retry");
  });

  it("shows a refusal in plain words and offers no action on a closed proposal", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(409, { code: "AGENT_PROPOSAL_DIGEST_MISMATCH", message: "This proposal changed." })));
    await render();
    await act(async () => button("Confirm receipt")!.click());
    expect(container.querySelector("[role=alert]")?.textContent).toBe("This proposal changed.");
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

  it("says which currency the venue uses when the cost was in another one, and reads it for nothing else", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => answer(200, { version: 1, businessId: BUSINESS, venueId: VENUE, settingsVersion: 1, timeZone: null, dayStartHour: null,
      currency: "EUR", updatedAt: null, canEdit: false, recordedCurrencies: null, accountId: PROPOSAL }));
    vi.stubGlobal("fetch", fetchMock);
    await render(proposalView({ status: "failed", failureCode: "STOCK_APPROVAL_UNAVAILABLE" })); expect(fetchMock).not.toHaveBeenCalled();
    await render(proposalView({ status: "failed", failureCode: "STOCK_CURRENCY_MISMATCH" })); await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(container.textContent).toContain("Not saved, and stock didn’t change: the cost isn’t in the currency this venue uses."); expect(container.textContent).toContain("This venue records costs in EUR.");
    fetchMock.mockImplementation(async () => answer(503, {})); await act(async () => root.render(null));
    await render(proposalView({ status: "failed", failureCode: "STOCK_CURRENCY_MISMATCH" })); await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(container.textContent).toContain("Not saved, and stock didn’t change"); expect(container.textContent).not.toContain("records costs in");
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
});
