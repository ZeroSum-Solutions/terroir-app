import { describe, expect, it } from "vitest";

import { click } from "@/test/render";

import { button, run, write } from "../inbox-test-helpers";
import { again, atAna, field, focused, late, messages, online, onItsWay, open, openWithClock, page, press, refusal, send, server, talk, type, use } from "./writing-test-helpers";

const failure = () => new Response("<html>", { status: 502 });

describe("where the keyboard goes when a button goes", () => {
  it.each([
    ["Try now", "arrives", null], ["Try now", "is refused", refusal("SAFETY_SLOW_DOWN")], ["Stop trying", "arrives by itself", null], ["Stop trying", "is refused by itself", refusal("SAFETY_SLOW_DOWN")],
  ] as const)("goes on at the message from %s when that %s", async (name, _what, answer) => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost", answer];
    await send("One");
    if (name === "Try now") await use(name);
    else {
      button(name).focus();
      await online();
    }
    expect(focused()).toBe(answer === null ? "You: One" : onItsWay());
  });

  it("stays on the button for as long as there is no answer", async () => {
    await open(`id=${await talk()}`);
    server.next = ["lost", "lost"];
    await send("One");
    await use("Try now");
    expect(document.activeElement).toBe(button("Try now"));
  });

  it("goes on at the message when a late answer takes its buttons away", async () => {
    await open(`id=${await talk()}`);
    const answer = late();
    server.next = ["lost", answer.promise];
    await send("One");
    await press("Try now");
    await press("Stop trying");
    button("Throw it away").focus();
    await answer.arrive();
    expect([messages(), focused()]).toEqual([["You: One"], "You: One"]);
  });

  it("goes on at the newest message when a half-written one is thrown away", async () => {
    const chatId = await talk();
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Hello", wine: null, photos: [] });
    await open(`id=${chatId}`);
    await type("Half a message");
    await run(server.world, server.ana, { kind: "leave", chatId });
    await again();
    await use("Throw it away");
    expect(focused()).toBe("Ana: Hello");
  });

  it.each([["Change it", "field"], ["Throw it away", "newest"]])("goes where %s leads, also while the chat can't be read", async (name, to) => {
    const chatId = await talk();
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Hello", wine: null, photos: [] });
    const wait = await openWithClock(`id=${chatId}`);
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await type("One");
    await click(button("Send"));
    await wait(100);
    server.nextRead = [failure(), failure()];
    await wait(5_000);
    button(name).focus();
    await click(button(name));
    await wait(100);
    expect(page()).toContain("Try again");
    expect(to === "field" ? document.activeElement === field() : focused() === "Ana: Hello").toBe(true);
  });

  it("goes on at the newest message when the way to try again goes by itself", async () => {
    const chatId = await talk();
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Hello", wine: null, photos: [] });
    const wait = await openWithClock(`id=${chatId}`);
    server.nextRead = [failure()];
    await wait(5_000);
    button("Try again").focus();
    await wait(10_000);
    expect(page()).not.toContain("Try again");
    expect(focused()).toBe("Ana: Hello");
  });

  it("goes on at the newest message when a later read shows that a yes was saved", async () => {
    const { chatId } = await write(server.world, server.ana, server.bo, "Hi Bo");
    const wait = await openWithClock(`id=${chatId}`);
    server.next = ["saved but lost"];
    server.nextRead = [failure()];
    button("Say yes").focus();
    await click(button("Say yes"));
    await wait(100);
    expect(page()).toContain("we don’t know if this was saved");
    await wait(10_000);
    expect([field() !== null, focused()]).toEqual([true, "Ana: Hi Bo"]);
  });

  it("moves nobody who has gone to another window, and goes on there when they are back", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost"];
    await send("One");
    button("Try now").focus();
    // The window loses the focus, and the button keeps it within the page.
    button("Try now").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await online();
    expect([await atAna(chatId), focused()]).toEqual([["One"], "You: One"]);
  });
});
