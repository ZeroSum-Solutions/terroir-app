import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";
import { backToTab, later, member, server, visible } from "../people/people.test-helper";
import { addComment, addPost, feed, installFeedServer, named } from "./feed.test-helper";
import FeedPage from "./page";
import PostPage from "./post/page";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
const away = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", async (original) => ({ ...await original<object>(), useRouter: () => away }));
vi.mock("../safety/block-button", () => ({ BlockButton: () => null }));
vi.mock("../safety/report-button", () => ({ ReportButton: () => null }));

installFeedServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** Ada reads a post by Bo that one other person likes, with a comment by each of them. */
async function open() {
  const ada = named(await member("ada", "Ada"), "Ada"), bo = named(await member("bo_example", "Bo"), "Bo");
  const post = addPost(bo, "A cold morning", { audience: "everyone" }), first = addComment(post, bo, "First"), second = addComment(post, ada, "Second");
  feed.likes.set(post.id, new Set(["somebody"])); feed.likes.set(second.id, new Set(["somebody", bo.account]));
  server.account = ada.account;
  return { ada, bo, post, first, second, page: await mount(await PostPage({ searchParams: Promise.resolve({ id: post.id }) })) };
}
const like = (page: Element, name = "Like this post") => page.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
const stands = (page: Element, name?: string) => [like(page, name).getAttribute("aria-pressed"), like(page, name).parentElement!.textContent];
const commands = () => feed.sent.map((one) => one.command);
const keys = () => new Set(feed.sent.map((one) => one.operationKey)).size;

describe("liking", () => {
  it("counts a like once, and takes it back", async () => {
    const { page, post, ada } = await open(), item = { kind: "post", id: post.id };
    expect(stands(page)).toEqual(["false", "Like1 like"]);
    await click(like(page));
    expect(stands(page)).toEqual(["true", "Like2 likes"]);
    expect([...feed.likes.get(post.id)!]).toEqual(["somebody", ada.account]);
    await click(like(page));
    expect(stands(page)).toEqual(["false", "Like1 like"]);
    expect(commands()).toEqual([{ kind: "like", item }, { kind: "unlike", item }]);
  });
  it("likes a comment by somebody else, and shows one's own only how many like it", async () => {
    const { page, first, second } = await open();
    await click(like(page, "Like the comment by Bo"));
    expect(stands(page, "Like the comment by Bo")[0]).toBe("true");
    expect(commands()).toEqual([{ kind: "like", item: { kind: "comment", id: first.id } }]);
    const mine = [...page.querySelectorAll('ul[aria-label="Comments"] > li')].at(-1)!;
    expect(mine.textContent).toContain("Second");
    expect(mine.textContent).toContain("2 likes");
    expect(mine.querySelector("[aria-pressed]")).toBeNull();
    expect(feed.likes.get(second.id)!.size).toBe(2);
  });
  it("takes a double tap as one press", async () => {
    const { page } = await open();
    const tap = (detail: number) => act(async () => { like(page).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail })); });
    vi.spyOn(performance, "now").mockReturnValue(10_000);
    await backToTab();
    vi.spyOn(performance, "now").mockReturnValue(20_000);
    await tap(1);
    vi.spyOn(performance, "now").mockReturnValue(20_100);
    await tap(2);
    expect(commands()).toHaveLength(1);
    expect(stands(page)[0]).toBe("true");
  });
  it("shows what became of a like without an answer, and sends the next one as new", async () => {
    const { page } = await open();
    feed.next = ["lost"];
    await click(like(page));
    expect(stands(page)).toEqual(["true", "Like2 likes"]);
    feed.next = ["offline"];
    await click(like(page));
    expect(stands(page)).toEqual(["true", "Like2 likes"]);
    await click(like(page));
    expect(stands(page)).toEqual(["false", "Like1 like"]);
    expect(keys()).toBe(3);
  });
  it("says that it doesn't know while nothing can be read either", async () => {
    const { page } = await open();
    feed.next = ["offline"]; feed.nextRead = ["offline", "offline"];
    await click(like(page));
    expect(stands(page)[0]).toBe("false");
    expect(like(page).parentElement!.querySelector('[role="alert"]')!.textContent).toContain("we don't know if this was saved");
  });
  it("says why it was refused, and keeps the focus on the button", async () => {
    const { page } = await open();
    feed.next = ["SAFETY_SLOW_DOWN"];
    like(page).focus();
    await click(like(page));
    expect(stands(page)[0]).toBe("false");
    expect(like(page).parentElement!.querySelector('[role="alert"]')!.textContent).not.toBe("");
    expect(document.activeElement).toBe(like(page));
  });
  it("sends nothing else while a like is on its way, and keeps what the newest read says", async () => {
    const { page, post } = await open(), wait = later();
    feed.next = [wait.wait];
    await click(like(page)); await click(like(page)); await click(like(page, "Like the comment by Bo"));
    expect(commands()).toHaveLength(1);
    feed.likes.get(post.id)!.add("a third person");
    await wait.release();
    expect(stands(page)).toEqual(["true", "Like3 likes"]);
  });
  it("takes the post away when it was closed to the reader meanwhile", async () => {
    const { page } = await open();
    feed.posts = []; feed.comments = [];
    await click(like(page));
    expect(visible(page)).toContain("We can't find that post");
  });
  it("gives a visitor the numbers and no button, in the feed too", async () => {
    await open();
    await cleanup();
    server.account = null;
    const page = await mount(createElement(FeedPage));
    expect(page.querySelector("article")!.textContent).toContain("1 like");
    await cleanup();
    const one = await mount(await PostPage({ searchParams: Promise.resolve({ id: feed.posts[0].id }) }));
    expect(one.querySelector("article")!.parentElement!.textContent).toContain("1 like");
    expect(visible(one)).toContain("2 likes");
    expect(one.querySelector("[aria-pressed]")).toBeNull();
  });
});
