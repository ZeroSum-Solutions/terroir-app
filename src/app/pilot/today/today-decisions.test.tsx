import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSINESS, VENUE, countProposalRead, countProposalSummary, countProposalView, countResult, executedResult, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { TodayClient } from "./today-client";

vi.mock("./today-access-api", () => ({ loadVenueCapabilities: async () => null }));
vi.mock("motion/react", () => ({
  motion: { button: ({ children, whileTap: _w, transition: _t, ...dom }: Record<string, unknown>) => createElement("button", dom, children as ReactNode) },
}));

const scope = { businessId: BUSINESS, venueId: VENUE };
const id = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

let root: Root;
let container: HTMLDivElement;
/** What the server holds now. A test changes it as a decision lands. */
let receipts: unknown[];
let counts: unknown[];
let details: Record<string, unknown>;
let onPost: (url: string) => unknown;
/** Set to make the answer to a decision wait until the test lets it land. */
let heldPost: (() => Promise<Response>) | null;
let countList: () => Promise<Response>;
/** Set to make reads of a single one wait until the test lets them land. */
let held: (() => Promise<Response>) | null;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  });
  receipts = []; counts = []; details = {}; held = null; heldPost = null;
  countList = async () => json(200, { scope, proposals: counts, skipped: 0 });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/pilot/brief")) return json(503, {});
    if (init?.method === "POST" && heldPost) return heldPost();
    if (init?.method === "POST") return json(200, { proposal: onPost(url) });
    const asked = /proposalId=([^&]+)/.exec(url)?.[1];
    const late = asked && held ? held() : null;
    if (late) return late;
    if (asked) return details[asked] ? json(200, { scope, proposal: details[asked] }) : json(503, {});
    return url.includes("kind=count.commit") ? countList() : json(200, { scope, proposals: receipts });
  }));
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

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
async function render(openedId?: string) { await act(async () => root.render(<TodayClient initialScope={scope} openedId={openedId} />)); await settle(); }
const button = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === text);
async function press(text: string) { await act(async () => button(text)!.click()); await settle(); }
const receiptText = () => container.querySelector("[data-proposal-id]")?.textContent ?? "";
const countIds = () => [...container.querySelectorAll("[data-count-proposal-id]")].map((item) => item.getAttribute("data-count-proposal-id"));
async function search(value: string) {
  const input = container.querySelector<HTMLInputElement>("input[type='search']")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("decisions on Today", () => {
  it("keeps a confirmed receipt when a list read begun before it arrives late", async () => {
    receipts = [proposalView({ id: id(1) })];
    await render();
    let arrive: (response: Response) => void = () => undefined;
    countList = () => new Promise((resolve) => { arrive = resolve; });
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:proposal-changed", { detail: scope })); });
    await settle();
    const late = arrive;
    onPost = () => { const done = proposalView({ id: id(1), status: "executed", result: executedResult() }); receipts = [done]; return done; };
    countList = async () => json(200, { scope, proposals: [], skipped: 0 });
    await press("Confirm receipt");
    expect(receiptText()).toContain("Received");
    await act(async () => late(json(200, { scope, proposals: [], skipped: 0 })));
    await settle();
    expect(receiptText()).toContain("Received");
    expect(button("Confirm receipt")).toBeUndefined();
  });

  it("takes Undo off a receipt once a count of its bottles is confirmed", async () => {
    const receipt = proposalView({ id: id(1), status: "executed", result: executedResult() });
    receipts = [receipt];
    counts = [countProposalSummary({ id: id(2) })];
    details[id(2)] = countProposalRead({ id: id(2) });
    await render();
    expect(button("Undo receipt")).toBeDefined();
    await press("Check the amounts");
    onPost = () => {
      receipts = [{ ...receipt, undoEligible: false, canUndo: false }];
      counts = [countProposalSummary({ id: id(2), status: "executed", undoEligible: true, canUndo: true, result: countResult() })];
      return countProposalRead({ id: id(2), status: "executed", undoEligible: true, canUndo: true, result: countResult() });
    };
    await press("Confirm count");
    expect(button("Undo receipt")).toBeUndefined();
    expect(receiptText()).toContain("If the assistant made that count and it can still be undone, undo it first.");
    // The amounts stay open through the refresh, so the count can be undone without opening them again.
    expect(button("Undo count")!.disabled).toBe(false);
  });

  it("shows a count undone elsewhere as undone, even with its amounts open", async () => {
    const executed = { id: id(2), status: "executed", undoEligible: true, canUndo: true, result: countResult() };
    counts = [countProposalSummary(executed)];
    details[id(2)] = countProposalRead(executed);
    await render();
    await press("Check the amounts");
    counts = [countProposalSummary({ ...executed, undoState: "undone", undoEligible: false, canUndo: false, undoResult: countResult() })];
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:proposal-changed", { detail: scope })); });
    await settle();
    expect(container.querySelector("[data-count-proposal-id]")?.textContent).toContain("Undone");
    expect(button("Undo count")).toBeUndefined();
  });

  it("never says a wine isn't in a count it couldn't look inside, and finds it when asked to look", async () => {
    counts = [1, 2, 3, 4].map((n) => countProposalSummary({ id: id(n) }));
    const [, sealed] = countProposalRead().items;
    for (const n of [1, 2, 3]) details[id(n)] = countProposalRead({ id: id(n) });
    await render();
    await search("Chablis");
    expect(container.textContent).not.toContain("Nothing matches these filters.");
    expect(container.textContent).toContain("4 counts weren’t searched for wines, because their wines haven’t been looked up.");
    details[id(3)] = countProposalRead({ id: id(3), items: [{ ...sealed, wineName: "Hill Chablis", identity: { ...sealed.identity, wineName: "Hill Chablis" } }] });
    await press("Search them too");
    expect(countIds()).toEqual([id(3)]);
    expect(container.textContent).toContain("1 count wasn’t searched for wines, because its wines haven’t been looked up. Some couldn’t load. Try again.");
    details[id(4)] = countProposalRead({ id: id(4) });
    await press("Search it too");
    expect(container.textContent).not.toContain("searched for wines");
    await search("Sample Estate 2019");
    expect(countIds()).toEqual([id(1), id(2), id(3), id(4)]);
    await search("Riesling");
    expect(container.textContent).toContain("Nothing matches these filters.");
  });
});

const typeReason = async (value: string) => {
  const input = container.querySelector<HTMLInputElement>("article input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const changedElsewhere = async () => {
  await act(async () => { window.dispatchEvent(new CustomEvent("terroir:proposal-changed", { detail: scope })); });
  await settle();
};
/** Holds the next single read. The returned function lets it land. */
function holdRead() {
  let arrive: (response: Response) => void = () => undefined;
  held = () => new Promise((resolve) => { arrive = resolve; });
  return async (proposal: unknown) => {
    await act(async () => arrive(json(200, { scope, proposal })));
    await settle(); await settle();
  };
}
const countCard = (n: number) => container.querySelector(`[data-count-proposal-id="${id(n)}"]`)!;

describe("answers that land late on Today", () => {
  const canUndoCount = { id: id(2), status: "executed", undoEligible: true, canUndo: true, result: countResult() };
  const canUndoReceipt = proposalView({ id: id(1), status: "executed", result: executedResult(), undoEligible: true, canUndo: true });

  it("keeps a rejected count rejected when its amounts, asked for before, arrive after it changed section", async () => {
    counts = [countProposalSummary({ id: id(2) })];
    await render();
    const land = holdRead();
    await press("Check the amounts");
    await typeReason("Recount");
    onPost = () => { counts = [countProposalSummary({ id: id(2), status: "rejected" })]; return countProposalView({ id: id(2), status: "rejected" }); };
    await press("Reject");
    await land(countProposalRead({ id: id(2) }));
    expect(countCard(2).textContent).toContain("Rejected");
    expect(countCard(2).textContent).toContain("Records say 500 ml, counted 400 ml");
    expect(button("Confirm count")).toBeUndefined();
  });

  it("keeps a receipt received when an earlier Show the latest arrives after a refresh", async () => {
    receipts = [proposalView({ id: id(1) })];
    await render();
    onPost = () => ({ nonsense: true });
    await press("Confirm receipt");
    const land = holdRead();
    await press("Show the latest");
    receipts = [canUndoReceipt];
    await changedElsewhere();
    await land(proposalView({ id: id(1) }));
    expect(receiptText()).toContain("Received");
    expect(button("Confirm receipt")).toBeUndefined();
  });

  it("never brings one person's undo into the next session", async () => {
    counts = [countProposalSummary(canUndoCount)];
    await render();
    const land = holdRead();
    await press("Check the amounts");
    counts = [countProposalSummary({ ...canUndoCount, canUndo: false })];
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await settle(); await settle();
    await land(countProposalRead(canUndoCount));
    expect(button("Undo count")).toBeUndefined();
    expect(countCard(2).textContent).not.toContain("Records say");
  });

  it("keeps Undo off when a list read begun before the newer answer arrives", async () => {
    receipts = [canUndoReceipt];
    await render();
    let late: (response: Response) => void = () => undefined;
    countList = () => new Promise((resolve) => { late = resolve; });
    await changedElsewhere();
    const landList = late;
    await typeReason("Wrong delivery");
    onPost = () => ({ nonsense: true });
    await press("Undo receipt");
    details[id(1)] = { ...canUndoReceipt, undoEligible: false, canUndo: false };
    await press("Show the latest");
    expect(button("Undo receipt")).toBeUndefined();
    await act(async () => landList(json(200, { scope, proposals: [], skipped: 0 })));
    await settle();
    expect(button("Undo receipt")).toBeUndefined();
  });

  it("rejects a count nobody opened without a false warning, and still says a search left it out", async () => {
    counts = [1, 2, 3, 4].map((n) => countProposalSummary({ id: id(n) }));
    await render();
    const target = container.querySelector("article")!.getAttribute("data-count-proposal-id")!;
    await typeReason("Recount");
    onPost = () => {
      counts = counts.map((count) => ((count as { id: string }).id === target ? countProposalSummary({ id: target, status: "rejected" }) : count));
      return countProposalView({ id: target, status: "rejected" });
    };
    await press("Reject");
    const card = container.querySelector(`[data-count-proposal-id="${target}"]`)!;
    expect(card.textContent).toContain("Rejected");
    expect(card.textContent).not.toContain("aren’t shown");
    await search("Sample Estate");
    expect(container.textContent).toContain("4 counts weren’t searched for wines");
  });

  it("says a count couldn't be searched when its wines still can't be read", async () => {
    counts = [1, 2, 3, 4].map((n) => countProposalSummary({ id: id(n) }));
    for (const n of [1, 2, 3, 4]) details[id(n)] = countProposalView({ id: id(n) });
    await render();
    await search("Sample Estate");
    await press("Search them too");
    expect(container.textContent).toContain("4 counts weren’t searched for wines, because their wines haven’t been looked up. Some couldn’t load. Try again.");
  });
});

/** Starts a list read that waits on its counts. The returned function lets it land with what it read when it began. */
async function holdList() {
  const began = counts;
  let arrive: (response: Response) => void = () => undefined;
  countList = () => new Promise((resolve) => { arrive = resolve; });
  await changedElsewhere();
  countList = async () => json(200, { scope, proposals: counts, skipped: 0 });
  return async () => {
    await act(async () => arrive(json(200, { scope, proposals: began, skipped: 0 })));
    await settle();
  };
}

describe("an answer that says more than the list on Today", () => {
  const executedCount = { id: id(2), status: "executed", undoEligible: true, canUndo: true, result: countResult() };
  const undoneCount = { ...executedCount, undoState: "undone", undoEligible: false, canUndo: false, undoResult: countResult() };
  const receivedReceipt = proposalView({ id: id(1), status: "executed", result: executedResult(), undoEligible: true, canUndo: true });

  it("reads the list again when a count's amounts, landing after an older list, say it was confirmed", async () => {
    counts = [countProposalSummary({ id: id(2) })];
    await render();
    const landList = await holdList();
    const land = holdRead();
    await press("Check the amounts");
    counts = [countProposalSummary(executedCount)];
    await landList();
    await land(countProposalRead(executedCount));
    expect(countCard(2).textContent).toContain("Count confirmed");
    expect(button("Confirm count")).toBeUndefined();
  });

  it("reads the list again when Show the latest, landing after an older list, says a receipt was received", async () => {
    receipts = [proposalView({ id: id(1) })];
    await render();
    onPost = () => ({ nonsense: true });
    await press("Confirm receipt");
    const landList = await holdList();
    const land = holdRead();
    await press("Show the latest");
    await landList();
    receipts = [receivedReceipt];
    await land(receivedReceipt);
    expect(receiptText()).toContain("Received");
    expect(button("Confirm receipt")).toBeUndefined();
  });

  it("answers Show the latest even when the list was refreshed meanwhile without a change", async () => {
    receipts = [proposalView({ id: id(1) })];
    await render();
    onPost = () => ({ nonsense: true });
    await press("Confirm receipt");
    const land = holdRead();
    await press("Show the latest");
    await changedElsewhere();
    await land(proposalView({ id: id(1) }));
    expect(receiptText()).toContain("Checked just now: this is still waiting for a decision.");
  });

  it("shows counts a search finds already confirmed as confirmed, with no Confirm", async () => {
    counts = [1, 2, 3, 4].map((n) => countProposalSummary({ id: id(n) }));
    await render();
    for (const n of [1, 2, 3, 4]) details[id(n)] = countProposalRead({ ...executedCount, id: id(n) });
    counts = [1, 2, 3, 4].map((n) => countProposalSummary({ ...executedCount, id: id(n) }));
    // Even when the list can't be read again, what the search read is shown.
    countList = async () => json(503, {});
    await search("Sample Estate");
    await press("Search them too");
    expect(countIds()).toHaveLength(4);
    expect(container.textContent).not.toContain("Waiting for a decision");
    expect(button("Confirm count")).toBeUndefined();
  });

  it.each([["reads", 200], ["can't read", 503]])("keeps a count undone when a slow confirm lands after it and Today %s the list again", async (_how, status) => {
    counts = [countProposalSummary({ id: id(2) })];
    details[id(2)] = countProposalRead({ id: id(2) });
    await render();
    await press("Check the amounts");
    let landPost: (response: Response) => void = () => undefined;
    heldPost = () => new Promise((resolve) => { landPost = resolve; });
    await press("Confirm count");
    counts = [countProposalSummary(undoneCount)];
    await changedElsewhere();
    expect(countCard(2).textContent).toContain("Undone");
    countList = async () => json(status as number, { scope, proposals: counts, skipped: 0 });
    await act(async () => landPost(json(200, { proposal: countProposalRead(executedCount) })));
    await settle();
    expect(countCard(2).textContent).toContain("Undone");
    expect(button("Undo count")).toBeUndefined();
  });

  it("never offers a reason typed to reject as the reason to undo", async () => {
    counts = [countProposalSummary({ id: id(2) })];
    await render(id(2));
    await typeReason("Wrong shelf");
    counts = [countProposalSummary(executedCount)];
    await changedElsewhere();
    expect(countCard(2).textContent).toContain("Reason, if you undo");
    expect(countCard(2).querySelector("input")!.value).toBe("");
    await typeReason("Counted twice");
    await changedElsewhere();
    expect(countCard(2).querySelector("input")!.value).toBe("Counted twice");
  });
});
