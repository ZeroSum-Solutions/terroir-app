import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import { pretendInbox, settle, write, type PretendInbox } from "./inbox-test-helpers";
import { PersonPanel } from "./person-panel";

let server: PretendInbox;
beforeEach(async () => { server = await pretendInbox(); });
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
});

/** The links that Bo gets on Ana's page. */
async function links(props: Partial<Parameters<typeof PersonPanel>[0]> = {}) {
  const page = await mount(<PersonPanel memberId={server.ana.memberId} isMe={false} accountId={server.bo.accountId} {...props} />);
  await settle();
  return [...page.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")]);
}

describe("the way to write to a person, on their page", () => {
  it("leads to a first message, and to the chat once there is one", async () => {
    expect(await links()).toEqual([["Write a message", `/pilot/inbox/chat?with=${server.ana.memberId}`]]);
    await cleanup();
    const { chatId } = await write(server.world, server.bo, server.ana, "Hello");
    expect(await links()).toEqual([["Open your chat", `/pilot/inbox/chat?id=${chatId}`]]);
  });

  it("is not there for a visitor, on one's own page, after a block, or before the inbox is ready", async () => {
    expect(await links({ accountId: null })).toEqual([]);
    expect(await links({ isMe: true })).toEqual([]);
    expect(server.reads).toEqual([]);
    server.nextRead = [Response.json({ code: "not_ready", message: "x" }, { status: 503 })];
    expect(await links()).toEqual([]);
    await server.world.block(server.ana, server.bo);
    expect(await links()).toEqual([]);
  });

  it("is there when the answer didn't come, because the next page asks again", async () => {
    server.nextRead = [new Response("<html>", { status: 502 })];
    expect(await links()).toHaveLength(1);
  });
});
