import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { countProposalRead, countProposalView, PROPOSAL, proposalView } from "@/domains/agents/proposal-view.test-helper";
import type { AssistantThreadEntry } from "./assistant-thread-item";
import { jsonResponse, scopeOf, storedTurn } from "./chat-fetch.test-helper";
import { inOrder } from "./decision-order";
import { CHAT, openSheet } from "./sheet-harness.test-helper";

const MADE = { replyText: "Here’s a delivery to check.", resultKind: "proposal", proposalId: PROPOSAL } as const;
const UNKNOWN = "Ask Terroir isn’t available right now.";
type Card = Parameters<typeof proposalView>[0];
type Held = { url: string; answer: (response: Response) => void };

let sheet: ReturnType<typeof openSheet>;
/** Every read and decision from here on waits until the test answers it, in the order the test chooses. */
let held: Held[];

const chatJson = (proposalStatus: string, proposalUndoState = "not_undone") =>
  jsonResponse({ scope: scopeOf(), conversation: { id: CHAT, lastTurn: 1 }, turns: [storedTurn(1, { ...MADE, proposalStatus, proposalUndoState })] });
const cardJson = (over: Card) => jsonResponse({ scope: scopeOf(), proposal: proposalView({ id: PROPOSAL, ...over }) });
const CONFIRMED: Card = { status: "executed", undoEligible: true, canUndo: true };
const UNDONE: Card = { status: "executed", undoState: "undone" };

/** The oldest request for `path` that still waits. */
function waiting(path: string): Held {
  const index = held.findIndex((item) => item.url.includes(path));
  if (index < 0) throw new Error(`Nothing waits for ${path}`);
  return held.splice(index, 1)[0];
}
async function answer(request: Held, response: Response) {
  request.answer(response);
  await sheet.settle();
}
const reopen = async () => { await sheet.render({ visible: false }); await sheet.render({ visible: true }); };
const chatRead = () => waiting(`/conversations/${CHAT}`);
const cardRead = () => waiting("/agent/proposals?");
/** Closes and opens the sheet, which finds that the receipt was undone on another device. */
async function seeUndo() {
  await reopen();
  await answer(chatRead(), chatJson("executed", "undone"));
  await answer(cardRead(), cardJson(UNDONE));
}

beforeEach(async () => {
  sheet = openSheet();
  await sheet.render();
  sheet.server.turn.mockImplementation(() => jsonResponse({ scope: scopeOf(), conversation: { id: CHAT, turn: 1 }, message: MADE.replyText,
    result: { kind: "proposal", text: MADE.replyText, proposal: proposalView({ id: PROPOSAL, status: "pending" }) } }));
  await sheet.ask("Receive six bottles.");
  held = [];
  vi.stubGlobal("fetch", (url: string) => new Promise<Response>((resolve) => { held.push({ url, answer: resolve }); }));
});
afterEach(() => sheet.end());

describe("an undo that is known", () => {
  it("stays when the look that found it ends after an older Reload", async () => {
    await sheet.click("Reload chat");
    const reload = chatRead();
    await reopen();
    const look = chatRead();
    await answer(reload, chatJson("executed"));
    await answer(look, chatJson("executed", "undone"));
    await answer(cardRead(), cardJson(UNDONE));
    expect(sheet.text()).toMatch(/Undone|then undone/);
    expect(sheet.text()).not.toContain("This was confirmed. The details are on Today.");
  });

  it("stays when an older Reload ends after the look that found it", async () => {
    await sheet.click("Reload chat");
    const reload = chatRead();
    await seeUndo();
    await answer(reload, chatJson("executed"));
    expect(sheet.text()).toContain("Undone");
  });

  it("stays when the answer to an earlier Confirm arrives late", async () => {
    await sheet.click("Confirm");
    const confirm = waiting("/proposals/confirm");
    await seeUndo();
    expect(sheet.text()).toContain("Undone");
    await answer(confirm, cardJson(CONFIRMED));
    expect(sheet.text()).toContain("Undone");
    expect(sheet.text()).not.toContain("Receipt confirmed");
    expect(sheet.button("Undo")).toBeUndefined();
  });
});

describe("an Undo whose outcome is unknown", () => {
  beforeEach(async () => {
    await sheet.click("Confirm");
    await answer(waiting("/proposals/confirm"), cardJson(CONFIRMED));
    await sheet.click("Reload chat");
  });
  const lost = () => jsonResponse({ message: UNKNOWN }, 503);
  async function readBefore() {
    await answer(chatRead(), chatJson("executed"));
    await answer(cardRead(), cardJson(CONFIRMED));
  }

  it.each(["before", "after"])("is still said when a Reload from before it ends %s its answer is lost", async (order) => {
    await sheet.click("Undo");
    const undo = waiting("/proposals/undo");
    if (order === "before") await readBefore();
    await answer(undo, lost());
    if (order === "after") await readBefore();
    expect(sheet.text()).toContain(UNKNOWN);
  });

  it("is settled by a Reload that starts after it", async () => {
    await readBefore();
    await sheet.click("Undo");
    await answer(waiting("/proposals/undo"), lost());
    expect(sheet.text()).toContain(UNKNOWN);
    await sheet.click("Reload chat");
    await readBefore();
    expect(sheet.text()).not.toContain(UNKNOWN);
    expect(sheet.button("Undo")).toBeDefined();
  });

  it("is settled by an undo that was read, whenever that read started", async () => {
    await sheet.click("Undo");
    await answer(waiting("/proposals/undo"), lost());
    await answer(chatRead(), chatJson("executed", "undone"));
    await answer(cardRead(), cardJson(UNDONE));
    expect(sheet.text()).toContain("Undone");
    expect(sheet.text()).not.toContain(UNKNOWN);
  });
});

it("looks again at a card that arrives after the sheet was reopened, since it may be decided by then", async () => {
  await sheet.click("New chat");
  await sheet.ask("Receive six more.");
  const turn = waiting("/agent/turn");
  await reopen();
  await answer(turn, jsonResponse({ scope: scopeOf(), conversation: { id: CHAT, turn: 1 }, message: MADE.replyText,
    result: { kind: "proposal", text: MADE.replyText, proposal: proposalView({ id: PROPOSAL, status: "pending" }) } }));
  await answer(chatRead(), chatJson("executed"));
  await answer(cardRead(), cardJson(CONFIRMED));
  expect(sheet.text()).toContain("Receipt confirmed");
  expect(sheet.button("Confirm")).toBeUndefined();
  expect(held.filter((item) => item.url.includes(CHAT))).toHaveLength(0);
});

describe("a look-up of a count's wines that ends after a newer read", () => {
  const entry = (proposal: unknown, asOf: number) => ({ id: "t1", proposal, asOf }) as AssistantThreadEntry;
  const winesIn = ([shown]: AssistantThreadEntry[]) => (shown.proposal as ReturnType<typeof countProposalRead>).items.map((item) => item.identity !== undefined);

  it("still names them, and changes nothing else", () => {
    const merged = inOrder([entry(countProposalView({ status: "executed", undoEligible: true, canUndo: true }), 6)], [entry(countProposalRead(), 5)]);
    expect(winesIn(merged)).toEqual([true, true]);
    expect(merged[0]).toMatchObject({ asOf: 6, proposal: { status: "executed", canUndo: true } });
  });

  it("keeps the names on a newer answer for the same count that has none", () => {
    const executed = { status: "executed", undoEligible: true, canUndo: true };
    const merged = inOrder([entry(countProposalRead(), 5)], [entry(countProposalView(executed), 6)]);
    expect(winesIn(merged)).toEqual([true, true]);
    expect(merged[0]).toMatchObject({ asOf: 6, proposal: { status: "executed", canUndo: true } });
    expect(winesIn(inOrder([entry(countProposalRead(), 5)], [entry(countProposalView({ ...executed, digest: `sha256:${"9".repeat(64)}` }), 6)]))).toEqual([false, false]);
  });

  it("names nothing on another count", () => {
    const digest = `sha256:${"9".repeat(64)}`;
    expect(winesIn(inOrder([entry(countProposalView({ digest }), 6)], [entry(countProposalRead(), 5)]))).toEqual([false, false]);
  });
});
