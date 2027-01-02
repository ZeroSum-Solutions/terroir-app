import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";
import { backToTab, button, member, server } from "../people/people.test-helper";
import { addPost, feed, installFeedServer, named, uuid } from "./feed.test-helper";
import { PersonPanel } from "./person-panel";
import { PersonPosts } from "./person-posts";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("../safety/report-button", () => ({ ReportButton: ({ item }: { item: { kind: string; id: string } }) => createElement("button", { "data-report": `${item.kind} ${item.id}` }) }));

installFeedServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); });

/** Ada reads what Bo wrote: five posts, one of them for members, beside one for a producer's page and one by somebody else. */
async function setUp() {
  const ada = named(await member("ada", "Ada"), "Ada"), bo = named(await member("bo_example", "Bo"), "Bo");
  const open = ["First", "Second", "Third", "Fourth"].map((text) => addPost(bo, text, { audience: "everyone" }));
  const posts = [...open, addPost(bo, "For members")];
  addPost(bo, "We start to pick", { audience: "everyone", page: { pageId: uuid(), name: "Clos Exemple" } });
  addPost(ada, "By Ada", { audience: "everyone" });
  server.account = ada.account;
  return { ada, bo, posts };
}
const desk = (memberId: string, accountId: string | null) => mount(createElement(PersonPosts, { memberId, accountId, isForDesk: true }));
const panel = (memberId: string, accountId: string | null) => mount(createElement(PersonPanel, { memberId, accountId, isMe: false }));
const words = (page: Element) => [...page.querySelectorAll("article .line-clamp-6")].map((one) => one.textContent);
const reports = (page: Element) => [...page.querySelectorAll("[data-report]")].map((one) => one.getAttribute("data-report"));

describe("one person's posts", () => {
  it("shows a few on their page, without what they wrote for a producer and without a report button", async () => {
    const { ada, bo } = await setUp(), page = await panel(bo.memberId, ada.account);
    expect(words(page)).toEqual(["For members", "Fourth", "Third"]);
    expect(button(page, "Show more posts")).toBeTruthy();
    expect(reports(page)).toEqual([]);
  });
  it("gives a visitor what is for everyone", async () => {
    const { bo } = await setUp();
    server.account = null;
    expect(words(await panel(bo.memberId, null))).toEqual(["Fourth", "Third", "Second"]);
  });
  it("takes no room on their page while there are none, or while the list isn't open", async () => {
    const { ada, bo } = await setUp();
    feed.posts = [];
    expect((await panel(bo.memberId, ada.account)).textContent).toBe("");
    await cleanup();
    feed.nextRead = ["SAFETY_NOT_OPEN"];
    expect((await panel(bo.memberId, ada.account)).textContent).toBe("");
  });
  it("gives the desk all of a page at once, each with its report button", async () => {
    const { ada, bo, posts } = await setUp(), page = await desk(bo.memberId, ada.account);
    expect(words(page)).toEqual(["For members", "Fourth", "Third", "Second", "First"]);
    expect(reports(page)).toEqual([...posts].reverse().map((post) => `post ${post.id}`));
  });
  it("offers nobody to report what they wrote themselves", async () => {
    const { ada } = await setUp(), page = await desk(ada.memberId, ada.account);
    expect(words(page)).toEqual(["By Ada"]);
    expect(reports(page)).toEqual([]);
  });
  it("tells the desk when it finds none or can't look, and finds new ones when they come back", async () => {
    const { ada, bo, posts } = await setUp();
    feed.posts = [];
    const page = await desk(bo.memberId, ada.account);
    expect(page.textContent).toBe("PostsThere are no posts by this person that you can read.");
    feed.posts = posts;
    await backToTab();
    expect(words(page)).toHaveLength(5);
    await cleanup();
    feed.nextRead = ["SAFETY_NOT_OPEN"];
    const closed = await desk(bo.memberId, ada.account);
    expect(closed.textContent).not.toContain("no posts");
    expect(closed.textContent!.length).toBeGreaterThan("Posts".length);
  });
});
