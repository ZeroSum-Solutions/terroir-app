import { act, createElement, useLayoutEffect, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Post } from "@/domains/pilot/feed/port";
import { cleanup, click, mount } from "@/test/render";
import { button, member, server, visible } from "../people/people.test-helper";
import { addPost, feed, installFeedServer, named, submit, type, uuid } from "./feed.test-helper";
import FeedPage from "./page";
import { useRows, type Read } from "./use-rows";
import { yearsTitle } from "./years-filter";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
const away = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", async (original) => ({ ...await original<object>(), useRouter: () => away }));
vi.mock("../media/photo-picker", () => ({ PhotoPicker: () => null }));

installFeedServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); });

const wine = (vintage: Post["wines"][number]["vintage"]): Post["wines"][number] =>
  ({ wineId: uuid(), editionId: vintage === null ? null : uuid(), producer: "Clos Exemple", name: "Cuvée Modèle", vintage, style: null });
/** Posts about wines of 1989, 1999 and 2020, about one without a year and about none. Ada reads them. */
async function open({ isVisitor = false } = {}) {
  const ada = named(await member("ada", "Ada"), "Ada"), bo = named(await member("bo_example", "Bo"), "Bo"), audience = "everyone" as const;
  addPost(bo, "By nobody's year", { audience }); addPost(bo, "By no vintage", { audience, wines: [wine("non_vintage"), wine(null)] });
  addPost(bo, "By 1989", { audience, wines: [wine(1989)] }); addPost(bo, "By 1999", { audience, wines: [wine(2021), wine(1999)] }); addPost(bo, "By 2020", { audience, wines: [wine(2020)] });
  server.account = isVisitor ? null : ada.account;
  return { bo, page: await mount(FeedPage()) };
}
const words = (page: Element) => [...page.querySelectorAll("article p")].map((one) => one.textContent!).filter((text) => text.startsWith("By "));
const title = (page: Element) => page.querySelector("h2#feed-latest")!.textContent;
/** The two fields, by what they are called. */
const years = (page: Element) => ["From year", "To year"].flatMap((name) => [...page.querySelectorAll("label")].filter((one) => one.textContent === name).map((one) => page.querySelector<HTMLInputElement>(`[id="${one.htmlFor}"]`)!));
const part = (page: Element) => page.querySelector("details")!;
const problem = (page: Element) => part(page).querySelector('[role="alert"]');
const heard = (page: Element) => page.querySelector('[aria-live="polite"]')!.textContent;
const NONE = "No post that you can read names a wine of these years.";
/** Opens the part, types and presses, as a person does. */
const ask = async (page: Element, from: string, to: string) => {
  part(page).open = true;
  await type(years(page)[0], from);
  await type(years(page)[1], to);
  await press(page, "Show posts");
};
/** A press that takes the focus along, as in a browser. */
const press = async (page: Element, name: string) => { button(page, name).focus(); await click(button(page, name)); };
/** The next read waits until this is called. */
const holdNextRead = () => { let arrive = () => {}; feed.nextRead = [new Promise<void>((resolve) => { arrive = resolve; })]; return () => act(async () => arrive()); };
const has = (page: Element, name: string) => [...page.querySelectorAll("button")].some((one) => one.textContent === name);

it("names the years in the title", () => {
  expect([{ fromYear: 1989, toYear: 1999 }, { fromYear: 1989, toYear: 1989 }, { fromYear: 1989 }, { toYear: 1999 }].map(yearsTitle))
    .toEqual(["Posts with wines of 1989–1999", "Posts with wines of 1989", "Posts with wines since 1989", "Posts with wines up to 1999"]);
});

describe("finding posts by the years of their wines", () => {
  it.each([false, true])("shows the posts that name a wine of these years, and all of them again (visitor: %s)", async (isVisitor) => {
    const { page } = await open({ isVisitor });
    expect([title(page), words(page).length, has(page, "Show all posts"), part(page).open]).toEqual(["Latest posts", 5, false, false]);
    await ask(page, "1989", "1999");
    expect([title(page), words(page)]).toEqual(["Posts with wines of 1989–1999", ["By 1999", "By 1989"]]);
    expect([heard(page), page.querySelector("section > ul")!.getAttribute("aria-label")]).toEqual(["Posts with wines of 1989–1999: 2 posts loaded", "Posts with wines of 1989–1999"]);
    // The form is out of the way of what it found.
    expect([part(page).open, document.activeElement?.tagName]).toEqual([false, "SUMMARY"]);
    await ask(page, " 2000 ", "");
    expect([title(page), words(page), years(page)[0].value]).toEqual(["Posts with wines since 2000", ["By 2020", "By 1999"], "2000"]);
    await press(page, "Show all posts");
    expect([title(page), words(page).length, years(page).map((one) => one.value), has(page, "Show all posts")]).toEqual(["Latest posts", 5, ["", ""], false]);
    expect(document.activeElement?.tagName).toBe("SUMMARY");
  });
  it("says when no post names such a wine, also during a search, and keeps the way back", async () => {
    const { page } = await open();
    await ask(page, "", "1950");
    expect([title(page), visible(page).includes(NONE), heard(page)]).toEqual(["Posts with wines up to 1950", true, NONE]);
    await ask(page, "", "");
    expect(words(page)).toHaveLength(5);
    await type(page.querySelector('input[type="search"]')!, "1999");
    await ask(page, "", "1950");
    expect([visible(page).includes(NONE), heard(page)]).toEqual([true, NONE]);
    await ask(page, "1989", "");
    expect([words(page), heard(page)]).toEqual([["By 1999"], "Showing 1 of 3 loaded posts"]);
  });
  it.each([["", "", "Type one year, or both."], ["1999", "1989", "the earlier one first"], ["99", "", "between 1800 and 2200"], ["old", "", "between 1800 and 2200"]])("asks nothing for the years %j and %j", async (from, to, why) => {
    const { page } = await open();
    await ask(page, from, to);
    expect([feed.reads, part(page).open]).toEqual([["latest"], true]);
    expect(problem(page)!.textContent).toContain(why);
    expect(years(page).map((one) => [one.getAttribute("aria-invalid"), one.getAttribute("aria-describedby")!.split(" ").includes(problem(page)!.id), one.maxLength])).toEqual([["true", true, 4], ["true", true, 4]]);
    await type(years(page)[0], "1989");
    expect(problem(page)).toBeNull();
  });
  it("leaves the page where it is, and no old problem once all posts are back", async () => {
    const { page } = await open();
    await ask(page, "1989", "1999");
    const sent = new Event("submit", { bubbles: true, cancelable: true });
    await type(years(page)[0], "99");
    await act(async () => { years(page)[0].form!.dispatchEvent(sent); });
    expect([sent.defaultPrevented, problem(page) !== null]).toEqual([true, true]);
    await press(page, "Show all posts");
    expect([problem(page), years(page).map((one) => one.value)]).toEqual([null, ["", ""]]);
  });
  it.each([false, true])("leaves nothing of one list under the title of the other, and starts each with one page (visitor: %s)", async (isVisitor) => {
    feed.page = 2;
    const { page } = await open({ isVisitor });
    await press(page, "Show earlier posts");
    expect(words(page)).toHaveLength(4);
    const arrive = holdNextRead();
    await ask(page, "1900", "2100");
    expect([title(page), words(page), visible(page).includes("Loading…")]).toEqual(["Posts with wines of 1900–2100", [], true]);
    await arrive();
    expect(words(page)).toEqual(["By 2020", "By 1999"]);
    await press(page, "Show earlier posts");
    expect(words(page)).toEqual(["By 2020", "By 1999", "By 1989"]);
  });
  it("forgets with the list before that it couldn't be read", async () => {
    const { page } = await open();
    feed.nextRead = ["offline"];
    await ask(page, "1989", "1999");
    expect([words(page), has(page, "Try again")]).toEqual([[], true]);
    const arrive = holdNextRead();
    await ask(page, "2020", "");
    expect([has(page, "Try again"), visible(page).includes("Loading…")]).toEqual([false, true]);
    await arrive();
    expect(words(page)).toEqual(["By 2020", "By 1999"]);
  });
  it("throws an answer away that comes after other years were asked for", async () => {
    const { page } = await open();
    const arrive = holdNextRead();
    await ask(page, "1989", "1989");
    await ask(page, "2020", "2020");
    await arrive();
    expect([title(page), words(page)]).toEqual(["Posts with wines of 2020", ["By 2020"]]);
  });
  it("offers it neither for what one follows nor while there are fewer than two posts", async () => {
    const { bo, page } = await open();
    feed.follows.set(bo.memberId, null);
    await ask(page, "1989", "1999");
    await click(button(page, "What you follow"));
    expect([words(page).length, years(page)]).toEqual([5, []]);
    await click(button(page, "Everything"));
    expect([title(page), words(page).length, years(page).map((one) => one.value)]).toEqual(["Latest posts", 5, ["", ""]]);
    await ask(page, "1989", "1999");
    await click(button(page, "Everything"));
    expect([title(page), words(page).length]).toEqual(["Latest posts", 5]);
    await cleanup();
    feed.posts = feed.posts.slice(0, 1);
    const short = await mount(FeedPage());
    expect([words(short).length, years(short)]).toEqual([1, []]);
  });
  it("shows everything again once the member shares something, and says before where a post without an answer would be", async () => {
    const { page } = await open();
    await ask(page, "1989", "1999");
    await click(button(page, "Write a post"));
    await type(page.querySelector("textarea")!, "By Ada");
    await click(page.querySelector('input[value="members"]')!);
    feed.next = ["lost"];
    await submit(page.querySelector("textarea")!.closest("form")!);
    expect(visible(page)).toContain("Then it shows in the list after you press “Show all posts”, and you can delete it there.");
    await click(button(page, "Try again"));
    expect([title(page), words(page)[0], years(page).map((one) => one.value)]).toEqual(["Latest posts", "By Ada", ["", ""]]);
  });
});

it("ends the read of a list before another one is on screen, so that no answer for it comes in between", async () => {
  let signals: AbortSignal[] = [], seen: boolean[] = [], swap = (_read: Read<string>) => {};
  const me = { accountId: null };
  const readOf = (): Read<string> => (_after, signal) => { signals = [...signals, signal]; return new Promise(() => {}); };
  function List({ read }: { read: Read<string> }) {
    useRows(read, me);
    useLayoutEffect(() => { seen = [...seen, signals[0]?.aborted ?? false]; }, [read]);
    return null;
  }
  function Lists() {
    const [read, setRead] = useState(readOf);
    useLayoutEffect(() => { swap = (next) => setRead(() => next); }, []);
    return createElement(List, { read });
  }
  await mount(createElement(Lists));
  await act(async () => swap(readOf()));
  expect([signals.length, seen]).toEqual([2, [false, true]]);
});
