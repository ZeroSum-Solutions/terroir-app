import { act, createElement, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POSTS_PAGE } from "@/domains/pilot/feed/port";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { cleanup, click, mount } from "@/test/render";
import { backToTab, button, member, server } from "../people/people.test-helper";
import type { ReportButtonProps } from "../safety/report-button";
import { addPost, feed, installFeedServer, named, type, uuid } from "./feed.test-helper";
import { PersonPanel } from "./person-panel";
import { PersonPosts } from "./person-posts";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
/** The real one, with a name on it that says what it reports. */
vi.mock("../safety/report-button", async (original) => {
  const { ReportButton } = await original<typeof import("../safety/report-button")>();
  return { ReportButton: (props: ReportButtonProps) => createElement("div", { "data-report": `${props.item.kind} ${props.item.id}` }, createElement(ReportButton, props)) };
});

installFeedServer();
beforeEach(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event("close")); };
});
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
    await cleanup();
    for (let more = posts.length; more <= POSTS_PAGE; more += 1) addPost(bo, `Number ${more}`);
    const full = await desk(bo.memberId, ada.account);
    expect(words(full)).toHaveLength(POSTS_PAGE);
    await click(button(full, "Show more posts"));
    expect(words(full)).toHaveLength(POSTS_PAGE + 1);
    expect(button(full, "Show more posts")).toBeUndefined();
  });
  it("keeps a report that is being written when its post goes meanwhile, until the sheet is closed", async () => {
    const { ada, bo, posts } = await setUp(), page = await desk(bo.memberId, ada.account);
    await click(page.querySelector(`[data-report="post ${posts[4].id}"] button`)!);
    await type(page.querySelector("dialog textarea")!, "An insult");
    posts[4].deleted = true;
    await backToTab();
    expect(page.querySelector<HTMLTextAreaElement>("dialog textarea")?.value).toBe("An insult");
    expect(words(page)).toHaveLength(5);
    await click(button(page, "Not now"));
    expect(words(page)).toEqual(["Fourth", "Third", "Second", "First"]);
    expect(page.querySelector("dialog")).toBeNull();
  });
  it("leaves nothing of one reader for the next, also when the next read fails", async () => {
    const { ada, bo } = await setUp();
    let turn!: (accountId: string | null) => void;
    function Host() {
      const [accountId, setAccountId] = useState<string | null>(ada.account);
      turn = setAccountId;
      return createElement(PersonPosts, { memberId: bo.memberId, accountId, isForDesk: true });
    }
    const page = await mount(createElement(Host));
    expect(words(page)).toContain("For members");
    server.account = null;
    feed.nextRead = ["offline"];
    await act(async () => turn(null));
    expect(page.textContent).not.toContain("For members");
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
    expect(closed.textContent).toBe(`Posts${SAFETY_REFUSALS.SAFETY_NOT_OPEN.message}`);
  });
});
