import { act, createElement, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";
import type { ChosenWine } from "../inbox/wine-choice";
import { backToTab, button, later, member, said, server, sessionChanged, visible } from "../people/people.test-helper";
import { addPost, feed, installFeedServer, named, submit, type, uuid } from "./feed.test-helper";
import { PagePosts } from "./page-posts";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
/** The sheet for the wines, with nothing in it. A test chooses for it, also later than somebody pressed. */
const wines = vi.hoisted(() => ({ choose: null as ((wine: ChosenWine) => void) | null }));
vi.mock("../inbox/wine-choice", async () => {
  const { SafetySheet } = await import("../safety/safety-sheet");
  return { WineChoice: ({ onClose, onChoose }: { onClose: () => void; onChoose: (wine: ChosenWine) => void }) => {
    Object.assign(wines, { choose: onChoose });
    return <SafetySheet title="Choose a wine" onClose={onClose}>{null}</SafetySheet>;
  } };
});
vi.mock("../media/photo-picker", () => ({ PhotoPicker: () => createElement("button", {}, "Add photos") }));

installFeedServer();
const changed = vi.fn();
beforeEach(() => {
  // jsdom has no modal dialogs. A browser gives the focus back to what had it.
  const had = new WeakMap<HTMLDialogElement, Element | null>();
  HTMLDialogElement.prototype.showModal = function () { had.set(this, document.activeElement); this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; (had.get(this) as HTMLElement | null | undefined)?.focus(); };
});
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); changed.mockClear(); });

const PAGE = "00000000-0000-4000-9000-000000000077", page = { pageId: PAGE, name: "Clos Exemple" };
const ana = async () => named(await member("ana", "Ana"), "Ana");
function open({ accountId = null as string | null, mayWrite = false } = {}) {
  server.account = accountId;
  return mount(<PagePosts pageId={PAGE} name="Clos Exemple" mayWrite={mayWrite} accountId={accountId} cleared={0} onChanged={changed} />);
}
const cards = (part: Element) => [...part.querySelectorAll("article")].map((one) => one.textContent ?? "");
const sheet = (part: Element) => part.querySelector("dialog");
const escape = (dialog: Element) => act(async () => { dialog.dispatchEvent(new Event("cancel", { cancelable: true })); });
const leave = async () => { const event = new Event("terroir:workspace-navigation", { cancelable: true }); await act(async () => { window.dispatchEvent(event); }); return !event.defaultPrevented; };
/** The page around, which reads again who may write and who is here. */
async function around(first: { accountId: string | null; mayWrite: boolean; cleared?: number; iFollow?: "no" | "yes" }) {
  let set!: (next: typeof first) => void;
  function Host() {
    const [now, setNow] = useState(first);
    set = setNow;
    return <PagePosts pageId={PAGE} name="Clos Exemple" cleared={0} {...now} onChanged={changed} />;
  }
  server.account = first.accountId;
  const part = await mount(<Host />);
  return { part, turn: (next: typeof first) => act(async () => set(next)) };
}
const WRITE = "Write as Clos Exemple";
async function write(text = "We start picking on Monday.") {
  const writer = await ana(), part = await open({ accountId: writer.account, mayWrite: true });
  await click(button(part, WRITE));
  await type(part.querySelector("textarea")!, text);
  await click(part.querySelector('input[value="everyone"]')!);
  return part;
}

describe("the posts of a producer's page", () => {
  it("shows a visitor what the page wrote for everyone, and never who wrote it", async () => {
    const writer = await ana();
    addPost(writer, "For everyone", { audience: "everyone", page });
    addPost(writer, "For members", { page });
    addPost(writer, "Her own", { audience: "everyone" });
    const part = await open();
    expect(cards(part)).toHaveLength(1);
    expect(cards(part)[0]).toMatch(/^Clos ExemplePosted by a team member.*For everyone/u);
    expect(visible(part)).not.toContain("Ana");
    expect(part.querySelectorAll("button")).toHaveLength(0);
  });
  it("takes no room for a reader while there is nothing", async () => {
    expect((await open()).innerHTML).toBe("");
  });
  it("offers nothing to write with before Terroir opens it, also to the team", async () => {
    feed.nextRead = ["SAFETY_NOT_OPEN"];
    expect((await open({ accountId: (await ana()).account, mayWrite: true })).innerHTML).toBe("");
  });
  it("offers the team a way to write, also while there is nothing", async () => {
    const part = await open({ accountId: (await ana()).account, mayWrite: true });
    expect(button(part, WRITE)).toBeTruthy();
    expect(visible(part)).toContain("There is nothing to read from this producer yet.");
  });
});

describe("following the page", () => {
  it("brings what it wrote for its followers, and takes that away again, and reads nothing again for the same answer", async () => {
    const writer = await ana(), reader = named(await member("bo_example", "Bo"), "Bo");
    addPost(writer, "For members", { page });
    addPost(writer, "For followers", { page, audience: "followers" });
    const now = { accountId: reader.account, mayWrite: false }, { part, turn } = await around({ ...now, iFollow: "no" });
    const shown = () => [cards(part).filter((words) => words.includes("For members")).length, cards(part).filter((words) => words.includes("For followers")).length, feed.reads.length];
    expect(shown()).toEqual([1, 0, 1]);
    feed.follows.set(PAGE, "Clos Exemple");
    await turn({ ...now, iFollow: "yes" });
    expect(shown()).toEqual([1, 1, 2]);
    await turn({ ...now, iFollow: "yes" });
    expect(shown()).toEqual([1, 1, 2]);
    feed.follows.delete(PAGE);
    await turn({ ...now, iFollow: "no" });
    expect(shown()).toEqual([1, 0, 3]);
  });
});

describe("somebody else on the same page", () => {
  it("leaves a visitor nothing that only members could read, also when nothing can be read then", async () => {
    const writer = await ana();
    addPost(writer, "For members", { page });
    const { part, turn } = await around({ accountId: writer.account, mayWrite: false });
    expect(cards(part)).toHaveLength(1);
    server.account = null;
    feed.nextRead = ["offline"];
    await turn({ accountId: null, mayWrite: false });
    expect(visible(part)).not.toContain("For members");
    expect(button(part, "Try again")).toBeTruthy();
  });
  it("takes the form away from somebody who signs in after", async () => {
    const writer = await ana(), other = named(await member("bo_example", "Bo"), "Bo");
    const { part, turn } = await around({ accountId: writer.account, mayWrite: true });
    await click(button(part, WRITE));
    await type(part.querySelector("textarea")!, "Ana's words");
    server.account = other.account;
    await turn({ accountId: other.account, mayWrite: true });
    expect(part.querySelector("textarea")).toBeNull();
    expect(button(part, WRITE)).toBeTruthy();
  });
  it("traps nobody in the sheet when the session changes before the answer comes", async () => {
    const part = await write(), wait = later();
    feed.next = [wait.wait];
    await submit(part.querySelector("form")!);
    await sessionChanged();
    await wait.release();
    expect(sheet(part)).toBeNull();
    expect(button(part, WRITE)).toBeTruthy();
  });
});

describe("writing as the page", () => {
  it("says who will know, and asks for something before it sends", async () => {
    const part = await write("");
    expect(visible(sheet(part)!)).toContain("Your team can see that it was you.");
    await submit(part.querySelector("form")!);
    expect(said(part)).toEqual(["Write something, or add a wine or a photo."]);
    expect(feed.sent).toEqual([]);
  });
  it("offers only what a page's post can have, sends it as the page, and shows it", async () => {
    const part = await write();
    expect([...sheet(part)!.querySelectorAll("input")].map((one) => one.value)).toEqual(["everyone", "members", "followers"]);
    expect(visible(sheet(part)!)).toContain("People who follow this producer, and anyone who follows it later. Your team can read it too.");
    expect(visible(sheet(part)!)).not.toContain("follow you");
    expect(sheet(part)!.contains(button(part, "Add photos"))).toBe(true);
    button(part, "Post").focus();
    await submit(part.querySelector("form")!);
    expect(feed.sent.map((one) => one.command)).toEqual([{ kind: "create_post", asPage: PAGE, audience: "everyone", text: "We start picking on Monday.", wines: [], photos: null }]);
    expect(sheet(part)).toBeNull();
    expect(cards(part)).toHaveLength(1);
    expect(said(part)).toEqual(["The post is shared."]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(button(part, WRITE));
    // The next one starts empty.
    await click(button(part, WRITE));
    expect(part.querySelector("textarea")!.value).toBe("");
  });
  it("says in words of its own that this person can't write for the page any more, and keeps the words", async () => {
    const part = await write();
    feed.next = ["FEED_NOT_FOUND"];
    await submit(part.querySelector("form")!);
    expect(said(sheet(part)!).join()).toContain("You can't write for this page now.");
    expect(part.querySelector("textarea")!.value).toBe("We start picking on Monday.");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(button(part, "Close")).toBeTruthy();
  });
  it("leaves the words to copy for somebody who can't write for the page any more", async () => {
    const writer = await ana(), { part, turn } = await around({ accountId: writer.account, mayWrite: true });
    await click(button(part, WRITE));
    await type(part.querySelector("textarea")!, "We start picking on Monday.");
    await click(button(part, "Close, and keep what you wrote here"));
    await turn({ accountId: writer.account, mayWrite: false });
    expect(part.querySelector("textarea")!.value).toBe("We start picking on Monday.");
    expect(visible(part)).toContain("You can't write for this page now.");
    expect(await leave()).toBe(false);
    expect(said(part)).toEqual(["Your words are still here. Copy them or remove them, then leave."]);
    button(part, "Remove them").focus();
    await click(button(part, "Remove them"));
    expect(await leave()).toBe(true);
    expect(part.querySelectorAll("textarea, button")).toHaveLength(0);
    expect(document.activeElement).toBe(part.querySelector("section"));
  });
  it("drops what was typed when the page asks, and still tells what became of a post on its way", async () => {
    const writer = await ana(), now = { accountId: writer.account, mayWrite: true }, { part, turn } = await around(now), wait = later();
    await click(button(part, WRITE));
    await type(part.querySelector("textarea")!, "First words");
    await turn({ ...now, cleared: 1 });
    expect(part.querySelector("textarea")!.value).toBe("");
    expect(await leave()).toBe(true);
    await type(part.querySelector("textarea")!, "We start picking on Monday.");
    await click(part.querySelector('input[value="everyone"]')!);
    feed.next = [wait.wait];
    await submit(part.querySelector("form")!);
    await turn({ ...now, cleared: 2 });
    expect(await leave()).toBe(false);
    await wait.release();
    expect(said(part)).toEqual(["The post is shared."]);
    expect(cards(part)).toHaveLength(1);
    expect(await leave()).toBe(true);
  });
  it("never offers to send dropped words again when their answer is lost", async () => {
    const writer = await ana(), now = { accountId: writer.account, mayWrite: true }, { part, turn } = await around(now), wait = later();
    await click(button(part, WRITE));
    await type(part.querySelector("textarea")!, "Dropped words");
    await click(part.querySelector('input[value="everyone"]')!);
    feed.next = [wait.wait.then(() => { throw new TypeError("offline"); })];
    await submit(part.querySelector("form")!);
    await turn({ ...now, cleared: 1 });
    await wait.release();
    expect(said(part)).toEqual(["We didn't get an answer to what you sent before, so it may have been saved. Look for it before you write it again."]);
    expect(button(part, "Try again")).toBeUndefined();
    expect([part.querySelector("textarea")!.value, part.querySelector("textarea")!.readOnly]).toEqual(["", false]);
    // It may have arrived after all, so closing looks for it. What is written next is a new post.
    addPost(writer, "Dropped words", { audience: "everyone", page });
    await click(button(part, "Not now"));
    expect(cards(part)).toHaveLength(1);
    await click(button(part, WRITE));
    expect(said(part)).toEqual([]);
    await type(part.querySelector("textarea")!, "Other words");
    await click(part.querySelector('input[value="members"]')!);
    await submit(part.querySelector("form")!);
    expect(cards(part)).toHaveLength(2);
    expect(new Set(feed.sent.map((one) => one.operationKey)).size).toBe(2);
  });
  it("looks for a dropped post also when something new is typed already", async () => {
    const writer = await ana(), now = { accountId: writer.account, mayWrite: true }, { part, turn } = await around(now), wait = later();
    await click(button(part, WRITE));
    await type(part.querySelector("textarea")!, "Dropped words");
    await click(part.querySelector('input[value="everyone"]')!);
    feed.next = [wait.wait.then(() => { throw new TypeError("offline"); })];
    await submit(part.querySelector("form")!);
    await turn({ ...now, cleared: 1 });
    await wait.release();
    addPost(writer, "Dropped words", { audience: "everyone", page });
    await type(part.querySelector("textarea")!, "Other words");
    expect(cards(part)).toHaveLength(0);
    await click(button(part, "Close, and keep what you wrote here"));
    expect(cards(part)).toHaveLength(1);
    expect(changed).toHaveBeenCalledTimes(1);
    // Once is enough.
    await click(button(part, "Go on with your post"));
    await click(button(part, "Close, and keep what you wrote here"));
    expect(changed).toHaveBeenCalledTimes(1);
  });
  it("brings no dropped wine back when another one was still being added", async () => {
    const writer = await ana(), now = { accountId: writer.account, mayWrite: true }, { part, turn } = await around(now);
    const wine = (name: string): ChosenWine => ({ wineId: uuid(), editionId: null, words: name }), chosen = () => [...part.querySelectorAll("form li")].map((one) => one.textContent ?? "");
    const add = (name: string) => act(async () => wines.choose!(wine(name)));
    await click(button(part, WRITE));
    await click(button(part, "Add a wine"));
    await add("First");
    await click(button(part, "Add another wine"));
    const before = wines.choose!;
    await turn({ ...now, cleared: 1 });
    expect(part.querySelectorAll("dialog")).toHaveLength(1);
    await act(async () => before(wine("Second")));
    expect(chosen()).toEqual([]);
    expect(await leave()).toBe(true);
    await click(button(part, "Add a wine"));
    await add("Third");
    expect(chosen()).toHaveLength(1);
    expect(chosen()[0]).toContain("Third");
  });
  it("closes only the sheet for the wines with Escape", async () => {
    const part = await write();
    await click(button(part, "Add a wine"));
    await escape(part.querySelector("dialog dialog")!);
    expect(part.querySelectorAll("dialog")).toHaveLength(1);
    expect(part.querySelector("textarea")!.value).toBe("We start picking on Monday.");
    await escape(sheet(part)!);
    expect(sheet(part)).toBeNull();
  });
  it("stays open until the answer is there", async () => {
    const part = await write(), wait = later();
    feed.next = [wait.wait];
    await submit(part.querySelector("form")!);
    await escape(sheet(part)!);
    expect(button(part, "Close, and keep what you wrote here").disabled).toBe(true);
    expect(sheet(part)).toBeTruthy();
    await wait.release();
    expect(sheet(part)).toBeNull();
  });
  it("says beside the button why the page can't be left, and forgets a choice without any words", async () => {
    const part = await write();
    await click(button(part, "Close, and keep what you wrote here"));
    expect(await leave()).toBe(false);
    expect(said(part)).toEqual(["Your post isn't shared yet. Post it, or empty the form, then leave."]);
    await click(button(part, "Go on with your post"));
    await type(part.querySelector("textarea")!, "");
    await click(button(part, "Not now"));
    expect(await leave()).toBe(true);
    await click(button(part, WRITE));
    expect(part.querySelectorAll("input:checked")).toHaveLength(0);
  });
  it("keeps what was typed when the sheet is closed, and when the posts can't be read meanwhile", async () => {
    const part = await write();
    feed.nextRead = ["offline"];
    await backToTab();
    expect(part.querySelector("textarea")!.value).toBe("We start picking on Monday.");
    await click(button(part, "Close, and keep what you wrote here"));
    expect(sheet(part)).toBeNull();
    await click(button(part, "Go on with your post"));
    expect(part.querySelector("textarea")!.value).toBe("We start picking on Monday.");
  });
  it("looks for the post after a lost answer, and sends the same again without writing it twice", async () => {
    const part = await write();
    feed.next = ["lost"];
    await submit(part.querySelector("form")!);
    await click(button(part, "Close, and keep what you wrote here"));
    expect(cards(part)).toHaveLength(1);
    await click(button(part, "Go on with your post"));
    await click(button(part, "Try again"));
    expect(cards(part)).toHaveLength(1);
    expect(new Set(feed.sent.map((one) => one.operationKey)).size).toBe(1);
  });
});
