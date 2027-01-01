import { describe, expect, it } from "vitest";

import { INBOX_PAGE } from "@/domains/pilot/inbox/port";
import { cleanup, mount } from "@/test/render";

import { page, press, route, server } from "./chat/chat-test-helpers";
import { ChatScreen } from "./chat/open-chat";
import { GONE_HREF } from "./gone-message";
import { button, pressInSheet, run, settle, write } from "./inbox-test-helpers";
import { MyInbox } from "./my-inbox";

async function open(query = "view=received") {
  route.query = query;
  await mount(<MyInbox />);
  await settle();
}
const rows = () => [...document.querySelectorAll("li[data-row]")];
const links = () => [...document.querySelectorAll("a")].map((one) => one.getAttribute("href"));
/** Ana writes to Bo in a chat of theirs, and it is gone for him then. */
async function writesAndBlocks(...words: string[]) {
  const chatId = await server.world.openChat(server.ana, server.bo);
  const sent: string[] = [];
  for (const text of words) sent.unshift((await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text, wine: null, photos: [] })).messageId);
  await server.world.block(server.ana, server.bo);
  return { chatId, sent };
}

describe("messages that are gone", () => {
  it("can be reported after a block took the chat away, by when they came and without their words", async () => {
    const { sent } = await writesAndBlocks("Something rude", "Something worse");
    await open();
    expect(rows().map((row) => row.getAttribute("data-row"))).toEqual(sent);
    expect(page()).not.toMatch(/Something|Ana/);
    // There is one writer, so nobody has to be told apart.
    expect(page()).not.toContain("Person 1");
    expect(document.querySelector('nav [aria-current="page"]')).toBeNull();
    await press("Report this message");
    document.querySelector<HTMLInputElement>("dialog[open] input[type=radio]")!.click();
    await pressInSheet("Send report");
    expect(server.safety).toMatchObject([{ kind: "report", item: { kind: "message", id: sent[0] } }]);
  });

  it("tells several writers apart, and offers a block of those who still have a profile", async () => {
    const [cai, dee] = [await server.world.join({ displayName: "Cai" }), await server.world.join({ displayName: "Dee" })];
    await write(server.world, cai, server.bo, "From Cai");
    await writesAndBlocks("One");
    await write(server.world, dee, server.bo, "From Dee");
    await server.world.block(cai, server.bo);
    await server.world.close(dee.accountId);
    await open();
    expect(rows().map((row) => row.querySelector("article span + span")?.textContent)).toEqual(["Somebody without a profile now", "Person 1", "Person 2"]);
    expect(rows().map((row) => row.textContent?.includes("Block or mute"))).toEqual([false, true, true]);
    await press("Block or mute");
    await pressInSheet("Block");
    expect(server.safety).toEqual([{ kind: "block", memberId: server.ana.memberId }]);
  });

  it("is led to from both lists and from a chat that isn't there, and says when there is nothing", async () => {
    for (const query of ["", "view=requests"]) {
      await open(query);
      expect(links()).toContain(GONE_HREF);
      await cleanup();
    }
    const { chatId } = await writesAndBlocks("One");
    route.query = `id=${chatId}`;
    await mount(<ChatScreen />);
    await settle();
    expect(page()).toContain("We can’t find that chat.");
    expect(links()).toContain(GONE_HREF);
    await cleanup();
    await server.world.block(server.ana, server.bo, false);
    await open();
    expect(page()).toContain("No messages. When a chat is gone,");
    expect(links()).not.toContain(GONE_HREF);
  });

  it("shows earlier ones when asked", async () => {
    await writesAndBlocks(...Array.from({ length: INBOX_PAGE + 2 }, (_, n) => `Number ${n}`));
    await open();
    expect(rows()).toHaveLength(INBOX_PAGE);
    await press("Show earlier messages");
    expect(rows()).toHaveLength(INBOX_PAGE + 2);
    expect(document.activeElement).toBe(rows()[INBOX_PAGE]);
    expect(() => button("Show earlier messages")).toThrow();
  });
});
