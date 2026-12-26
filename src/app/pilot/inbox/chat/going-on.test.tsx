import { act } from "react";
import { describe, expect, it } from "vitest";

import { INBOX_PAGE } from "@/domains/pilot/inbox/port";
import { click } from "@/test/render";

import { button, run, settle } from "../inbox-test-helpers";
import { again, buttons, focused, loseBusy, open, openWithClock, page, server, talk, use } from "./chat-test-helpers";

const failure = () => new Response("<html>", { status: 502 });

describe("where the keyboard goes when a button goes", () => {
  it("goes on at the message that was being read when the earliest ones have come, and their button has gone", async () => {
    const chatId = await talk();
    for (let index = 0; index < INBOX_PAGE + 3; index += 1) await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: `Message ${index}`, wine: null, photos: [] });
    await open(`id=${chatId}`);
    let arrive = () => {};
    server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    await use("Show earlier messages");
    loseBusy();
    arrive();
    await settle();
    expect(buttons()).not.toContain("Show earlier messages");
    expect(focused()).toBe("Ana: Message 3");
  });

  it.each(["has let go of it", "has gone to another window"])("knows who had the way to try again when it goes by itself, and %s before", async (what) => {
    const chatId = await talk();
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Hello", wine: null, photos: [] });
    await open(`id=${chatId}`);
    server.nextRead = [failure()];
    await again();
    const way = button("Try again");
    way.focus();
    if (what === "has let go of it") way.blur();
    // The page hears that the focus went, and the button has it all the same.
    else await act(async () => { way.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    await again();
    expect(way.isConnected).toBe(false);
    expect(focused()).toBe(what === "has let go of it" ? null : "Ana: Hello");
  });

  it("goes on at the message that a link was in when that is deleted, and not at the newest one", async () => {
    const chatId = await talk();
    const wine = await server.world.addWine({ producer: "Clos Exemple", name: "Brut", vintage: 2019 });
    const { messageId } = await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Try this", wine, photos: [] });
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Hello", wine: null, photos: [] });
    await open(`id=${chatId}`);
    document.querySelector<HTMLElement>("[data-message] a")!.focus();
    await run(server.world, server.ana, { kind: "delete", messageId });
    await again();
    expect(focused()).toMatch(/^Ana: This message was removed/);
  });

  it("goes on at the newest message when the way to try again goes by itself", async () => {
    const chatId = await talk();
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Hello", wine: null, photos: [] });
    const wait = await openWithClock(`id=${chatId}`);
    server.nextRead = [failure(), null, failure()];
    await wait(5_000);
    // Also after one that was pressed.
    button("Try again").focus();
    await click(button("Try again"));
    await wait(5_000);
    expect(server.nextRead).toEqual([]);
    button("Try again").focus();
    await wait(10_000);
    expect(page()).not.toContain("Try again");
    expect(focused()).toBe("Ana: Hello");
  });
});
