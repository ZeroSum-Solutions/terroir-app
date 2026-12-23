import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CountProposalView } from "@/domains/agents";
import {
  BOTTLE, BUSINESS, LOT, PLACE, PROPOSAL, VENUE, WINE_IDENTITY, countProposalRead, countProposalView, countResult,
} from "@/domains/agents/proposal-view.test-helper";
import { wineLabel } from "@/domains/agents/tools/labels";
import { AssistantProposalInline } from "./assistant-proposal-inline";
import { jsonResponse, scopeOf } from "./chat-fetch.test-helper";
import { CHAT, openSheet } from "./sheet-harness.test-helper";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const OTHER_PROPOSAL = "40000000-0000-0000-0000-0000000000ff", OTHER_LOT = "51000000-0000-0000-0000-0000000000ff";
const OTHER_BUSINESS = "10000000-0000-0000-0000-0000000000ff", OTHER_VENUE = "20000000-0000-0000-0000-0000000000ff";
const LATER = { ...WINE_IDENTITY, vintageYear: 2020 }, OLD = wineLabel(WINE_IDENTITY), NEW = wineLabel(LATER);
const CONFIRMED = { status: "executed", result: countResult(), undoEligible: true, canUndo: true };
const UNDONE = { status: "executed", result: countResult(), undoState: "undone" };
const REJECTED = { status: "rejected" };

const count = (over: Record<string, unknown> = {}) => countProposalView(over) as CountProposalView;
/** The read of a count whose every wine is `identity`. */
const readAs = (identity: typeof WINE_IDENTITY, over: Record<string, unknown> = {}) => {
  const view = countProposalRead(over);
  return { ...view, items: view.items.map((item) => ({ ...item, identity })) };
};
const answerOf = (proposal: unknown) => jsonResponse({ scope: scopeOf(), proposal });

describe("a count card on its own", () => {
  type Held = { url: string; init: RequestInit; answer: (response: Response) => Promise<void> };
  let container: HTMLDivElement, root: Root, held: Held[];
  const onUpdated = vi.fn();
  const text = () => container.textContent ?? "";
  const button = (name: string) => Array.from(container.querySelectorAll("button")).find((item) => item.textContent?.trim() === name)!;
  const show = (proposal: CountProposalView, scope = scopeOf()) =>
    act(async () => root.render(<AssistantProposalInline proposal={proposal} asOf={1} scope={scope} onUpdated={onUpdated} />));

  beforeEach(() => {
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
    held = [];
    onUpdated.mockReset();
    // Holds every request until the test answers it, even one that was given up.
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => new Promise<Response>((resolve) => {
      held.push({ url, init, answer: (response) => act(async () => { resolve(response); await new Promise((done) => setTimeout(done)); }) });
    }));
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

  it("gives each delivery its own vintage", async () => {
    const items = [
      { kind: "sealed", lotId: LOT, custodyLocationId: PLACE, wineName: "Sample Reserve", locationLabel: "Bar", expectedPackages: 4, countedPackages: 3, postingVersion: 2 },
      { kind: "sealed", lotId: OTHER_LOT, custodyLocationId: PLACE, wineName: "Sample Reserve", locationLabel: "Bar", expectedPackages: 6, countedPackages: 5, postingVersion: 2 },
    ];
    await show(count({ items }));
    expect(text()).not.toContain("vintage");
    await held[0].answer(answerOf(count({ items: [{ ...items[1], identity: LATER }, { ...items[0], identity: WINE_IDENTITY }] })));
    const lines = Array.from(container.querySelectorAll("li")).map((line) => line.textContent);
    expect(lines[0]).toContain(OLD);
    expect(lines[0]).toContain("you counted 3");
    expect(lines[1]).toContain(NEW);
    expect(lines[1]).toContain("you counted 5");
  });

  it.each([
    ["proposal", { id: OTHER_PROPOSAL }], ["business", { businessId: OTHER_BUSINESS }], ["venue", { venueId: OTHER_VENUE }],
  ])("ignores an answer for another %s with the same delivery", async (_, over) => {
    await show(count());
    await held[0].answer(answerOf(countProposalRead(over)));
    expect(text()).toContain("Sample Reserve");
    expect(text()).not.toContain(OLD);
  });

  it.each([
    ["proposal", { id: OTHER_PROPOSAL }, scopeOf()], ["business", { businessId: OTHER_BUSINESS }, { businessId: OTHER_BUSINESS, venueId: VENUE }], ["venue", { venueId: OTHER_VENUE }, scopeOf(OTHER_VENUE)],
  ])("never shows wines read for the one before in another %s", async (_, over, scope) => {
    await show(count());
    await held[0].answer(answerOf(countProposalRead()));
    expect(text()).toContain(OLD);
    await show(count(over), scope);
    expect(text()).not.toContain(OLD);
    await held[1].answer(answerOf(readAs(LATER, over)));
    expect(text()).toContain(NEW);
  });

  it("uses no wines read for another version of the count", async () => {
    await show(count());
    await held[0].answer(answerOf(readAs(LATER, { digest: "f".repeat(64) })));
    expect(text()).not.toContain(NEW);
    expect(text()).toContain("Sample Reserve");
  });

  it("reads the wines again when the same count changes its digest", async () => {
    const changed = "e".repeat(64);
    await show(count());
    await held[0].answer(answerOf(countProposalRead()));
    expect(text()).toContain(OLD);
    await show(count({ digest: changed }));
    expect(text()).not.toContain(OLD);
    expect(held).toHaveLength(2);
    await held[1].answer(answerOf(readAs(LATER, { digest: changed })));
    expect(text()).toContain(NEW);
  });

  it("gives up a read when another count takes its place, and takes nothing from it later", async () => {
    await show(count());
    await show(count({ id: OTHER_PROPOSAL }));
    expect(held[0].init.signal?.aborted).toBe(true);
    await held[1].answer(answerOf(readAs(LATER, { id: OTHER_PROPOSAL })));
    await held[0].answer(answerOf(countProposalRead()));
    expect(text()).toContain(NEW);
    expect(held).toHaveLength(2);
  });

  it("reads nothing for a card that can't be confirmed or undone, or that already says its wines", async () => {
    for (const over of [REJECTED, UNDONE, { status: "failed" }, { status: "stale" }]) await show(count(over));
    await show(countProposalRead());
    expect(held).toEqual([]);
  });

  it("keeps the names it has when the read fails, asks once, and leaves Confirm open", async () => {
    await show(count());
    await held[0].answer(jsonResponse({ message: "Unavailable." }, 503));
    expect(text()).toContain("Sample Reserve");
    expect(text()).not.toContain("vintage unknown");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(button("Confirm").disabled).toBe(false);
    expect(held).toHaveLength(1);
  });

  it("sends the same Confirm whether or not the wines were read", async () => {
    const sent: unknown[] = [];
    for (const read of [false, true]) {
      await act(async () => root.render(null));
      held = [];
      await show(count());
      if (read) await held[0].answer(answerOf(countProposalRead()));
      expect(button("Confirm").disabled).toBe(false);
      await act(async () => button("Confirm").click());
      const { url, init } = held.at(-1)!;
      sent.push([url, init.method, JSON.parse(String(init.body))]);
    }
    expect(sent[0]).toEqual([`/api/pilot/agent/proposals/confirm?businessId=${BUSINESS}&venueId=${VENUE}`, "POST", { proposalId: PROPOSAL, digest: count().digest }]);
    expect(sent[1]).toEqual(sent[0]);
  });

  it("keeps wines that arrive while a decision is on its way", async () => {
    await show(count());
    await act(async () => button("Reject").click());
    await held[0].answer(answerOf(countProposalRead()));
    await held[1].answer(answerOf(count(REJECTED)));
    expect((onUpdated.mock.calls[0][0] as CountProposalView).items.map((item) => item.identity)).toEqual([WINE_IDENTITY, WINE_IDENTITY]);
  });

  it("keeps the wines a card came with", async () => {
    await show(countProposalRead());
    await act(async () => button("Reject").click());
    await held[0].answer(answerOf(count(REJECTED)));
    expect((onUpdated.mock.calls[0][0] as CountProposalView).items[0]).toMatchObject({ bottleId: BOTTLE, identity: WINE_IDENTITY });
  });
});

describe("a count card in the chat", () => {
  let sheet: ReturnType<typeof openSheet>;
  let decided: Record<string, unknown>;
  let readCard: () => Response | Promise<Response>;
  const reopen = async () => {
    await sheet.render({ open: false });
    expect(sheet.text()).not.toContain("Sample Reserve");
    await sheet.render({ open: true });
  };

  beforeEach(async () => {
    sheet = openSheet();
    await sheet.render({ open: true });
    readCard = () => answerOf(countProposalRead());
    sheet.server.proposal.mockImplementation(() => readCard());
    sheet.server.turn.mockImplementation(() => jsonResponse({ scope: scopeOf(), conversation: { id: CHAT, turn: 1 }, message: "Here’s a count to check.",
      result: { kind: "proposal", text: "Here’s a count to check.", proposal: count() } }));
    const chats = sheet.server.fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (/\/proposals\/(?:confirm|reject|undo)\?/.test(url) ? Promise.resolve(answerOf(count(decided))) : chats(url, init)));
  });
  afterEach(() => sheet.end());
  const decide = async (name: string, end: Record<string, unknown>) => { decided = end; await sheet.click(name); };

  it("shows the vintage and size, and keeps them after Reject and after the sheet is closed and opened", async () => {
    await sheet.ask("I counted some bottles.");
    expect(sheet.text()).toContain(OLD);
    await decide("Reject", REJECTED);
    expect(sheet.text()).toContain("Rejected");
    expect(sheet.text()).toContain(OLD);
    await reopen();
    expect(sheet.text()).toContain(OLD);
  });

  it("shows them again when a card still waiting for a decision is closed and opened", async () => {
    await sheet.ask("I counted some bottles.");
    expect(sheet.text()).toContain(OLD);
    await reopen();
    expect(sheet.text()).toContain(OLD);
    expect(sheet.button("Confirm")).toBeDefined();
  });

  it("keeps them after Confirm, then Undo, and after the sheet is closed and opened", async () => {
    await sheet.ask("I counted some bottles.");
    await decide("Confirm", CONFIRMED);
    expect(sheet.text()).toContain(OLD);
    await decide("Undo", UNDONE);
    expect(sheet.text()).toContain("Undone");
    expect(sheet.text()).toContain(OLD);
    await reopen();
    expect(sheet.text()).toContain(OLD);
  });

  it("still shows them when Confirm was pressed before they were read", async () => {
    let arrive: (response: Response) => void = () => undefined;
    readCard = () => new Promise((resolve) => { arrive = resolve; });
    await sheet.ask("I counted some bottles.");
    await decide("Confirm", CONFIRMED);
    expect(sheet.text()).toContain("Count confirmed");
    expect(sheet.text()).not.toContain(OLD);
    arrive(answerOf(countProposalRead(CONFIRMED)));
    await sheet.settle();
    expect(sheet.text()).toContain(OLD);
    expect(sheet.button("Undo")).toBeDefined();
    expect(sheet.server.proposal).toHaveBeenCalledTimes(1);
  });
});
