import { act, createElement, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FEED_REFUSALS } from "@/domains/pilot/feed/port";
import { cleanup, click, mount } from "@/test/render";
import { button, later, member, said, server, visible } from "../people/people.test-helper";
import { feed, installFeedServer, uuid } from "./feed.test-helper";
import { FollowButton, type FollowButtonProps } from "./follow-button";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

installFeedServer();
const changed = vi.fn();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); changed.mockReset(); });

const target = { kind: "producer_page" as const, id: uuid() };
const FOLLOWS = "You follow this producer. Nobody else can see that.", OVER = "You don't follow this producer any more.", UNKNOWN = "we don't know if this was saved";
type IFollow = FollowButtonProps["relation"]["iFollow"];
const stored = (): FollowButtonProps["relation"] => ({ iFollow: feed.follows.has(target.id) ? "yes" : "no" });
/** The producer's page around the button. `reads`: it reads itself again after each change, as it should. */
async function open({ reads = true, state = "no" as IFollow } = {}) {
  const ada = await member("ada", "Ada");
  server.account = ada.account;
  if (state === "yes") feed.follows.set(target.id, "Clos Exemple");
  let set!: (next: Partial<FollowButtonProps>) => void;
  function Around() {
    const [props, setProps] = useState<FollowButtonProps>({ target, relation: { iFollow: state }, accountId: ada.account });
    set = (next) => setProps((last) => ({ ...last, ...next }));
    return <FollowButton {...props} onChanged={() => { changed(); if (reads) set({ relation: stored() }); }} />;
  }
  // Each press of a test comes long after the one before, unless the test says when.
  let time = 10_000;
  vi.spyOn(performance, "now").mockImplementation(() => time += 1_000);
  return { page: await mount(<Around />), turn: (next: Partial<FollowButtonProps>) => act(async () => set(next)) };
}
const commands = () => feed.sent.map((one) => one.command);

describe("following a producer", () => {
  it.each([true, false])("follows with one press and ends it with another, each a command of its own, whether the page can be read again or not: %s", async (reads) => {
    const { page } = await open({ reads });
    expect(said(page).join("")).toBe("");
    await click(button(page, "Follow"));
    expect(said(page)).toEqual([FOLLOWS]);
    await click(button(page, "Unfollow"));
    expect(said(page)).toEqual([OVER]);
    await click(button(page, "Follow"));
    expect(said(page)).toEqual([FOLLOWS]);
    expect(commands()).toEqual([{ kind: "follow", target }, { kind: "unfollow", target }, { kind: "follow", target }]);
    expect(new Set(feed.sent.map((one) => one.operationKey)).size).toBe(3);
    expect(changed).toHaveBeenCalledTimes(3);
  });
  it("gives a visitor nothing, and starts anew for another producer", async () => {
    const { page, turn } = await open({ reads: false });
    await click(button(page, "Follow"));
    await turn({ target: { ...target, id: uuid() } });
    expect(button(page, "Follow")).toBeDefined();
    await turn({ accountId: null });
    expect(page.querySelector("button")).toBeNull();
    expect(visible(page)).toBe("");
  });
  it.each([["yes", "no"], ["no"]] as IFollow[][])("believes each new answer of the page over its own last press", async (...says) => {
    const { page, turn } = await open({ reads: false });
    await click(button(page, "Follow"));
    expect(said(page)).toEqual([FOLLOWS]);
    // Ended on another device.
    for (const iFollow of says) await turn({ relation: { iFollow } });
    expect(button(page, "Follow")).toBeDefined();
    expect(said(page).join("")).toBe("");
  });
  it.each([["tap", 1], ["Enter", 0]])("takes a double %s as one press", async (_what, detail) => {
    const { page } = await open();
    const press = (at: number) => { vi.spyOn(performance, "now").mockReturnValue(at); return act(async () => { page.querySelector("button")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail })); }); };
    await press(90_000); await press(90_100);
    expect(commands()).toEqual([{ kind: "follow", target }]);
    await press(91_000);
    expect(commands()).toHaveLength(2);
  });
  it("sends nothing else while one is on its way, and keeps the focus", async () => {
    const { page, turn } = await open({ reads: false }), wait = later();
    feed.next = [wait.wait];
    button(page, "Follow").focus();
    await click(button(page, "Follow"));
    expect(said(page).join("")).toBe("");
    expect([button(page, "Saving…").disabled, button(page, "Saving…").getAttribute("aria-disabled")]).toEqual([false, "true"]);
    await click(button(page, "Saving…"));
    expect(commands()).toHaveLength(1);
    // Read before it was saved.
    await turn({ relation: { iFollow: "no" } });
    await wait.release();
    expect(document.activeElement).toBe(button(page, "Unfollow"));
  });
  it("lets the page say what became of it when the answer is lost", async () => {
    const { page } = await open();
    feed.next = ["offline"];
    await click(button(page, "Follow"));
    expect(said(page).join()).toContain(UNKNOWN);
    expect(button(page, "Follow")).toBeDefined();
    feed.next = ["lost", "lost"];
    await click(button(page, "Follow"));
    expect(said(page)).toEqual([FOLLOWS]);
    await click(button(page, "Unfollow"));
    expect(said(page)).toEqual([OVER]);
    expect(changed).toHaveBeenCalledTimes(3);
    expect(new Set(feed.sent.map((one) => one.operationKey)).size).toBe(3);
  });
  it.each([["Follow", "yes", FOLLOWS], ["Unfollow", "no", OVER]] as const)("offers no second try when the page was read again before the answer was lost: %s", async (name, iFollow, line) => {
    const { page, turn } = await open({ reads: false, state: iFollow === "yes" ? "no" : "yes" }), wait = later();
    feed.next = [wait.wait.then(() => { throw new TypeError("offline"); })];
    await click(button(page, name));
    await turn({ relation: { iFollow } });
    await wait.release();
    expect(said(page)).toEqual([line]);
  });
  it("says why it was refused, with the way on, and has the page look when the producer is gone", async () => {
    const { page } = await open({ state: "yes" });
    feed.next = ["SAFETY_SLOW_DOWN"];
    await click(button(page, "Unfollow"));
    expect(said(page)).toEqual([FEED_REFUSALS.SAFETY_SLOW_DOWN.message, FOLLOWS]);
    expect(changed).not.toHaveBeenCalled();
    feed.next = ["PEOPLE_AGE_NEEDED"];
    await click(button(page, "Unfollow"));
    expect(page.querySelector('[role="alert"] a')!.getAttribute("href")).toBe("/pilot/people/me");
    feed.next = ["FEED_NOT_FOUND"];
    await click(button(page, "Unfollow"));
    expect(changed).toHaveBeenCalledTimes(1);
  });
});
