import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSINESS, PROPOSAL, VENUE, countProposalRead, countProposalSummary, countProposalView, countResult } from "@/domains/agents/proposal-view.test-helper";
import type { AnyProposalSummary, AnyProposalView } from "@/domains/agents";
import { AssistantProposalInline } from "./assistant-proposal-inline";
import { jsonResponse } from "./chat-fetch.test-helper";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const scope = { businessId: BUSINESS, venueId: VENUE };
const executed = { status: "executed", undoEligible: true, canUndo: true, result: countResult() };
/** A count as an answer or a decision carries it: wine names, but no producer, vintage or size. */
const unnamed = (overrides?: Record<string, unknown>) => countProposalView(overrides) as AnyProposalView;
const HELD = "The producer, vintage and size of these wines aren’t shown";

let container: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const button = (name: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === name);
const names = () => [...container.querySelectorAll("[aria-label='Counted items'] li")].map((item) => item.textContent);
const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => url.split("?")[0]);
const press = (name: string) => act(async () => button(name)!.click());

function Card({ first }: { first: AnyProposalView | AnyProposalSummary }) {
  const [proposal, setProposal] = useState(first);
  return <AssistantProposalInline proposal={proposal} asOf={0} scope={scope} onUpdated={setProposal} />;
}
const show = (proposal: AnyProposalView | AnyProposalSummary) => act(async () => root.render(<Card key={proposal.status} first={proposal} />));
const reads = (proposal: AnyProposalView) => fetchMock.mockImplementation(async () => jsonResponse({ scope, proposal }));

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("a count in the chat", () => {
  it("looks up which wines they are by itself, and names each in full as Today does", async () => {
    reads(countProposalRead());
    await show(unnamed());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(names()[0]).toContain("Sample Estate · Sample Reserve · 2019 · 750 ml · Synthetic shelf · open bottle 000001");
    expect(names()[1]).toContain("Sample Estate · Sample Reserve · 2019 · 750 ml · Synthetic shelf · sealed bottles · delivery 000001 · place 000001");
    expect(button("Confirm")!.disabled).toBe(false);
    expect(container.textContent).not.toContain(HELD);
  });

  it.each([["Confirm", "confirmed", {}], ["Undo", "undone", executed]] as const)("holds %s while a wine isn't known, and tries again when asked", async (name, done, state) => {
    reads(unnamed(state));
    await show(unnamed(state));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(button(name)!.disabled).toBe(true);
    expect(container.textContent).toContain(`${HELD}, so this can’t be ${done} yet.`);
    await press(name);
    expect(posts()).toEqual([]);

    reads(countProposalRead(state));
    await press("Check the wines again");
    expect(button(name)!.disabled).toBe(false);
    expect(names()[0]).toContain("2019 · 750 ml");
  });

  it("still lets it be rejected", async () => {
    reads(unnamed());
    await show(unnamed());
    expect(button("Reject")!.disabled).toBe(false);
  });

  it("asks for the amounts before Undo too", async () => {
    reads(countProposalRead(executed));
    await show(countProposalSummary(executed) as AnyProposalSummary);
    expect(button("Undo")!.disabled).toBe(true);
    expect(container.textContent).toContain("before you undo");
    await press("Check the amounts");
    expect(button("Undo")!.disabled).toBe(false);
  });

  it("keeps the names through Confirm, whose answer has none, so Undo says which wines too", async () => {
    await show(countProposalRead());
    reads(unnamed(executed));
    await press("Confirm");
    expect(posts()).toEqual(["/api/pilot/agent/proposals/confirm"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(names()[0]).toContain("Sample Estate · Sample Reserve · 2019 · 750 ml");
    expect(button("Undo")!.disabled).toBe(false);
    expect(container.querySelector(`[data-proposal-id="${PROPOSAL}"]`)?.getAttribute("data-proposal-status")).toBe("executed");
  });
});
