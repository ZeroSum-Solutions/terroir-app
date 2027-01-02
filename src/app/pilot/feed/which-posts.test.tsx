import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";
import { backToTab, button, member, server, visible } from "../people/people.test-helper";
import { addPost, feed, installFeedServer, named, submit, type, uuid } from "./feed.test-helper";
import FeedPage from "./page";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
const away = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", async (original) => ({ ...await original<object>(), useRouter: () => away }));
vi.mock("../media/photo-picker", () => ({ PhotoPicker: () => null }));

installFeedServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); });

/** Ada reads posts by Bo, by Cleo, by a producer and by herself. She follows Bo and the producer. */
async function open({ follows = true } = {}) {
  const ada = named(await member("ada", "Ada"), "Ada"), bo = named(await member("bo_example", "Bo"), "Bo"), cleo = named(await member("cleo", "Cleo"), "Cleo");
  const pageId = uuid();
  addPost(ada, "By Ada"); addPost(bo, "By Bo"); addPost(cleo, "By Cleo"); addPost(cleo, "By the page", { page: { pageId, name: "Clos Exemple" } });
  if (follows) { feed.follows.set(bo.memberId, null); feed.follows.set(pageId, "Clos Exemple"); }
  server.account = ada.account;
  return { ada, bo, pageId, page: await mount(FeedPage()) };
}
const words = (page: Element) => [...page.querySelectorAll("article")].map((one) => /By (?:the page|\w+)(?=Open)/u.exec(one.textContent!)![0]);
const titles = (page: Element) => [...page.querySelectorAll("h2")].map((one) => one.textContent);
/** Opens the list of producers, as a browser does. */
const unfold = (page: Element) => act(async () => { const part = page.querySelector("details")!; part.open = true; part.dispatchEvent(new Event("toggle")); });
const pressed = (page: Element) => [...page.querySelectorAll('[aria-label="Which posts to read"] [aria-pressed="true"]')].map((one) => one.textContent);

describe("reading only what one follows", () => {
  it("shows everything first, then only what the member follows", async () => {
    const { page } = await open();
    expect([pressed(page), titles(page)]).toEqual([["Everything"], ["Latest posts"]]);
    expect(words(page)).toEqual(["By the page", "By Cleo", "By Bo", "By Ada"]);
    expect(feed.reads).toEqual(["latest"]);
    await click(button(page, "What you follow"));
    expect([pressed(page), titles(page)]).toEqual([["What you follow"], ["From what you follow"]]);
    expect(words(page)).toEqual(["By the page", "By Bo"]);
    await click(button(page, "Everything"));
    expect(words(page)).toHaveLength(4);
  });
  it("names the producers that the member follows once they ask, with the way to each", async () => {
    const { page, pageId } = await open();
    await click(button(page, "What you follow"));
    expect(feed.reads).toEqual(["latest", "following"]);
    await unfold(page);
    expect([...page.querySelectorAll("details a")].map((one) => [one.textContent, one.getAttribute("href")])).toEqual([["Clos Exemple", `/pilot/producers?id=${pageId}`]]);
    feed.follows.clear();
    await backToTab();
    expect(visible(page.querySelector("details")!)).toContain("You don't follow any producers.");
  });
  it("says what to do while nothing is followed", async () => {
    const { page } = await open({ follows: false });
    await click(button(page, "What you follow"));
    expect(titles(page)).toEqual(["From what you follow"]);
    expect(visible(page)).toContain("Follow people and producers, or watch a wine, and their posts show here.");
  });
  it("leaves nothing of one list under the title of the other", async () => {
    const { page } = await open();
    feed.nextRead = ["offline"];
    await click(button(page, "What you follow"));
    expect(words(page)).toEqual([]);
    await backToTab();
    expect(words(page)).toEqual(["By the page", "By Bo"]);
  });
  it("goes back to everything when the member shares something, because their own isn't in the other list", async () => {
    const { page } = await open();
    await click(button(page, "What you follow"));
    await click(button(page, "Write a post"));
    await type(page.querySelector("textarea")!, "By Ada again");
    await click(page.querySelector('input[value="members"]')!);
    await submit(page.querySelector("form")!);
    expect(pressed(page)).toEqual(["Everything"]);
    expect(visible(page)).toContain("By Ada again");
  });
  it("keeps what is being written when the list changes, and says under which list a post without an answer would be", async () => {
    const { page } = await open();
    await click(button(page, "Write a post"));
    await type(page.querySelector("textarea")!, "By Ada again");
    await click(button(page, "What you follow"));
    expect(page.querySelector("textarea")!.value).toBe("By Ada again");
    await click(page.querySelector('input[value="members"]')!);
    feed.next = ["lost"];
    await submit(page.querySelector("form")!);
    expect(visible(page)).toContain("Then it shows under “Everything”, and you can delete it there.");
    await click(button(page, "Everything"));
    expect(visible(page)).toContain("Then it shows in the list below, and you can delete it there.");
  });
  it("offers a visitor no choice", async () => {
    await open();
    await cleanup();
    server.account = null;
    const page = await mount(FeedPage());
    expect(page.querySelector('[aria-label="Which posts to read"]')).toBeNull();
    expect(feed.reads.at(-1)).toBe("latest");
  });
});
