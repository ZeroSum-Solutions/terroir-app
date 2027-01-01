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
/** The answer about who is signed in comes when the test says so. */
function accountIsSlow() {
  const answers = vi.mocked(fetch).getMockImplementation()!;
  let arrive = () => {};
  const isHere = new Promise<void>((done) => { arrive = done; });
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (url === "/api/pilot/account") await isHere;
    return answers(url, init);
  });
  return async () => { arrive(); await settle(); };
}
const SIGNED_OUT = () => Response.json({ code: "SETUP_AUTH_REQUIRED", message: "Sign in." }, { status: 401 });

describe("what is typed here once the server said that nobody is signed in", () => {
  it("is written nowhere, and kept again when the same person is there", async () => {
    await open(`id=${await talk()}`);
    const slow = late("lost");
    server.next = [slow.promise];
    await send("One");
    await type("Half a message");
    expect(kept()).toContain("Half a message");
    const hasAnswered = accountIsSlow();
    await endSignIn();
    await slow.arrive();
    await type("Half a message, and more");
    expect(kept()).not.toContain("Half a message");
    await hasAnswered();
    expect([field()?.value, kept().includes("Half a message, and more")]).toEqual(["Half a message, and more", true]);
  });

  it("is not kept by an answer to a question from before that", async () => {
    const wait = await openWithClock(`id=${await talk()}`);
    await type("Half a message");
    let arrive = () => {};
    server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    await wait(4_500);
    expect(server.nextRead).toEqual([]);
    accountIsSlow();
    await endSignIn();
    await act(async () => arrive());
    await wait(100);
    expect([field()?.value, kept()]).toEqual(["Half a message", ""]);
  });

  it.each(["id", "with"])("is kept again as soon as the server names the same person, when that word was wrong (%s)", async (by) => {
    const query = by === "id" ? `id=${await talk()}` : `with=${server.ana.memberId}`;
    await open(query);
    await endSignIn();
    await settle();
    await type("A long message");
    await cleanup();
    await open(query);
    expect(field()?.value).toBe("A long message");
  });

  it("is kept again a little later, when the same word comes twice and nothing else is read", async () => {
    const query = `with=${server.ana.memberId}`;
    const wait = await openWithClock(query);
    for (let n = 0; n < 2; n += 1) { await endSignIn(); await wait(1_000); }
    await type("A long message");
    expect(kept()).toBe("");
    await wait(60_000);
    expect([field()?.value, kept().includes("A long message")]).toEqual(["A long message", true]);
  });

  it("asks who is there once and not for ever, when each answer brings the same word", async () => {
    const asked = () => vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/pilot/account").length;
    const wait = await openWithClock(`with=${server.ana.memberId}`);
    const before = asked();
    for (let n = 0; n < 5; n += 1) { await endSignIn(); await wait(1_000); }
    expect(asked()).toBe(before + 1);
    // The sign-in has really ended.
    server.signedIn = null;
    await wait(60_000);
    await endSignIn();
    await wait(1_000);
    expect([asked(), field()]).toEqual([before + 2, null]);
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
