import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TURN_UNSURE_TEXT } from "@/domains/agents/conversation/conversation-state";
import { PROPOSAL, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { jsonResponse, pastChat, scopeOf, storedTurn } from "./chat-fetch.test-helper";
import { CHAT, OTHER, PENDING, never, openSheet } from "./sheet-harness.test-helper";

const RECEIVE = "Receive six bottles.";
const OPEN = "Which bottles are open?";
const PREPARED = { replyText: "Here’s a delivery to check.", resultKind: "proposal", proposalId: PROPOSAL, proposalStatus: "pending" } as const;
const BOTTLE = { kind: "bottle", id: "b0000000-0000-4000-8000-000000000001", label: "Sample Reserve" } as const;

let sheet: ReturnType<typeof openSheet>;

beforeEach(async () => {
  sheet = openSheet();
  sheet.server.proposal.mockImplementation(() => jsonResponse({ scope: scopeOf(), proposal: proposalView({ id: PROPOSAL, status: "pending" }) }));
  sheet.answers();
  await sheet.render();
});
afterEach(() => sheet.end());

/** Asked, stopped, and looked for without a sign of it. The request may still reach the server. */
async function stopUnfound(text: string) {
  sheet.server.turn.mockImplementationOnce(never);
  await sheet.ask(text);
  await sheet.click("Stop");
  await sheet.settle(4000);
  expect(sheet.text()).toContain("We didn’t find your question on the server.");
}

describe("a stopped first question that wasn't found", () => {
  it("goes again with its own start key, so one that arrived late is never prepared twice", async () => {
    await stopUnfound(RECEIVE);
    await sheet.click("Ask");
    expect(sheet.asked()[1]).toEqual(sheet.asked()[0]);
  });

  it("still does after New chat, from the next chat that hasn't started, but not from one that has", async () => {
    await stopUnfound(RECEIVE);
    await sheet.click("New chat");
    sheet.answers("Three are open.", OTHER);
    await sheet.ask(OPEN);
    expect(sheet.asked()[1].startKey).not.toBe(sheet.asked()[0].startKey);
    await sheet.ask(RECEIVE);
    expect(sheet.asked()[2]).toMatchObject({ conversationId: OTHER, turn: 2 });
    await sheet.click("New chat");
    sheet.answers("Prepared.");
    await sheet.ask(RECEIVE);
    expect(sheet.asked()[3]).toEqual(sheet.asked()[0]);
    expect(sheet.turns()).toHaveLength(1);
    await sheet.ask("And now?");
    expect(sheet.asked()[4]).toMatchObject({ conversationId: CHAT, turn: 2 });
  });

  it("shows what it prepared, once, when it had arrived after all", async () => {
    await stopUnfound(RECEIVE);
    sheet.server.turn.mockImplementation((body) => jsonResponse({ scope: scopeOf(), conversation: { id: CHAT, turn: body.turn },
      replay: true, turn: storedTurn(1, { personText: RECEIVE, ...PREPARED }), message: PREPARED.replyText }));
    await sheet.click("Ask");
    expect(sheet.button("Confirm")?.disabled).toBe(false);
    expect(sheet.changed).toHaveBeenCalledTimes(1);
    expect(sheet.text()).toContain("Your question had arrived after all.");
  });

  it("is let go once it is answered: the same words are then a new question", async () => {
    await stopUnfound(RECEIVE);
    await sheet.click("Ask");
    await sheet.click("New chat");
    await sheet.ask(RECEIVE);
    expect(sheet.asked()[2].startKey).not.toBe(sheet.asked()[0].startKey);
  });

  it("is the same question after New chat even when nobody could look for it", async () => {
    sheet.server.list.mockImplementation(() => jsonResponse({ message: "Down." }, 503));
    sheet.server.turn.mockImplementationOnce(never);
    await sheet.ask(RECEIVE);
    await sheet.click("Stop");
    await sheet.settle(4000);
    await sheet.click("New chat");
    expect(sheet.input().value).toBe("");
    expect(sheet.text()).toContain("Look in Past chats before you ask it again.");
    await sheet.ask(RECEIVE);
    expect(sheet.asked()[1]).toEqual(sheet.asked()[0]);
  });

  it("is a new question once New chat was chosen and something else is on screen", async () => {
    await sheet.render({ selectedEntity: BOTTLE });
    await stopUnfound("How much is left?");
    await sheet.render({ selectedEntity: { ...BOTTLE, id: "b0000000-0000-4000-8000-000000000002" } });
    expect(sheet.text()).toContain("Start a new chat to ask about what’s on screen now.");
    await sheet.click("New chat");
    expect(sheet.text()).not.toContain("We may already have this question");
    await sheet.click("Ask");
    expect(sheet.asked()[1].startKey).not.toBe(sheet.asked()[0].startKey);
    expect(sheet.asked()[1].screen).not.toEqual(sheet.asked()[0].screen);
  });
});

describe("Retry after the words were changed", () => {
  beforeEach(async () => {
    sheet.server.turn.mockImplementationOnce(() => jsonResponse({ message: "Not available." }, 429));
    await sheet.ask(RECEIVE);
    expect(sheet.button("Retry")).toBeDefined();
  });

  it("is gone while the box holds other words, so the old ones can't be sent", async () => {
    await sheet.type("Receive two bottles.");
    expect(sheet.button("Retry")).toBeUndefined();
    expect(sheet.text()).toContain("You changed your question. Ask sends it as it is now.");
    await sheet.click("Ask");
    expect(sheet.asked().map((body) => body.message)).toEqual([RECEIVE, "Receive two bottles."]);
  });

  it("is back once the box is empty, saying what it sends, or holds the same words", async () => {
    expect(sheet.text()).not.toContain("Retry sends");
    await sheet.type("Receive two");
    expect(sheet.text()).not.toContain("Retry sends");
    await sheet.type("");
    expect(sheet.button("Retry")).toBeDefined();
    expect(sheet.container.querySelector('[role="alert"]')?.textContent).toContain(`Retry sends “${RECEIVE}”.`);
    await sheet.type("Receive two");
    await sheet.type(RECEIVE);
    await sheet.click("Retry");
    expect(sheet.asked()[1]).toEqual(sheet.asked()[0]);
  });
});

it("tells the server when something else was asked since the last answer and refused, until that turn is answered", async () => {
  await sheet.ask(RECEIVE);
  sheet.server.turn.mockImplementationOnce(() => jsonResponse({ message: "Wait, then ask again." }, 429));
  await sheet.ask("I counted two cases.");
  await sheet.ask("12");
  await sheet.ask("6");
  expect(sheet.asked().map((body) => [body.turn, body.message, body.interrupted])).toEqual([
    [1, RECEIVE, undefined], [2, "I counted two cases.", undefined], [2, "12", true], [3, "6", undefined],
  ]);
});

it.each(["fails", "is stopped"])("still tells the server so when the short answer itself %s and is asked again", async (how) => {
  await sheet.ask(RECEIVE);
  sheet.server.turn.mockImplementationOnce(() => jsonResponse({ message: "Wait, then ask again." }, 429));
  await sheet.ask("I counted two cases.");
  sheet.server.turn.mockImplementationOnce(() => (how === "fails" ? jsonResponse({ message: "Not available." }, 503) : never()));
  await sheet.ask("12");
  if (how === "is stopped") await sheet.click("Stop");
  await sheet.settle(4000);
  await sheet.ask("12");
  expect(sheet.asked().slice(2).map((body) => [body.turn, body.message, body.interrupted])).toEqual([[2, "12", true], [2, "12", true]]);
});

it("says what Retry sends when a starter failed while other words wait in the box", async () => {
  await sheet.type(RECEIVE);
  sheet.server.turn.mockImplementationOnce(() => jsonResponse({ message: "Not available." }, 429));
  await sheet.click(OPEN);
  expect(sheet.input().value).toBe(RECEIVE);
  expect(sheet.text()).toContain(`Retry sends “${OPEN}”.`);
  await sheet.click("Retry");
  expect(sheet.asked()[1]).toEqual(sheet.asked()[0]);
});

describe("a question left unfinished that this browser no longer has", () => {
  const recovered = (over: object) => sheet.server.turn.mockImplementation((body) =>
    jsonResponse({ scope: scopeOf(), conversation: { id: CHAT, turn: body.turn }, ...over }));

  beforeEach(async () => {
    sheet.server.held.set(CHAT, { chat: pastChat(CHAT, RECEIVE, 2), turns: [storedTurn(1, { personText: RECEIVE, ...PENDING, overdue: true }), storedTurn(2)] });
    await sheet.openPast(CHAT);
    expect(sheet.text()).toContain("never finished");
  });

  it("shows what it had prepared, ready to confirm, without asking anything again", async () => {
    recovered({ message: PREPARED.replyText, result: { kind: "proposal", text: PREPARED.replyText, proposal: proposalView({ id: PROPOSAL, status: "pending" }) } });
    await sheet.click("See how it ended");
    expect(sheet.asked()).toEqual([{ conversationId: CHAT, turn: 1, recover: true }]);
    expect(sheet.turns()).toHaveLength(2);
    expect(sheet.turns()[0].textContent).toContain(PREPARED.replyText);
    expect(sheet.button("Confirm")?.disabled).toBe(false);
    expect(sheet.text()).not.toContain("never finished");
    expect(sheet.changed).toHaveBeenCalledTimes(1);
    await sheet.ask(OPEN);
    expect(sheet.asked()[1]).toMatchObject({ conversationId: CHAT, turn: 3 });
  });

  it("gives the words back when nothing was prepared", async () => {
    recovered({ message: "Nothing was prepared.", result: { kind: "failed", reason: "timed_out" } });
    await sheet.click("See how it ended");
    expect(sheet.text()).toContain("Nothing was prepared.");
    expect(sheet.input().value).toBe(RECEIVE);
    expect(sheet.changed).not.toHaveBeenCalled();
  });

  it("does not offer the words again when it can't be told whether something was prepared", async () => {
    recovered({ message: TURN_UNSURE_TEXT, result: { kind: "failed", reason: "proposal_unavailable" } });
    await sheet.click("See how it ended");
    expect(sheet.text()).toContain(TURN_UNSURE_TEXT);
    expect(sheet.input().value).toBe("");
  });

  it("lets go when the server never answers, and can be tried again", async () => {
    sheet.server.turn.mockImplementationOnce(never);
    await sheet.click("See how it ended");
    expect(sheet.button("New chat")?.disabled).toBe(true);
    // The server allows itself about 35 seconds, so its own answer has to be waited for.
    await sheet.settle(40_000);
    expect(sheet.container.querySelector('[role="alert"]')).toBeNull();
    await sheet.settle(5_000);
    expect(sheet.container.querySelector('[role="alert"]')?.textContent).toContain("That took too long.");
    expect(sheet.button("New chat")?.disabled).toBe(false);
    recovered({ replay: true, message: PREPARED.replyText, turn: storedTurn(1, { personText: RECEIVE, ...PREPARED }) });
    await sheet.click("See how it ended");
    expect(sheet.button("Confirm")?.disabled).toBe(false);
  });

  it("says so when it couldn't be ended, and can be tried again", async () => {
    sheet.server.turn.mockImplementation(() => jsonResponse({ message: "Not available now." }, 503));
    await sheet.click("See how it ended");
    expect(sheet.container.querySelector('[role="alert"]')?.textContent).toContain("Not available now.");
    recovered({ message: "Nothing was prepared.", result: { kind: "failed", reason: "timed_out" } });
    await sheet.click("See how it ended");
    expect(sheet.text()).toContain("Nothing was prepared.");
    expect(vi.mocked(sheet.server.turn)).toHaveBeenCalledTimes(2);
  });
});
