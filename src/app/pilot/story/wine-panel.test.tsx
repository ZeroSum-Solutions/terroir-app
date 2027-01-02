import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { STORY_PAGE } from "@/domains/pilot/story/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, mount } from "@/test/render";

import { ana, askedToLeave, barolo, bo, button, focusAround, heldBack, loseFocus, member, openPanel as open, otherField, press, pretendStory, settle, uuid, watched, y2015, y2016 } from "./story.test-helper";
import { WinePanel } from "./wine-panel";

afterEach(async () => { await cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); otherField().remove(); });

const entries = () => [...document.querySelectorAll("li")];
const reports = () => document.querySelectorAll('button[aria-label^="Report"]');

describe("the story on a wine page", () => {
  it("shows the date, the kind and the source of every entry, from new to old", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-26T12:00:00Z"));
    const server = pretendStory();
    server.statement("1998-03");
    server.statement(null);
    server.review();
    server.post(ana, { audience: "only_me" });
    server.lesson();
    server.tasting();
    await open();
    const seen = entries().map((entry) => entry.textContent);
    const expected = [
      ["2027", "Rome time Coming tasting", "Invented Club", "Six from one hill"], ["2026", "Lesson", "Terroir", "Why it takes time"],
      ["2026", "Post", "Ana Invented", "Only you can see this"], ["2026", "Review, vintage 2015", "Bo Invented", "4.5 out of 5 stars", "Tar and roses."],
      ["1998", "Wine record, vintage 2016", "Invented Journal", "From its source, not checked", "Rated 4.1"], ["Date unknown", "Invented Journal"],
    ];
    expect(seen).toHaveLength(expected.length);
    expected.forEach((words, index) => { for (const word of words) expect(seen[index]).toContain(word); });
  });

  it("no longer calls a tasting coming once it starts while the page is open", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: Date.parse("2027-01-10T17:59:30Z") });
    const server = pretendStory();
    server.tasting();
    await open();
    const isComing = () => entries()[0].textContent!.includes("Coming tasting");
    expect(isComing()).toBe(true);
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect([isComing(), entries()[0].textContent!.includes("Tasting")]).toEqual([false, true]);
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

  it("asks the page before any link of the story leaves it, as a review on it may not be saved yet", async () => {
    const server = pretendStory();
    for (const put of [() => server.post(bo), server.tasting, server.lesson, () => server.statement("1998")]) put();
    await open();
    server.nextSent = [Response.json({ code: "PEOPLE_NOT_JOINED" }, { status: 403 })];
    await press("Watch this wine");
    const links = [...document.querySelectorAll('a[href^="/"]')];
    expect(links.map((link) => link.textContent)).toEqual(["Join", "Invented Club", "Open tasting", "Open lesson", "Bo Invented", "Open post"]);
    expect(await askedToLeave()).toEqual(links.map((link) => link.getAttribute("href")));
  });

  it("offers a report for what others wrote, and never for one's own, a statement or to a visitor", async () => {
    const server = pretendStory();
    for (const put of [() => server.post(bo), () => server.post(ana), () => server.statement("1998"), server.review, server.tasting, server.lesson]) put();
    await open();
    const names = [...reports()].map((one) => one.getAttribute("aria-label")).sort();
    expect(names).toEqual(["Report this lesson", "Report this post", "Report this review", "Report this tasting"]);
    await cleanup();
    server.signedIn = null;
    await open(null);
    expect([entries().length, reports().length]).toEqual([6, 0]);
  });

  it("says when a review comes from the wine's own producer or was edited, and shows a post's photo", async () => {
    const server = pretendStory();
    server.review({ shows: { kind: "wine_review", halfStars: 10, text: null, editedAt: "2026-12-26T12:00:00.000000Z", byProducer: true } });
    server.post(bo, { shows: { kind: "post", text: null, photo: { mediaId: uuid(70), description: "Full crates", width: 800, height: 600 } } });
    await open();
    expect(entries()[1].textContent).toContain("works or worked for the producer, edited");
    expect(entries()[0].querySelector("img")!.alt).toBe("Full crates");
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
    const posts = Array.from({ length: STORY_PAGE + 2 }, () => server.post());
    await open();
    expect(entries()).toHaveLength(STORY_PAGE);
    // It comes again further down, and still stands there once.
    posts.at(-1)!.date = "1990";
    button("Show older entries")!.focus();
    await press("Show older entries");
    expect(entries()).toHaveLength(STORY_PAGE + 2);
    expect(document.activeElement).toBe(entries()[STORY_PAGE]);
    expect(button("Show older entries")).toBeUndefined();
  });

  it("keeps what was read when the older entries fail, and reads them on another try", async () => {
    const server = pretendStory();
    for (let n = 0; n < STORY_PAGE + 1; n += 1) server.post();
    await open();
    server.next = ["lost", "lost"];
    button("Show older entries")!.focus();
    const focused = vi.spyOn(HTMLElement.prototype, "focus");
    await press("Show older entries");
    expect(entries()).toHaveLength(STORY_PAGE);
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("couldn’t load");
    // Who read on meanwhile stays where they are.
    expect([document.activeElement, focused.mock.lastCall]).toEqual([button("Try again"), [{ preventScroll: true }]]);
    await press("Try again");
    expect(document.activeElement).toBe(button("Try again"));
    await press("Try again");
    expect([entries().length, document.activeElement]).toEqual([STORY_PAGE + 1, entries()[STORY_PAGE]]);
  });

  it("goes on at the last entry when the older ones went meanwhile", async () => {
    const server = await watched((s) => { for (let n = 0; n < STORY_PAGE + 1; n += 1) s.post(); });
    await open();
    await press("Only new");
    server.story.items[0].deleted = true;
    button("Show older entries")!.focus();
    await press("Show older entries");
    expect([entries().length, button("Show older entries"), document.activeElement]).toEqual([STORY_PAGE, undefined, entries()[STORY_PAGE - 1]]);
  });

  it("goes on at the older entries unless the reader is somewhere else by then", async () => {
    const server = pretendStory();
    for (let n = 0; n < 3 * STORY_PAGE + 1; n += 1) server.post();
    await open();
    for (const [n, go] of [loseFocus, () => otherField().focus(), focusAround].entries()) {
      const late = heldBack();
      server.next = [late.held];
      button("Show older entries")!.focus();
      await press("Show older entries");
      go();
      await late.go();
      expect(document.activeElement).toBe(n === 1 ? otherField() : entries()[(n + 1) * STORY_PAGE]);
    }
  });

  it("shows nothing of one vintage under another, and says when that has nothing", async () => {
    const server = pretendStory();
    server.review();
    const { choose } = await open(ana, y2015);
    expect(entries()).toHaveLength(1);
    const late = heldBack();
    server.next = [late.held];
    await choose(y2016);
    expect([entries().length, document.querySelector("section")!.textContent]).toEqual([0, expect.stringContaining("Loading the story…")]);
    await late.go();
    expect(document.body.textContent).toContain("There is nothing to read about this vintage yet. Choose All");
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
    await press("Show older entries");
    expect(entries()).toHaveLength(0);
    await press("Try again");
    expect([entries().length, rechecks.mock.calls.length]).toEqual([0, 1]);
    window.removeEventListener("terroir:session-changed", rechecks);
  });

  it("shows nothing while the page itself asks about age, or while this part isn't there", async () => {
    const server = pretendStory();
    for (const [status, code] of [[403, "age_needed"], [403, "PEOPLE_AGE_NEEDED"], [503, "not_ready"], [404, "STORY_NOT_FOUND"]] as const) {
      const refusal = () => Response.json({ code }, { status });
      server.next = [refusal(), refusal()];
      expect((await open()).page.innerHTML).toBe("");
      await cleanup();
    }
  });

  it.each([["PEOPLE_AGE_NEEDED", 403, "age"], ["not_ready", 503, "not ready"], ["STORY_NOT_FOUND", 404, "We can't find that wine."], ["age_needed", 403, "Reload the page to answer."]])("says why a press brought nothing once the story was on the page: %s", async (code, status, words) => {
    // The server asks only a visitor for an age in this way.
    const reader = code === "age_needed" ? null : ana, server = pretendStory(reader);
    for (let n = 0; n <= STORY_PAGE; n += 1) server.post();
    await open(reader);
    server.next = [Response.json({ code }, { status })];
    button("Show older entries")!.focus();
    const focused = vi.spyOn(HTMLElement.prototype, "focus");
    await press("Show older entries");
    expect([document.querySelector("h2")?.textContent, entries().length]).toEqual(["Story", 0]);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(words);
    expect(document.querySelector('[role="alert"] a')?.getAttribute("href")).toBe(code === "PEOPLE_AGE_NEEDED" ? "/pilot/people/me" : undefined);
    // The entries above it are gone, so the page comes to where the words are.
    expect([document.activeElement, focused.mock.lastCall]).toEqual([button("Try again"), [{ preventScroll: false }]]);
    await press("Try again");
    expect([entries().length, document.querySelector('[role="alert"]')]).toEqual([STORY_PAGE + 1, null]);
  });

  it.each([[ana, 1], [null, 0]])("asks who is here when the server asks for an age as it does a visitor, unless it is one: %s", async (accountId, times) => {
    const server = pretendStory(accountId);
    server.post();
    const rechecks = vi.fn();
    window.addEventListener("terroir:session-changed", rechecks);
    const refusal = () => Response.json({ code: "age_needed" }, { status: 403 });
    server.next = [refusal(), refusal()];
    const { page } = await open(accountId);
    expect([page.innerHTML, rechecks.mock.calls.length]).toEqual(["", times]);
    window.removeEventListener("terroir:session-changed", rechecks);
  });

  it("reads the story again as far down as it was open when the reader comes back to the tab, but not what is only new", async () => {
    const server = await watched(...Array.from({ length: STORY_PAGE + 1 }, () => (s: ReturnType<typeof pretendStory>) => { s.post(); }));
    const back = async () => { await act(async () => { requestPilotVisibilityCheck(); }); await settle(); };
    await open();
    await press("Show older entries");
    server.post();
    await back();
    expect(entries()).toHaveLength(STORY_PAGE + 2);
    await press("Only new");
    const before = server.reads.length;
    await back();
    expect(server.reads).toHaveLength(before);
    // A fault takes nothing away.
    await press("Only new");
    const shown = entries().length;
    server.next = ["lost"];
    await back();
    expect([entries().length, button("Try again") !== undefined]).toEqual([shown, true]);
  });

  it("says that it is loading, and offers another try after a fault", async () => {
    const server = pretendStory();
    server.post();
    const late = heldBack();
    server.next = [late.held];
    await mount(<WinePanel wineId={barolo} editionId={null} accountId={ana} />);
    expect(document.querySelector('[role="status"]')!.textContent).toBe("Loading the story…");
    await late.go();
    expect(entries()).toHaveLength(1);
    await cleanup();
    server.next = [new Response("<html>", { status: 502 })];
    await open();
    button("Try again")!.focus();
    await press("Try again");
    expect([entries().length, document.activeElement]).toEqual([1, document.querySelector("h2")]);
  });
});
