import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { STORY_PAGE } from "@/domains/pilot/story/port";
import { cleanup, click, mount } from "@/test/render";

import { ana, barolo, bo, member, openPanel as open, pretendStory, settle, uuid, y2015, y2016 } from "./story.test-helper";
import { WinePanel } from "./wine-panel";

afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const entries = () => [...document.querySelectorAll("li")];
const button = (words: string) => [...document.querySelectorAll("button")].find((one) => one.textContent === words);
const reports = () => document.querySelectorAll('button[aria-label^="Report"]');

describe("the story on a wine page", () => {
  it("shows the date, the kind and the source of every entry, from new to old", async () => {
    const server = pretendStory();
    server.statement("1998-03");
    server.statement(null);
    server.review();
    server.post(ana, { audience: "only_me" });
    server.lesson();
    server.tasting("cancelled");
    await open();
    const seen = entries().map((entry) => entry.textContent);
    const expected = [
      ["2027", "Tasting", "Invented Club", "Six from one hill", "This tasting was cancelled."], ["2026", "Lesson", "Terroir", "Why it takes time"],
      ["2026", "Post", "Ana Invented", "Only you can see this"], ["2026", "Review, vintage 2015", "Bo Invented", "4.5 out of 5 stars", "Tar and roses."],
      ["1998", "Published elsewhere, vintage 2016", "Invented Journal", "From its source, not checked", "Rated 4.1"], ["Date unknown", "Invented Journal"],
    ];
    expect(seen).toHaveLength(expected.length);
    expected.forEach((words, index) => { for (const word of words) expect(seen[index]).toContain(word); });
  });

  it("links to people, clubs and the thing itself, and leaves Terroir only for the address of the source", async () => {
    const server = pretendStory();
    const post = server.post();
    server.tasting();
    server.statement("1998");
    await open();
    const links = [...document.querySelectorAll("a")].map((link) => link.getAttribute("href"));
    expect(links).toContain(`/pilot/feed/post?id=${post.id}`);
    expect(links).toContain(`/pilot/people?id=${member(bo)}`);
    expect(links).toContain(`/pilot/clubs/club?id=${uuid(61)}`);
    const outside = document.querySelector<HTMLAnchorElement>('a[href^="https:"]')!;
    expect([outside.target, outside.rel]).toEqual(["_blank", "noopener noreferrer nofollow"]);
  });

  it("offers a report for what others wrote, and never for one's own, a statement or to a visitor", async () => {
    const server = pretendStory();
    for (const put of [() => server.post(bo), () => server.post(ana), () => server.statement("1998"), server.review, server.tasting, server.lesson]) put();
    await open();
    const names = [...reports()].map((one) => one.getAttribute("aria-label")).sort();
    expect(names).toEqual(["Report this event", "Report this lesson", "Report this post", "Report this review"]);
    await cleanup();
    server.signedIn = null;
    await open(null);
    expect([entries().length, reports().length]).toEqual([6, 0]);
  });

  it("says when a review comes from the wine's own producer", async () => {
    pretendStory().review({ shows: { kind: "wine_review", halfStars: 10, text: null, editedAt: null, byProducer: true } });
    await open();
    expect(entries()[0].textContent).toContain("by someone from this producer");
  });

  it("shows words as text, and says when they go on", async () => {
    const server = pretendStory();
    server.post(bo, { shows: { kind: "post", text: `<img src=x>\n${"a".repeat(500)}`, photo: null } });
    await open();
    expect(document.querySelector("img")).toBeNull();
    expect(entries()[0].textContent).toMatch(/<img src=x>\na+…/);
  });

  it("reads older entries on request and goes on at the first of them", async () => {
    const server = pretendStory();
    for (let n = 0; n < STORY_PAGE + 2; n += 1) server.post();
    await open();
    expect(entries()).toHaveLength(STORY_PAGE);
    button("Show older entries")!.focus();
    await click(button("Show older entries")!);
    await settle();
    expect(new Set(entries().map((entry) => entry.dataset.entry)).size).toBe(STORY_PAGE + 2);
    expect(document.activeElement).toBe(entries()[STORY_PAGE]);
    expect(button("Show older entries")).toBeUndefined();
  });

  it("keeps what was read when the older entries fail, and reads them on another try", async () => {
    const server = pretendStory();
    for (let n = 0; n < STORY_PAGE + 1; n += 1) server.post();
    await open();
    server.next = ["lost"];
    await click(button("Show older entries")!);
    await settle();
    expect(entries()).toHaveLength(STORY_PAGE);
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("couldn’t load");
    await click(button("Try again")!);
    await settle();
    expect(entries()).toHaveLength(STORY_PAGE + 1);
  });

  it("shows nothing of one vintage under another, and says when that has nothing", async () => {
    const server = pretendStory();
    server.review();
    const { choose } = await open(ana, y2015);
    expect(entries()).toHaveLength(1);
    let go = () => {};
    server.next = [new Promise<void>((done) => { go = done; })];
    await choose(y2016);
    expect([entries().length, document.querySelector("section")!.textContent]).toEqual([0, expect.stringContaining("Loading the story…")]);
    await act(async () => { go(); });
    await settle();
    expect(document.body.textContent).toContain("There is nothing to read about this vintage yet.");
    expect(server.reads.map((read) => read.editionId)).toEqual([y2015, y2016]);
  });

  it("never shows an answer that was made for someone else", async () => {
    const server = pretendStory(bo);
    server.post(bo, { audience: "only_me" });
    const rechecks = vi.fn();
    window.addEventListener("terroir:session-changed", rechecks);
    await open(ana);
    expect(entries()).toHaveLength(0);
    expect(document.body.textContent).toContain("Someone else is signed in on this device now.");
    expect(rechecks).toHaveBeenCalledTimes(1);
    window.removeEventListener("terroir:session-changed", rechecks);
  });

  it("takes everything away once somebody else is signed in, and asks only once who that is", async () => {
    const server = pretendStory();
    for (let n = 0; n < STORY_PAGE + 1; n += 1) server.post(ana, { audience: "only_me" });
    const rechecks = vi.fn();
    window.addEventListener("terroir:session-changed", rechecks);
    await open();
    server.signedIn = bo;
    await click(button("Show older entries")!);
    await settle();
    expect(entries()).toHaveLength(0);
    await click(button("Try again")!);
    await settle();
    expect([entries().length, rechecks.mock.calls.length]).toEqual([0, 1]);
    window.removeEventListener("terroir:session-changed", rechecks);
  });

  it("shows nothing while the page itself asks about age, or while this part isn't there", async () => {
    const server = pretendStory();
    for (const [status, code] of [[403, "age_needed"], [403, "PEOPLE_AGE_NEEDED"], [503, "not_ready"], [404, "STORY_NOT_FOUND"]] as const) {
      server.next = [Response.json({ code }, { status })];
      expect((await open()).page.innerHTML).toBe("");
      await cleanup();
    }
  });

  it("says that it is loading, and offers another try after a fault", async () => {
    const server = pretendStory();
    server.post();
    let go = () => {};
    server.next = [new Promise<void>((done) => { go = done; })];
    await mount(<WinePanel wineId={barolo} editionId={null} accountId={ana} />);
    expect(document.querySelector('[role="status"]')!.textContent).toBe("Loading the story…");
    await act(async () => { go(); });
    await settle();
    expect(entries()).toHaveLength(1);
    await cleanup();
    server.next = [new Response("<html>", { status: 502 })];
    await open();
    await click(button("Try again")!);
    await settle();
    expect(entries()).toHaveLength(1);
  });
});
