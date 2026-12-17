import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSINESS, DIGEST, PROPOSAL, VENUE, executedResult, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { ProposalCard, formatCost, statusText } from "./proposal-card";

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

async function render(proposal = proposalView(), onChange = vi.fn()) {
  await act(async () => root.render(<ProposalCard proposal={proposal} scope={scope} onChange={onChange} />));
  return onChange;
}

describe("ProposalCard", () => {
  it("confirms with the digest the person reviewed and shows authoritative wine identity and venue", async () => {
    const executed = proposalView({ status: "executed", result: executedResult() });
    const fetchMock = vi.fn().mockResolvedValue(answer(200, { scope, proposal: executed }));
    vi.stubGlobal("fetch", fetchMock);
    const onChange = await render();
    expect(container.textContent).toContain("Receive 2 packages");
    expect(container.textContent).toContain("Foucault · Clos Rougeard · 2019 · 750 ml bottle");
    expect(container.textContent).toContain("Synthetic Venue A1");
    expect(container.textContent).toContain("Adds +2 to venue stock.");
    await act(async () => button("Confirm receipt")!.click());
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/pilot/agent/proposals/confirm?businessId=${BUSINESS}&venueId=${VENUE}`);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ proposalId: PROPOSAL, digest: DIGEST });
    expect(onChange).toHaveBeenCalledWith(executed);
  });

  it("hides undo when undoEligible is false and never renders ? for unknown counts", async () => {
    await render(proposalView({
      status: "executed",
      undoEligible: false,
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
  });

  it("names statuses and formats cost per package", () => {
    expect(statusText(proposalView({ status: "executed", undoState: "undone" }))).toBe("Undone");
    expect(statusText(proposalView({ status: "failed" }))).toBe("Refused by stock");
    expect(formatCost({ costMinor: "1250", currency: "EUR", basis: "per_package" })).toMatch(/12[.,]50.*per package/);
    expect(formatCost(null)).toBeNull();
  });
});
