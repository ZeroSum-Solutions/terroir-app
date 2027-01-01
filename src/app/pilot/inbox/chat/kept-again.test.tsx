import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SIGNED_OUT_EVENT } from "@/lib/pilot/navigation-events";
import { cleanup } from "@/test/render";

import { clearInboxDrafts } from "../../setup/setup-api";
import { settle, write } from "../inbox-test-helpers";
import { again, chatsOfAna, field, follow, keysSent, late, open, openList, openWithClock, outgoing, page, press, send, server, talk, type } from "./chat-test-helpers";

// The frame around every page does this.
beforeEach(() => window.addEventListener(SIGNED_OUT_EVENT, clearInboxDrafts));
afterEach(() => window.removeEventListener(SIGNED_OUT_EVENT, clearInboxDrafts));
const kept = () => Object.values(sessionStorage).join("");
const endSignIn = () => act(async () => { window.dispatchEvent(new Event(SIGNED_OUT_EVENT)); });
const SIGNED_OUT = () => Response.json({ code: "SETUP_AUTH_REQUIRED", message: "Sign in." }, { status: 401 });

describe("what is typed here once the server said that nobody is signed in", () => {
  it("is written nowhere, and kept again when the same person is there", async () => {
    await open(`id=${await talk()}`);
    const slow = late("lost");
    server.next = [slow.promise];
    await send("One");
    await type("Half a message");
    expect(kept()).toContain("Half a message");
    await endSignIn();
    await slow.arrive();
    await type("Half a message, and more");
    expect(kept()).not.toContain("Half a message");
    await again();
    expect(kept()).toContain("Half a message, and more");
  });

  it("is not kept by an answer to a question from before that", async () => {
    const wait = await openWithClock(`id=${await talk()}`);
    await type("Half a message");
    let arrive = () => {};
    server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    await wait(4_500);
    expect(server.nextRead).toEqual([]);
    await endSignIn();
    await act(async () => arrive());
    await wait(100);
    expect([field()?.value, kept()]).toEqual(["Half a message", ""]);
  });

  it("is kept again by the next answer for the same person, when that word was wrong", async () => {
    const chatId = await talk();
    const wait = await openWithClock(`id=${chatId}`);
    await endSignIn();
    await type("A long message");
    await wait(10_000);
    vi.useRealTimers();
    await cleanup();
    await open(`id=${chatId}`);
    expect(field()?.value).toBe("A long message");
  });

  it("is kept again after the chat was refused twice and then read", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.nextRead = [SIGNED_OUT(), SIGNED_OUT()];
    await again();
    await press("Try again");
    await type("A long message");
    await cleanup();
    await open(`id=${chatId}`);
    expect(field()?.value).toBe("A long message");
  });
});

describe("a no in the list after the same person has signed in again in another tab", () => {
  /** Ana's request, with a message of Bo's in it that got no answer. */
  async function waitsInTheirRequest() {
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost", "lost", "lost"];
    await send("One");
    await write(server.world, server.ana, server.bo, "Hi Bo");
    await again();
    await follow();
    await cleanup();
    server.next = [];
    await openList("requests");
    await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    await settle();
  }

  it("still leaves the message to them when it gets no answer", async () => {
    await waitsInTheirRequest();
    const before = keysSent().length;
    server.next = ["lost"];
    await press("Say no");
    await press("Say no");
    await cleanup();
    await follow();
    expect([outgoing(), keysSent().length, await chatsOfAna()]).toEqual([["You: One"], before, ["waiting: Hi Bo"]]);
  });

  it("still throws the message away with the request", async () => {
    await waitsInTheirRequest();
    expect(page()).toContain("if a message of yours arrived");
    await press("Say no");
    await press("Say no");
    expect([kept(), page()?.includes("if a message of yours arrived")]).toEqual(["", false]);
  });
});
