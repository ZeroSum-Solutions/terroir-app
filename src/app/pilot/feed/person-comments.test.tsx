import { act, createElement, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ROWS_PAGE } from "@/domains/pilot/feed/port";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { cleanup, click, mount } from "@/test/render";
import { backToTab, button, member, server } from "../people/people.test-helper";
import type { ReportButtonProps } from "../safety/report-button";
import { addComment, addPost, feed, installFeedServer, named, type } from "./feed.test-helper";
import { PersonComments } from "./person-comments";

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

/** Ada goes through what Bo wrote below two posts, beside a comment by somebody else and one that isn't shown. */
async function setUp() {
  const ada = named(await member("ada", "Ada"), "Ada"), bo = named(await member("bo_example", "Bo"), "Bo");
  const first = addPost(ada, "First post"), second = addPost(ada, "Second post");
  const comments = [addComment(first, bo, "Oldest"), addComment(second, bo, "Middle\nin two lines"), addComment(first, bo, "Newest")];
  addComment(first, ada, "By Ada");
  addComment(first, bo, "Closed", { state: "gone" });
  server.account = ada.account;
  feed.page = ROWS_PAGE;
  return { ada, bo, first, second, comments };
}
const desk = (memberId: string, accountId: string | null) => mount(createElement(PersonComments, { memberId, accountId }));
const words = (page: Element) => [...page.querySelectorAll("article .whitespace-pre-wrap")].map((one) => one.textContent);

describe("one person's comments, for a moderator", () => {
  it("shows them with the newest first, each with its post and its report button", async () => {
    const { ada, bo, first, second, comments } = await setUp(), page = await desk(bo.memberId, ada.account);
    expect(words(page)).toEqual(["Newest", "Middle\nin two lines", "Oldest"]);
    expect([...page.querySelectorAll("article a")].map((one) => one.getAttribute("href"))).toEqual([first, second, first].map(({ id }) => `/pilot/feed/post?id=${id}`));
    expect([...page.querySelectorAll("[data-report]")].map((one) => one.getAttribute("data-report"))).toEqual([...comments].reverse().map(({ id }) => `comment ${id}`));
    expect(feed.reads).toEqual(["person_comments"]);
    // Each is named by its time, because nothing else on a card says which one it is.
    const time = page.querySelector("article p")!.textContent;
    expect(time).toMatch(/2026/);
    expect(page.querySelector("article")!.getAttribute("aria-label")).toBe(`Comment of ${time}`);
  });
  it("shows a whole page at once, and then the rest", async () => {
    const { ada, bo, first, comments } = await setUp();
    for (let more = comments.length; more <= ROWS_PAGE; more += 1) addComment(first, bo, `Number ${more}`);
    const page = await desk(bo.memberId, ada.account);
    expect(words(page)).toHaveLength(ROWS_PAGE);
    await click(button(page, "Show more comments"));
    expect(words(page)).toHaveLength(ROWS_PAGE + 1);
    expect(button(page, "Show more comments")).toBeUndefined();
  });
  it("says that there are none, or that the list isn't open", async () => {
    const { ada, bo } = await setUp();
    feed.comments = [];
    expect((await desk(bo.memberId, ada.account)).textContent).toBe("CommentsThere are no comments by this person that you can read.");
    await cleanup();
    feed.nextRead = ["SAFETY_NOT_OPEN"];
    expect((await desk(bo.memberId, ada.account)).textContent).toBe(`Comments${SAFETY_REFUSALS.SAFETY_NOT_OPEN.message}`);
  });
  it("takes them away from somebody who isn't a moderator any more, and doesn't say that they are gone", async () => {
    const { ada, bo } = await setUp(), page = await desk(bo.memberId, ada.account);
    feed.nextRead = ["FEED_NOT_FOUND"];
    await backToTab();
    expect(page.textContent).toBe("CommentsOnly a moderator can read this list, and you can't act as one now.");
  });
  it("keeps a report that is being written when its comment goes meanwhile, until the sheet is closed", async () => {
    const { ada, bo, comments } = await setUp(), page = await desk(bo.memberId, ada.account);
    await click(page.querySelector(`[data-report="comment ${comments[1].id}"] button`)!);
    await type(page.querySelector("dialog textarea")!, "An insult");
    comments[1].state = "gone";
    await backToTab();
    expect(page.querySelector<HTMLTextAreaElement>("dialog textarea")?.value).toBe("An insult");
    await click(button(page, "Not now"));
    expect(words(page)).toEqual(["Newest", "Oldest"]);
  });
  it("leaves nothing about one person for the next, also when the next read fails", async () => {
    const { ada, bo } = await setUp();
    let turn!: (memberId: string) => void;
    function Host() {
      const [memberId, setMemberId] = useState(bo.memberId);
      turn = setMemberId;
      return createElement(PersonComments, { memberId, accountId: ada.account });
    }
    const page = await mount(createElement(Host));
    expect(words(page)).toHaveLength(3);
    feed.nextRead = ["offline"];
    await act(async () => turn(ada.memberId));
    expect(words(page)).toEqual([]);
    expect(button(page, "Try again")).toBeTruthy();
  });
});
