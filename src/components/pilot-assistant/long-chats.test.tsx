import { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { jsonResponse, pastChat, storedTurn } from "./chat-fetch.test-helper";
import { CHAT, OTHER, openSheet } from "./sheet-harness.test-helper";

let sheet: ReturnType<typeof openSheet>;
const hold = (id: string, count: number) => sheet.server.held.set(id, { chat: pastChat(id, `First of ${count}?`, count),
  turns: Array.from({ length: count }, (_, index) => storedTurn(index + 1)) });

beforeEach(async () => {
  sheet = openSheet();
  sheet.answers();
  hold(CHAT, 120);
  hold(OTHER, 1);
  await sheet.render();
});
afterEach(() => sheet.end());

describe("a chat longer than one read", () => {
  beforeEach(() => sheet.openPast(CHAT));

  it("says how many earlier questions aren't shown, and shows them a page at a time", async () => {
    expect(sheet.turns()).toHaveLength(50);
    expect(sheet.text()).toContain("70 earlier questions aren’t shown.");
    await sheet.click("Show earlier questions");
    expect(sheet.turns()).toHaveLength(100);
    expect(sheet.text()).toContain("20 earlier questions aren’t shown.");
    await sheet.click("Show earlier questions");
    expect(Array.from(sheet.turns(), (turn) => Number(turn.getAttribute("data-turn")))).toEqual(Array.from({ length: 120 }, (_, index) => index + 1));
    expect(sheet.text()).not.toContain("aren’t shown");
    expect(document.activeElement?.textContent).toBe("This is the start of the chat.");
    await sheet.ask("And now?");
    expect(sheet.asked()[0]).toMatchObject({ conversationId: CHAT, turn: 121 });
  });

  it("says when they couldn't be loaded and keeps the button", async () => {
    const chat = sheet.server.held.get(CHAT)!;
    sheet.server.held.delete(CHAT);
    await sheet.click("Show earlier questions");
    expect(sheet.text()).toContain("The earlier questions couldn’t be loaded.");
    expect(sheet.turns()).toHaveLength(50);
    sheet.server.held.set(CHAT, chat);
    await sheet.click("Show earlier questions");
    expect(sheet.turns()).toHaveLength(100);
    expect(sheet.text()).not.toContain("couldn’t be loaded");
  });

  it("doesn't offer a lost question again when its turn may be among those not shown", async () => {
    sheet.server.turn.mockImplementationOnce(() => jsonResponse({ message: "Down." }, 503));
    await sheet.ask("Receive six.");
    // It arrived as turn 121, and another tab asked 60 more since.
    hold(CHAT, 181);
    await sheet.click("Reload chat");
    expect(sheet.input().value).toBe("");
    expect(sheet.text()).toContain("Your last question may be among the earlier ones.");
  });

  it("says nothing of the kind in a short chat", async () => {
    await sheet.openPast(OTHER);
    expect(sheet.text()).not.toContain("earlier question");
  });
});

describe("words not sent yet", () => {
  it("stay with the chat they were typed in", async () => {
    await sheet.openPast(OTHER);
    await sheet.type("Receive six for this one");
    await sheet.openPast(CHAT);
    expect(sheet.input().value).toBe("");
    await sheet.type("Something else");
    await sheet.openPast(OTHER);
    expect(sheet.input().value).toBe("Receive six for this one");
    await sheet.click("New chat");
    expect(sheet.input().value).toBe("");
    await sheet.openPast(CHAT);
    expect(sheet.input().value).toBe("Something else");
  });

  it("wait for a new chat when they were typed before any chat was open", async () => {
    await sheet.type("Receive two");
    await sheet.openPast(OTHER);
    expect(sheet.input().value).toBe("");
    // From the keyboard, so focus has to go somewhere.
    await act(async () => sheet.button("New chat")!.click());
    expect(sheet.input().value).toBe("Receive two");
    // An empty chat has no New chat button, and focus has moved to the question.
    expect(document.querySelector('[aria-label="New chat"]')).toBeNull();
    expect(document.activeElement).toBe(sheet.input());
  });

  it("go with a failed question to its own chat, and are not brought back once it is answered there", async () => {
    sheet.server.turn.mockImplementationOnce(() => jsonResponse({ message: "Down." }, 429));
    await sheet.openPast(OTHER);
    await sheet.ask("Receive six.");
    await sheet.openPast(CHAT);
    expect(sheet.input().value).toBe("");
    await sheet.openPast(OTHER);
    expect(sheet.input().value).toBe("Receive six.");
  });

  it.each([["the person", new Event("terroir:session-changed")],
    ["a return to the tab", new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })]])("are gone with %s", async (_, event) => {
    await sheet.openPast(OTHER);
    await sheet.type("Mine");
    await sheet.openPast(CHAT);
    await act(async () => { window.dispatchEvent(event); });
    await sheet.settle();
    expect(sheet.turns()).toHaveLength(0);
    expect(sheet.input().value).toBe("");
    await sheet.openPast(OTHER);
    expect(sheet.input().value).toBe("");
  });
});
