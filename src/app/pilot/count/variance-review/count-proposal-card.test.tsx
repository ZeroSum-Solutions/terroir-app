import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BUSINESS,
  DIGEST,
  PROPOSAL,
  PLACE,
  VENUE,
  WINE_IDENTITY,
  countProposalRead,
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
const viewFixture = (overrides?: Record<string, unknown>) => countProposalRead(overrides);
const summaryFixture = (overrides?: Record<string, unknown>) => countProposalSummary(overrides) as CountProposalSummary;

async function renderCard(proposal: CountProposalView | CountProposalSummary = viewFixture(), onChange = vi.fn(), onRead = onChange) {
  await act(async () => {
    root.render(<CountProposalCard proposal={proposal} scope={scope} onChange={onChange} onRead={onRead} />);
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
    expect(text).toContain("Sample Estate · Sample Reserve · 2019 · 750 ml · Synthetic shelf · open bottle");
    expect(text).toContain("Records say 500 ml, counted 400 ml (100 ml less)");
    expect(text).toContain("Records say 4 sealed, counted 3 sealed (1 fewer)");

    await act(async () => button("Confirm count")!.click());
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/pilot/agent/proposals/confirm?businessId=${BUSINESS}&venueId=${VENUE}`);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ proposalId: PROPOSAL, digest: DIGEST });
    expect(onChange).toHaveBeenCalledWith(confirmed, viewFixture());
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
    expect(onChange).toHaveBeenCalledWith(rejected, viewFixture());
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
    expect(onChange).toHaveBeenCalledWith(undone, viewFixture({ status: "executed", undoEligible: true, canUndo: true, result: countResult() }));
  });

  it("tells two counted bottles of one wine in one place apart", async () => {
    const [first] = viewFixture().items;
    if (first.kind !== "bottle") throw new Error("fixture order changed");
    await renderCard(viewFixture({ items: [first, { ...first, bottleId: "20000000-0000-4000-8000-0000000abcde" }] }));
    const names = [...container.querySelectorAll("li p:first-child")].map((item) => item.textContent);
    expect(names).toEqual([expect.stringContaining(first.bottleId.slice(-6)), expect.stringContaining("0abcde")]);
  });

  it("offers no decision to someone without count access, and keeps undo separate", async () => {
    await act(async () => root.render(<CountProposalCard proposal={summaryFixture({ status: "pending" })} scope={scope} onChange={vi.fn()} onRead={vi.fn()} canDecide={false} />));
    expect(button("Confirm count")).toBeUndefined();
    expect(button("Reject")).toBeUndefined();
    expect(container.querySelector("input")).toBeNull();
    expect(container.textContent).not.toContain("Look at the amounts before you confirm.");
    expect(container.textContent).toContain("Someone with count access confirms or rejects this.");
    const executed = viewFixture({ status: "executed", undoEligible: true, canUndo: true, result: countResult() });
    await act(async () => root.render(<CountProposalCard proposal={executed} scope={scope} onChange={vi.fn()} onRead={vi.fn()} canDecide={false} />));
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
    expect(onChange).toHaveBeenCalledWith(fresh, viewFixture());
    expect(countStatusText(fresh)).toBe("Out of date: stock changed");
  });

  const executed = { status: "executed", undoEligible: true, canUndo: true, result: countResult() };
  const text = () => container.textContent ?? "";
  const names = () => [...container.querySelectorAll("[aria-label='Counted items'] li p:first-child")].map((item) => item.textContent);

  it("tells two vintages of one wine apart, and one delivery in two places with the same name", async () => {
    const sealed = viewFixture().items[1];
    if (sealed.kind !== "sealed") throw new Error("fixture order changed");
    const other = "52000000-0000-0000-0000-000000abcdef";
    await renderCard(viewFixture({ items: [sealed, { ...sealed, lotId: "51000000-0000-0000-0000-000000000009", identity: { ...WINE_IDENTITY, vintageYear: 2020 } }] }));
    expect(names()).toEqual(["Sample Estate · Sample Reserve · 2019 · 750 ml · Synthetic shelf · sealed bottles · delivery 000001 · place 000001", "Sample Estate · Sample Reserve · 2020 · 750 ml · Synthetic shelf · sealed bottles · delivery 000009 · place 000001"]);
    await renderCard(viewFixture({ items: [sealed, { ...sealed, custodyLocationId: other }] }));
    expect(names()).toEqual([expect.stringContaining(`place ${PLACE.slice(-6)}`), expect.stringContaining("place abcdef")]);
  });

  it("holds confirm and undo, but not reject, until it can say which wines these are", async () => {
    const plain = countProposalView() as CountProposalView;
    const fetchMock = vi.fn().mockResolvedValue(answer(200, { scope, proposal: viewFixture() }));
    vi.stubGlobal("fetch", fetchMock);
    await renderCard(plain);
    expect(button("Confirm count")!.disabled).toBe(true);
    expect(button("Reject")!.disabled).toBe(false);
    expect(text()).toContain("The producer, vintage and size of these wines aren’t shown, so this can’t be confirmed yet.");
    await act(async () => button("Check the wines again")!.click());
    expect(button("Confirm count")!.disabled).toBe(false);
    expect(names()[0]).toContain("Sample Estate · Sample Reserve · 2019 · 750 ml");
    await renderCard({ ...plain, ...executed, id: "a0000000-0000-0000-0000-000000000002" } as CountProposalView);
    expect(button("Undo count")!.disabled).toBe(true);
  });

  it("holds confirm and undo while the list leaves one out or repeats one", async () => {
    const [bottle] = viewFixture().items;
    for (const items of [[bottle], [bottle, bottle]]) {
      await renderCard(viewFixture({ items }));
      expect(button("Confirm count")!.disabled).toBe(true);
      expect(text()).toContain("This list doesn’t match the count, so this can’t be confirmed yet.");
      await renderCard(viewFixture({ ...executed, items }));
      expect(button("Undo count")!.disabled).toBe(true);
    }
  });

  it("asks for the amounts before undo, then says exactly what undoing changes", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(200, { scope, proposal: viewFixture(executed) })));
    await renderCard(summaryFixture(executed));
    expect(button("Undo count")!.disabled).toBe(true);
    expect(text()).toContain("Look at the amounts before you undo.");
    await act(async () => button("Check the amounts")!.click());
    expect(button("Undo count")!.disabled).toBe(false);
    const effects = [...container.querySelectorAll("[aria-label='What undoing changes'] li")].map((item) => item.textContent);
    expect(effects).toEqual([
      expect.stringMatching(/2019 · 750 ml · Synthetic shelf · open bottle 000001: puts back 100 ml, from 400 ml to 500 ml$/),
      expect.stringMatching(/sealed bottles · delivery 000001 · place 000001: puts back 1 sealed, from 3 sealed to 4 sealed$/),
    ]);
  });

  it("keeps a rejection when details asked for earlier arrive after it", async () => {
    let arrive: (response: Response) => void = () => undefined;
    vi.stubGlobal("fetch", vi.fn((url: string) => (url.includes("/reject")
      ? Promise.resolve(answer(200, { scope, proposal: viewFixture({ status: "rejected" }) }))
      : new Promise<Response>((resolve) => { arrive = resolve; }))));
    const onRead = vi.fn();
    const onChange = vi.fn((next: CountProposalView | CountProposalSummary) => root.render(<CountProposalCard proposal={next} scope={scope} onChange={onChange} onRead={onRead} />));
    await renderCard(summaryFixture(), onChange, onRead);
    await act(async () => button("Check the amounts")!.click());
    await typeReason("Recount needed");
    await act(async () => button("Reject")!.click());
    expect(text()).toContain("Rejected");
    await act(async () => arrive(answer(200, { scope, proposal: viewFixture() })));
    expect(onChange).toHaveBeenCalledTimes(1);
    // The page is told which row the read was about, so it can tell the answer came too late.
    expect(onRead).toHaveBeenCalledWith(viewFixture(), summaryFixture());
    expect(text()).toContain("Rejected");
    expect(button("Confirm count")).toBeUndefined();
  });

  it("takes the decision from a refresh, and keeps the amounts already opened", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(200, { scope, proposal: viewFixture(executed) })));
    await renderCard(summaryFixture(executed));
    await act(async () => button("Check the amounts")!.click());
    await renderCard(summaryFixture({ ...executed, undoState: "undone", undoEligible: false, canUndo: false, undoResult: countResult() }));
    expect(text()).toContain("Undone");
    expect(button("Undo count")).toBeUndefined();
    expect(names()).toHaveLength(2);
  });

  it("names no cause when undo is blocked, because any later change to the stock blocks it", async () => {
    await renderCard(viewFixture({ ...executed, undoEligible: false, canUndo: false }));
    expect(text()).toContain("This can’t be undone, because this stock changed after the count.");
    expect(text()).not.toMatch(/poured|wasted|moved/);
  });

  it("names the one bottle, or delivery and place, a count changes, since stock can hold another that reads the same", async () => {
    const [bottle, sealed] = viewFixture().items;
    await renderCard(viewFixture({ items: [bottle] }));
    expect(names()).toEqual(["Sample Estate · Sample Reserve · 2019 · 750 ml · Synthetic shelf · open bottle 000001"]);
    await renderCard(viewFixture({ items: [sealed] }));
    expect(names()).toEqual([expect.stringMatching(/sealed bottles · delivery 000001 · place 000001$/)]);
  });

  it("keeps the warning and the way to check until a fresh answer comes", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(answer(503, {}))
      .mockResolvedValueOnce(answer(503, {}))
      .mockResolvedValueOnce(answer(200, { scope, proposal: viewFixture() })));
    await renderCard();
    await act(async () => button("Confirm count")!.click());
    await act(async () => button("Show the latest")!.click());
    expect(text()).toContain("The latest couldn’t load. This may already have been saved or changed. Try again.");
    await act(async () => button("Show the latest")!.click());
    expect(text()).toContain("Checked just now: this is still waiting for a decision.");
  });

  it("drops a message once the right to undo has changed", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(503, {})));
    await renderCard(viewFixture(executed));
    await typeReason("Recount needed");
    await act(async () => button("Undo count")!.click());
    expect(container.querySelector("[role=alert]")).not.toBeNull();
    await renderCard(viewFixture({ ...executed, canUndo: false }));
    expect(container.querySelector("[role=alert]")).toBeNull();
    await renderCard(viewFixture(executed));
    expect(container.querySelector("[role=alert]")).toBeNull();
  });

  it.each(["AGENT_COUNT_UNDO_UNAVAILABLE", "AGENT_PROPOSAL_ALREADY_UNDONE"])("offers the latest when an undo is refused with %s", async (code) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(409, { code, message: "It cannot be undone." })));
    await renderCard(viewFixture(executed));
    await typeReason("Recount needed");
    await act(async () => button("Undo count")!.click());
    expect(text()).toContain("It cannot be undone.");
    expect(button("Show the latest")).toBeDefined();
  });

  it("keeps the warning that a confirm may have gone through when Reject is pressed with no reason", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(503, {})));
    await renderCard();
    await act(async () => button("Confirm count")!.click());
    await act(async () => button("Reject")!.click());
    expect(text()).toContain("Add a short reason first.");
    expect(text()).toContain("this may already have gone through");
    expect(button("Show the latest")).toBeDefined();
  });
});
