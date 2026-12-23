import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PROPOSAL, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { emitProposalChanged } from "@/lib/pilot/assistant-events";
import { jsonResponse, pastChat, scopeOf, storedTurn } from "./chat-fetch.test-helper";
import { CHAT, openSheet } from "./sheet-harness.test-helper";

const MADE = { replyText: "Here’s a delivery to check.", resultKind: "proposal", proposalId: PROPOSAL } as const;

let sheet: ReturnType<typeof openSheet>;
const chatReads = () => sheet.server.sent("GET", `/api/pilot/agent/conversations/${CHAT}`).length;
const detail = (over: Parameters<typeof proposalView>[0]) =>
  sheet.server.proposal.mockImplementation(() => jsonResponse({ scope: scopeOf(), proposal: proposalView({ id: PROPOSAL, ...over }) }));
/** Decided somewhere else: on Today, in another tab or on another device. */
const decided = (proposalStatus: string, proposalUndoState = "not_undone") =>
  sheet.server.held.set(CHAT, { chat: pastChat(CHAT, "Receive six bottles."), turns: [storedTurn(1, { ...MADE, proposalStatus, proposalUndoState })] });
const reopen = async () => { await sheet.render({ visible: false }); await sheet.render({ visible: true }); };

beforeEach(async () => {
  sheet = openSheet();
  await sheet.render();
});
afterEach(() => sheet.end());

describe("a proposal decided somewhere else", () => {
  beforeEach(async () => {
    sheet.server.turn.mockImplementation(() => jsonResponse({ scope: scopeOf(), conversation: { id: CHAT, turn: 1 }, message: MADE.replyText,
      result: { kind: "proposal", text: MADE.replyText, proposal: proposalView({ id: PROPOSAL, status: "pending" }) } }));
    decided("pending");
    await sheet.ask("Receive six bottles.");
    expect(sheet.button("Confirm")).toBeDefined();
    sheet.changed.mockClear();
  });

  it("is shown as it stands when the sheet is opened again, without telling the page", async () => {
    decided("executed");
    detail({ status: "executed" });
    await reopen();
    expect(sheet.text()).toContain("Receipt confirmed");
    expect(sheet.button("Confirm")).toBeUndefined();
    expect(sheet.changed).not.toHaveBeenCalled();
  });

  it("can't be confirmed any more even when its details don't load", async () => {
    decided("rejected");
    await reopen();
    expect(sheet.text()).toContain("Rejected");
    expect(sheet.button("Confirm")).toBeUndefined();
  });

  it("gets its details at the next look when they didn't load before", async () => {
    decided("executed");
    await reopen();
    expect(sheet.text()).toContain("Receipt confirmed");
    expect(sheet.button("Undo")).toBeUndefined();
    detail({ status: "executed", undoEligible: true, canUndo: true });
    await reopen();
    expect(sheet.button("Undo")).toBeDefined();
  });

  it.each([["the sheet is shown again", reopen], ["the chat is reloaded", () => sheet.click("Reload chat")]])("stops offering an undo that is no longer allowed when %s", async (_, look) => {
    decided("executed");
    detail({ status: "executed", undoEligible: true, canUndo: true });
    await reopen();
    await look();
    expect(sheet.button("Undo")).toBeDefined();
    detail({ status: "executed", undoEligible: false, canUndo: false });
    await look();
    expect(sheet.text()).toContain("Receipt confirmed");
    expect(sheet.button("Undo")).toBeUndefined();
    const looked = sheet.server.sent("GET", "/api/pilot/agent/proposals").length;
    await look();
    expect(sheet.server.sent("GET", "/api/pilot/agent/proposals")).toHaveLength(looked);
  });

  it("is read again when another part of the page says that something was decided", async () => {
    decided("executed", "undone");
    detail({ status: "executed", undoState: "undone" });
    await act(async () => emitProposalChanged(scopeOf()));
    await sheet.settle();
    expect(sheet.text()).toContain("Undone");
    expect(sheet.button("Undo")).toBeUndefined();
  });

  it("asks for nothing more when nothing changed", async () => {
    await reopen();
    expect(chatReads()).toBe(1);
    expect(sheet.server.sent("GET", "/api/pilot/agent/proposals")).toHaveLength(0);
    expect(sheet.button("Confirm")).toBeDefined();
  });

  it("never replaces a newer decision made here with what was read before it", async () => {
    let answer!: (response: Response) => void;
    decided("pending");
    const real = sheet.server.fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      if (url.includes("/proposals/confirm")) return Promise.resolve(jsonResponse({ scope: scopeOf(), proposal: proposalView({ id: PROPOSAL, status: "executed" }) }));
      if (url.includes(`/conversations/${CHAT}`)) return new Promise<Response>((resolve) => { answer = resolve; });
      return real(url, init);
    });
    await reopen();
    await sheet.click("Confirm");
    await act(async () => answer(jsonResponse({ scope: scopeOf(), conversation: { id: CHAT, lastTurn: 1 }, turns: [storedTurn(1, { ...MADE, proposalStatus: "stale" })] })));
    await sheet.settle();
    expect(sheet.text()).toContain("Receipt confirmed");
  });
});

it("says that a confirmed receipt was undone since when its chat is opened, and brings such a note up to date", async () => {
  decided("executed");
  await sheet.openPast(CHAT);
  expect(sheet.text()).toContain("This was confirmed. The details are on Today.");
  decided("executed", "undone");
  await reopen();
  expect(sheet.text()).toContain("This was confirmed and then undone.");
  await sheet.click("Reload chat");
  expect(sheet.text()).toContain("This was confirmed and then undone.");
});

it("asks for the proposal itself when the chat can't say how it stands", async () => {
  decided("pending");
  await sheet.openPast(CHAT);
  expect(sheet.text()).toContain("This is waiting for a decision.");
  sheet.server.held.get(CHAT)!.turns = [storedTurn(1, MADE)];
  detail({ status: "rejected" });
  await reopen();
  expect(sheet.text()).toContain("This was rejected, so stock didn’t change.");
});
