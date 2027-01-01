import { act, createElement, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FEED_REFUSALS } from "@/domains/pilot/feed/port";
import type { NamedWine } from "@/domains/pilot/wines/port";
import { cleanup, click, mount } from "@/test/render";
import { backToTab, button, later, member, said, server, visible } from "../people/people.test-helper";
import { addPost, feed, installFeedServer, named, uuid } from "./feed.test-helper";
import { WinePanel } from "./wine-panel";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

installFeedServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); });

const WINE = "00000000-0000-4000-9000-000000000001", Y2019 = "00000000-0000-4000-9000-000000002019";
const wine = (more: Partial<NamedWine> = {}): NamedWine => ({ wineId: WINE, editionId: null, producer: "Clos Exemple", name: "Cuvée Modèle", vintage: null, style: "red", ...more });
const bo = async () => named(await member("bo_example", "Bo"), "Bo");
const open = (accountId: string | null = null, editionId: string | null = null) => {
  server.account = accountId;
  return mount(<WinePanel wineId={WINE} editionId={editionId} accountId={accountId} />);
};
/** The page around it, where another vintage is chosen. */
function Chooser() {
  const [edition, setEdition] = useState<string | null>(null);
  return <><button onClick={() => setEdition(Y2019)}>2019</button><WinePanel wineId={WINE} editionId={edition} accountId={null} /></>;
}
const cards = (page: Element) => [...page.querySelectorAll("article")].map((one) => one.textContent ?? "");
const MORE = "Show more posts";

describe("posts on a wine's page", () => {
  it("shows a visitor the posts that name this wine, and no others", async () => {
    const writer = await bo();
    const post = addPost(writer, "Dinner by the river", { audience: "everyone", wines: [wine()] });
    addPost(writer, "Another wine", { audience: "everyone", wines: [wine({ wineId: uuid() })] });
    const page = await open();
    expect(page.querySelector("section")?.getAttribute("aria-labelledby")).toBe(page.querySelector("h2")?.id);
    expect(cards(page)).toHaveLength(1);
    expect(cards(page)[0]).toContain("Dinner by the river");
    expect([...page.querySelectorAll("a")].at(-1)?.getAttribute("href")).toBe(`/pilot/feed/post?id=${post.id}`);
    expect(page.querySelectorAll("button")).toHaveLength(0);
  });

  it("asks for the chosen vintage alone", async () => {
    const writer = await bo();
    addPost(writer, "The wine as a whole", { audience: "everyone", wines: [wine()] });
    addPost(writer, "Just 2019", { audience: "everyone", wines: [wine({ editionId: Y2019, vintage: 2019 })] });
    expect(cards(await open())).toHaveLength(2);
    expect(cards(await open(null, Y2019)).map((one) => one.includes("Just 2019"))).toEqual([true]);
  });

  it("shows nothing of the whole wine while the posts of a vintage load", async () => {
    addPost(await bo(), "The wine as a whole", { audience: "everyone", wines: [wine()] });
    const page = await mount(<Chooser />), wait = later();
    expect(cards(page)).toHaveLength(1);
    feed.nextRead = [wait.wait];
    await click(button(page, "2019"));
    expect(cards(page)).toHaveLength(0);
    await wait.release();
    expect(cards(page)).toHaveLength(0);
  });

  it("marks the reader's own posts, and nobody else's", async () => {
    const writer = await bo(), ada = named(await member("ada", "Ada"), "Ada");
    addPost(writer, "By Bo", { wines: [wine()] });
    addPost(ada, "By Ada", { wines: [wine()] });
    expect(cards(await open(ada.account)).map((one) => one.includes("(you)"))).toEqual([true, false]);
  });

  it("takes no room when there is none", async () => {
    expect((await open()).innerHTML).toBe("");
    expect(feed.reads).toEqual(["wine"]);
  });

  it.each(["SAFETY_NOT_OPEN", "FEED_NOT_FOUND", "PEOPLE_AGE_NEEDED", "SETUP_AUTH_REQUIRED"] as const)("says nothing about %s: the page does, or nobody has to", async (code) => {
    const writer = await bo();
    addPost(writer, "Dinner", { wines: [wine()] });
    // The second answer is for the one time that it has the page check who is here.
    feed.nextRead = [code, code];
    expect((await open(writer.account)).innerHTML).toBe("");
  });

  it("says nothing before its part of the database is there", async () => {
    server.account = null;
    vi.stubGlobal("fetch", async () => Response.json({ code: "not_ready", message: "Not here yet." }, { status: 503 }));
    expect((await open()).innerHTML).toBe("");
  });

  it("doesn't make the page check who is here because Terroir hasn't opened posts yet", async () => {
    const heard = vi.fn();
    window.addEventListener("terroir:session-changed", heard);
    feed.nextRead = ["SAFETY_NOT_OPEN"];
    await open((await bo()).account);
    window.removeEventListener("terroir:session-changed", heard);
    expect(heard).not.toHaveBeenCalled();
  });

  it("shows three, then the rest that it has, then asks for more, and the focus goes along", async () => {
    const writer = await bo();
    feed.page = 4;
    for (const text of ["one", "two", "three", "four", "five"]) addPost(writer, text, { audience: "everyone", wines: [wine()] });
    const page = await open(), row = (n: number) => page.querySelectorAll("section > ul > li")[n];
    expect(cards(page)).toHaveLength(3);
    await click(button(page, MORE));
    expect(cards(page)).toHaveLength(4);
    expect(feed.reads).toHaveLength(1);
    expect(document.activeElement).toBe(row(3));
    // As a real press does.
    button(page, MORE).focus();
    await click(button(page, MORE));
    expect(cards(page)).toHaveLength(5);
    expect(document.activeElement).toBe(row(4));
    expect(button(page, MORE)).toBeUndefined();
  });

  it("says when it couldn't be read, and then also that there is none", async () => {
    feed.nextRead = ["offline"];
    const page = await open();
    expect(said(page)).toHaveLength(1);
    button(page, "Try again").focus();
    await click(button(page, "Try again"));
    expect(said(page)).toEqual([]);
    expect(visible(page)).toBe("PostsThere is nothing to read about this wine yet.");
    expect(document.activeElement).toBe(page.querySelector("section"));
  });

  it("stays, with the server's words, for somebody who pressed Try again on a part that isn't open", async () => {
    feed.nextRead = ["offline", "SAFETY_NOT_OPEN"];
    const page = await open();
    button(page, "Try again").focus();
    await click(button(page, "Try again"));
    expect(visible(page)).toBe(`Posts${FEED_REFUSALS.SAFETY_NOT_OPEN.message}`);
    expect(page.querySelectorAll("button")).toHaveLength(0);
    expect(document.activeElement).toBe(page.querySelector("section"));
  });

  it("never says that there are none before it knows", async () => {
    const writer = await bo(), wait = later();
    addPost(writer, "Dinner", { wines: [wine()] });
    feed.nextRead = ["offline"];
    const page = await open(writer.account);
    await click(button(page, "Try again"));
    expect(cards(page)).toHaveLength(1);
    // The sign-in seems to have ended, so it asks who is here and reads once more.
    feed.nextRead = ["SETUP_AUTH_REQUIRED", wait.wait];
    await backToTab();
    expect(visible(page)).toBe("PostsLoading…");
    await wait.release();
    expect(cards(page)).toHaveLength(1);
  });

  it("keeps whoever is in it there when its last post goes", async () => {
    const post = addPost(await bo(), "Dinner", { audience: "everyone", wines: [wine()] });
    const page = await open();
    await act(async () => page.querySelector("a")!.focus());
    post.deleted = true;
    await backToTab();
    expect(visible(page)).toBe("PostsThere is nothing to read about this wine yet.");
    expect(document.activeElement).toBe(page.querySelector("section"));
  });

  it("reads again after a return to the tab, and takes away what is gone", async () => {
    const post = addPost(await bo(), "Dinner", { audience: "everyone", wines: [wine()] });
    const page = await open();
    expect(cards(page)).toHaveLength(1);
    post.deleted = true;
    await backToTab();
    expect(page.innerHTML).toBe("");
  });

  it("shows nothing that was read for somebody else", async () => {
    const writer = await bo();
    addPost(writer, "Dinner", { wines: [wine()] });
    server.account = writer.account;
    const page = await mount(<WinePanel wineId={WINE} editionId={null} accountId={uuid()} />);
    expect(page.innerHTML).toBe("");
  });
});
