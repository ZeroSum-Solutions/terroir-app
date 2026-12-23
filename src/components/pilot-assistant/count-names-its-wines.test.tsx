import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSINESS, PROPOSAL, VENUE, countProposalRead, countProposalSummary, countProposalView, countResult } from "@/domains/agents/proposal-view.test-helper";
import type { AnyProposalSummary, AnyProposalView } from "@/domains/agents";
import { AssistantProposalInline } from "./assistant-proposal-inline";
import { jsonResponse } from "./chat-fetch.test-helper";
import { CARD_DEADLINE_MS } from "./deadline";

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

  const [bottle, sealed] = countProposalRead().items;
  const LISTS = [["leaves one out", [bottle]], ["repeats one", [bottle, bottle]], ["has two bottles for one lot", [bottle, { ...bottle, bottleId: BUSINESS }]], ["has one too many", [bottle, sealed, { ...sealed, custodyLocationId: BUSINESS }]]] as const;
  it.each(LISTS.flatMap(([name, items]) => ([["Confirm", {}], ["Undo", executed]] as const).map(([action, state]) => [action, name, items, state] as const)))("holds %s while the list %s", async (action, _name, items, state) => {
    reads(countProposalRead({ ...state, items }));
    await show(countProposalRead({ ...state, items }));
    expect(button(action)!.disabled).toBe(true);
    expect(container.textContent).toContain("This list doesn’t match the count");
    await press(action);
    expect(posts()).toEqual([]);
    reads(countProposalRead(state));
    await press("Check the wines again");
    expect(button(action)!.disabled).toBe(false);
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

  /** A Reload hands the open card the same count without its wines, as `Card` can't. */
  const reload = (proposal: AnyProposalView) => act(async () => root.render(<AssistantProposalInline proposal={proposal} asOf={0} scope={scope} onUpdated={updated} />));
  const updated = vi.fn();

  it("doesn't let the look-up end an Undo that is running", async () => {
    let answerUndo = (_: Response) => {}, undo: AbortSignal | null | undefined;
    fetchMock.mockImplementation((_url, init) => {
      if (init?.method !== "POST") return Promise.resolve(jsonResponse({ scope, proposal: countProposalRead(executed) }));
      undo = init.signal;
      return new Promise((resolve) => { answerUndo = resolve; });
    });
    await reload(countProposalRead(executed) as AnyProposalView);
    await press("Undo");
    await reload(unnamed(executed));
    expect(undo?.aborted).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => answerUndo(jsonResponse({ message: "Not available." }, 503)));
    expect(button("Check the wines again")!.disabled).toBe(false);
    expect(container.querySelector("[role=alert]")).not.toBeNull();
    await press("Check the wines again");
    expect(updated).toHaveBeenCalledTimes(1);
  });

  it("says it is looking before it says the wines aren't shown", async () => {
    let answer = (_: Response) => {};
    fetchMock.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await show(unnamed());
    expect(container.textContent).toContain("Looking up which wines these are");
    expect(container.textContent).not.toContain(HELD);
    await act(async () => answer(jsonResponse({ scope, proposal: unnamed() })));
    expect(container.textContent).toContain(HELD);
  });

  /** A connection that hangs: it ends only when the page gives up on it. */
  const hang = () => fetchMock.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
  }));
  const LOOKING = "Looking up which wines these are";

  it("gives up on a look that hangs, and can be asked again", async () => {
    vi.useFakeTimers();
    try {
      hang();
      await show(unnamed());
      expect(container.textContent).toContain(LOOKING);
      await act(async () => vi.advanceTimersByTimeAsync(CARD_DEADLINE_MS));
      expect(container.textContent).toContain(HELD);
      await press("Check the wines again");
      expect(button("Check the wines again")?.disabled ?? true).toBe(true);
      await act(async () => vi.advanceTimersByTimeAsync(CARD_DEADLINE_MS));
      expect(button("Check the wines again")!.disabled).toBe(false);
      reads(countProposalRead());
      await press("Check the wines again");
      expect(button("Confirm")!.disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't take a look that was stopped for one that found nothing", async () => {
    hang();
    await show(unnamed());
    await press("Check the wines again");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain(LOOKING);
    expect(container.textContent).not.toContain(HELD);
  });

  it("doesn't speak of confirming a count that is closed", async () => {
    await show(countProposalSummary({ status: "rejected" }) as AnyProposalSummary);
    expect(button("Check the amounts")).toBeDefined();
    expect(container.textContent).not.toContain("before you");
  });
});
