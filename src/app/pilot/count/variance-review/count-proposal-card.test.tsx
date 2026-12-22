import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BUSINESS,
  DIGEST,
  PROPOSAL,
  VENUE,
  countProposalSummary,
  countProposalView,
  countResult,
} from "@/domains/agents/proposal-view.test-helper";
import type { CountProposalSummary, CountProposalView } from "@/domains/agents";
import { loadCountProposal, loadCountProposals } from "./count-proposal-api";
import { CountProposalCard, countStatusText } from "./count-proposal-card";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotion(props: Record<string, unknown>) {
    const { children, whileTap: _w, transition: _t, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button") } };
});

const scope = { businessId: BUSINESS, venueId: VENUE };
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: false, media: "", onchange: null, addEventListener: vi.fn(),
    removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  });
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
const viewFixture = (overrides?: Record<string, unknown>) => countProposalView(overrides) as CountProposalView;
const summaryFixture = (overrides?: Record<string, unknown>) => countProposalSummary(overrides) as CountProposalSummary;

async function renderCard(proposal: CountProposalView | CountProposalSummary = viewFixture(), onChange = vi.fn()) {
  await act(async () => {
    root.render(<CountProposalCard proposal={proposal} scope={scope} onChange={onChange} />);
  });
  return onChange;
}

async function typeReason(value: string) {
  const input = container.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("count-proposal-api", () => {
  it("fetches count proposal list with kind=count.commit and detail with proposalId", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(answer(200, { scope, proposals: [summaryFixture()], skipped: 1 }))
      .mockResolvedValueOnce(answer(200, { scope, proposal: viewFixture() }));
    vi.stubGlobal("fetch", fetchMock);

    const list = await loadCountProposals(scope);
    expect(fetchMock.mock.calls[0][0]).toBe(
      `/api/pilot/agent/proposals?kind=count.commit&businessId=${BUSINESS}&venueId=${VENUE}`,
    );
    expect(list).toEqual({ kind: "loaded", scope, proposals: [summaryFixture()], skipped: 1 });

    const detail = await loadCountProposal(scope, PROPOSAL);
    expect(fetchMock.mock.calls[1][0]).toBe(
      `/api/pilot/agent/proposals?proposalId=${PROPOSAL}&businessId=${BUSINESS}&venueId=${VENUE}`,
    );
    expect(detail).toEqual({ kind: "loaded", scope, proposal: viewFixture() });
  });
});

describe("CountProposalCard", () => {
  it("renders expected vs observed items, labels, and confirms with the reviewed digest", async () => {
    const confirmed = viewFixture({ status: "executed", undoEligible: true, canUndo: true, result: countResult() });
    const fetchMock = vi.fn().mockResolvedValue(answer(200, { scope, proposal: confirmed }));
    vi.stubGlobal("fetch", fetchMock);

    const onChange = await renderCard();
    const text = container.textContent ?? "";
    expect(text).toContain("Waiting for a decision");
    expect(text).toContain("Synthetic Venue A1");
    expect(text).toContain("Sample Reserve · Synthetic shelf · open bottle");
    expect(text).toContain("Records say 500 ml, counted 400 ml (100 ml less)");
    expect(text).toContain("Records say 4 sealed, counted 3 sealed (1 fewer)");

    await act(async () => button("Confirm count")!.click());
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/pilot/agent/proposals/confirm?businessId=${BUSINESS}&venueId=${VENUE}`);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ proposalId: PROPOSAL, digest: DIGEST });
    expect(onChange).toHaveBeenCalledWith(confirmed);
  });

  it("requires a reason to reject and posts to /reject", async () => {
    const rejected = viewFixture({ status: "rejected" });
    const fetchMock = vi.fn().mockResolvedValue(answer(200, { scope, proposal: rejected }));
    vi.stubGlobal("fetch", fetchMock);

    const onChange = await renderCard();
    await act(async () => button("Reject")!.click());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.querySelector("[role=alert]")?.textContent).toContain("Add a short reason first.");

    await typeReason("Recount needed");
    await act(async () => button("Reject")!.click());
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/pilot/agent/proposals/reject?businessId=${BUSINESS}&venueId=${VENUE}`);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      proposalId: PROPOSAL, digest: DIGEST, reason: "Recount needed",
    });
    expect(onChange).toHaveBeenCalledWith(rejected);
  });

  it("undoes a confirmed count and preserves the same undoKey across retries", async () => {
    const undone = viewFixture({
      status: "executed", undoState: "undone", undoEligible: false, canUndo: false,
      result: countResult(), undoResult: countResult(),
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(answer(503, { message: "unavailable" }))
      .mockResolvedValueOnce(answer(200, { scope, proposal: undone }));
    vi.stubGlobal("fetch", fetchMock);

    const onChange = await renderCard(
      viewFixture({ status: "executed", undoEligible: true, canUndo: true, result: countResult() }),
    );
    expect(container.textContent).toContain("Undoing puts the sealed bottles back as new entries in stock.");

    await typeReason("Entered wrong shelf");
    await act(async () => button("Undo count")!.click());
    expect(container.querySelector("[role=alert]")?.textContent).toContain("this may already have gone through. Show the latest to check.");
    expect(button("Show the latest")).toBeDefined();

    await act(async () => button("Undo count")!.click());
    const keys = fetchMock.mock.calls.map((call) => JSON.parse(call[1].body).undoKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(fetchMock.mock.calls[1][0]).toBe(`/api/pilot/agent/proposals/undo?businessId=${BUSINESS}&venueId=${VENUE}`);
    expect(onChange).toHaveBeenCalledWith(undone);
  });

  it("tells two counted bottles of one wine in one place apart", async () => {
    const [first] = viewFixture().items;
    if (first.kind !== "bottle") throw new Error("fixture order changed");
    await renderCard(viewFixture({ items: [first, { ...first, bottleId: "20000000-0000-4000-8000-0000000abcde" }] }));
    const names = [...container.querySelectorAll("li p:first-child")].map((item) => item.textContent);
    expect(names).toEqual([expect.stringContaining(first.bottleId.slice(-6)), expect.stringContaining("0abcde")]);
  });

  it("offers no decision to someone without count access, and keeps undo separate", async () => {
    await act(async () => root.render(<CountProposalCard proposal={summaryFixture({ status: "pending" })} scope={scope} onChange={vi.fn()} canDecide={false} />));
    expect(button("Confirm count")).toBeUndefined();
    expect(button("Reject")).toBeUndefined();
    expect(container.querySelector("input")).toBeNull();
    expect(container.textContent).not.toContain("Look at the amounts before you confirm.");
    expect(container.textContent).toContain("Someone with count access confirms or rejects this.");
    const executed = viewFixture({ status: "executed", undoEligible: true, canUndo: true, result: countResult() });
    await act(async () => root.render(<CountProposalCard proposal={executed} scope={scope} onChange={vi.fn()} canDecide={false} />));
    expect(button("Undo count")).toBeDefined();
    expect(container.textContent).not.toContain("Someone with count access");
  });

  it("offers the latest when someone else already closed the count", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(answer(409, { code: "AGENT_PROPOSAL_CLOSED", message: "This is already closed." })));
    await renderCard();
    await act(async () => button("Confirm count")!.click());
    expect(container.querySelector("[role=alert]")?.textContent).toContain("This is already closed.");
    expect(button("Show the latest")).toBeDefined();
  });

  it("displays stale-version conflict errors clearly and reloads fresh proposal on demand", async () => {
    const fresh = viewFixture({ status: "stale" });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(answer(409, {
        code: "AGENT_COUNT_BASIS_CHANGED",
        message: "Stock changed after this count was made, so it wasn’t saved. Count again.",
      }))
      .mockResolvedValueOnce(answer(200, { scope, proposal: fresh }));
    vi.stubGlobal("fetch", fetchMock);

    const onChange = await renderCard();
    await act(async () => button("Confirm count")!.click());

    const alert = container.querySelector("[role=alert]");
    expect(alert?.textContent).toContain("Stock changed after this count was made, so it wasn’t saved.");

    const reloadBtn = button("Show the latest");
    expect(reloadBtn).toBeDefined();
    await act(async () => reloadBtn!.click());
    expect(fetchMock.mock.calls[1][0]).toBe(
      `/api/pilot/agent/proposals?proposalId=${PROPOSAL}&businessId=${BUSINESS}&venueId=${VENUE}`,
    );
    expect(onChange).toHaveBeenCalledWith(fresh);
    expect(countStatusText(fresh)).toBe("Out of date: stock changed");
  });
});
