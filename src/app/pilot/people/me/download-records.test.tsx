import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PAGE_LIMIT } from "@/domains/pilot/people/port";
import { cleanup, click, mount } from "@/test/render";
import { as, backToTab, button, follow, installPeopleServer, later, member, said, server, sessionChanged, visible, yes } from "../people.test-helper";
import { FAILED, STARTED } from "./download-records";
import { consent, dropFocus, offline } from "./me.test-helper";
import MyProfilePage from "./page";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

installPeopleServer();
/** What the browser was asked to save, and which files it still holds. */
let files: { name: string; blob: Blob }[], kept: Map<string, Blob>;
beforeEach(() => {
  [files, kept] = [[], new Map()];
  let made = 0;
  vi.stubGlobal("URL", Object.assign(class extends URL {}, {
    createObjectURL: (blob: Blob) => { const url = `blob:test/${made += 1}`; kept.set(url, blob); return url; },
    revokeObjectURL: (url: string) => { kept.delete(url); },
  }));
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    files = [...files, { name: this.download, blob: kept.get(this.href)! }];
  });
});
afterEach(async () => { await cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const NAME = "Download my data", BUSY = "Getting your data…";
async function open(account?: string) {
  const ada = account ? null : await member("ada", "Ada Example");
  server.account = account ?? ada!.account;
  return { ada: ada!, page: await mount(<MyProfilePage />) };
}
/** Many reads, one after the other, so this waits for the button to come back. */
async function download(page: Element) {
  await click(button(page, NAME));
  await act(async () => { await vi.waitFor(() => expect(button(page, BUSY)).toBeUndefined()); });
}
const text = (blob: Blob) => new Promise<string>((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.readAsText(blob);
});
const contents = async () => JSON.parse(await text(files.at(-1)!.blob)) as Record<string, unknown>;
/** Answers `reply` for reads of this view, and the server's own answer for the others. */
const spoil = (view: string, reply: (answer: Record<string, unknown>) => Promise<Response>) => {
  server.onRead = async (real) => { const answer = await real(), body = await answer.clone().json() as Record<string, unknown>; return body.view === view ? reply(body) : answer; };
};

describe("a copy of one's own data", () => {
  it("holds the records and every list to its last page, and says that the download has started", async () => {
    const { ada, page } = await open();
    for (let index = 0; index <= PAGE_LIMIT; index += 1) {
      const guest = await member(`guest_${index}`, `Guest ${index}`, "everyone");
      await follow(guest, ada); await yes(ada, guest); await follow(ada, guest);
    }
    await follow(await member("waiting", "Still Waiting"), ada);
    await as(ada.account, { kind: "set_consent", consent: { ...consent, agreed: false } });
    await download(page);
    const mine = await contents();
    expect(files[0].name).toMatch(/^terroir-my-data-\d{4}-\d\d-\d\d\.json$/u);
    expect(mine).toMatchObject({
      accountId: ada.account, joined: true, profile: { handle: "ada", displayName: "Ada Example" }, agreement: "withdrawn", closedProfiles: [],
      ageConfirmations: [{ country: "ES" }], consents: [{ agreed: true }, { agreed: false }], requests: [{ person: { handle: "waiting" } }],
    });
    for (const list of ["followers", "following"]) {
      const handles = (mine[list] as { person: { handle: string } }[]).map(({ person }) => person.handle);
      expect([handles.length, new Set(handles).size], list).toEqual([PAGE_LIMIT + 1, PAGE_LIMIT + 1]);
    }
    expect([said(page), button(page, NAME).disabled]).toEqual([[STARTED], false]);
  });

  it("names nobody in the file's name, and says what is not in the file", async () => {
    const { page } = await open();
    await download(page);
    expect(files[0].name).not.toMatch(/ada/iu);
    expect(visible(page)).toContain("One file with your profile, your followers, who you follow and who asked to follow you. It has what you wrote: posts, comments, messages, reviews with their earlier versions, prices, notes from club tastings, your listings, and what you asked sellers with your latest offer. It also has the wines you watch, your age answers");
    expect(visible(page)).toContain("It doesn't hold your email address, your bottles, requests you sent that still wait, or anything else you did here, such as your photos and clubs. If you can't see a part of something now, such as words a moderator hid in a listing, the file names it as left out.");
    const { workspaceId } = await contents();
    expect([...page.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toContain(`/pilot/collection?tenantId=${workspaceId}`);
  });

  it("is there also for someone who closed their profile, with what is kept of it", async () => {
    const { account } = await member("ada", "Ada Example");
    await as(account, { kind: "delete_account", currentPassword: "an invented password" });
    const { page } = await open(account);
    expect(visible(page)).toContain("You don't have a profile");
    expect(visible(page)).toContain("One file with messages you sent, your age answers with your country, each time you agreed to the member terms or took that back, and the handle of each profile you closed.It doesn't hold your email address, your bottles, or anything else you did here, such as posts, comments, reviews, photos and notes from club tastings. If you wrote such notes, join again to copy or delete them.");
    await download(page);
    expect(await contents()).toMatchObject({ joined: false, closedProfiles: [{ handle: "ada" }], consents: [{ agreed: true }] });
    expect(await contents()).not.toHaveProperty("followers");
    expect(page.querySelector('a[href^="/pilot/collection"]')).toBeNull();
  });

  it("makes one file however often it is pressed, and lets it go after a minute", async () => {
    const { page } = await open();
    const slow = later();
    server.onRead = async (reply) => { await slow.wait; return reply(); };
    const pressed = button(page, NAME);
    await act(async () => { pressed.click(); pressed.click(); });
    expect(button(page, BUSY).disabled).toBe(true);
    const timers = vi.spyOn(globalThis, "setTimeout");
    await slow.release();
    await act(async () => { await vi.waitFor(() => expect(button(page, BUSY)).toBeUndefined()); });
    expect([files.length, kept.size]).toEqual([1, 1]);
    const [letGo] = timers.mock.calls.find(([, ms]) => ms === 60_000)!;
    (letGo as () => void)();
    expect(kept.size).toBe(0);
  });
});

describe("what they wrote to others", () => {
  const at = "2026-12-30T10:00:00.000000Z", next = "page-two", [wineId, editionId, bottleId] = [1, 2, 3].map(() => crypto.randomUUID());
  const wine = { wineId, editionId, producer: "Clos Exemple", name: "Les Terrasses", vintage: 2019, style: "red" }, price = { amountMinor: "18000", currency: "EUR" };
  const message = (text: string) => ({ messageId: crypto.randomUUID(), chatId: crypto.randomUUID(), at, text, wine: null, photoIds: [] });
  const card = { sizeMl: 750, price, wine, seller: { state: "former" }, state: "open", listedAt: at, expiresAt: at, bottleGone: false };
  const listing = (hidden = false) => ({ ...card, listingId: crypto.randomUUID(), own: { bottleId, hidden, outcome: null, enquiries: 0, waitingOffers: 0, acceptedOfferId: null } });
  const [shown, hidden, first, second] = [listing(), { ...listing(true), wine: null }, message("Hello Bo"), message("Is it still there?")];
  const offer = { offerId: crypto.randomUUID(), price, state: "waiting", madeAt: at, settledAt: null, wineChanged: false };
  const asked = {
    enquiryId: crypto.randomUUID(), listingId: crypto.randomUUID(), side: "buying", hidden: false, words: "May I come and see it?", askedAt: at, chatId: null, offer,
    listing: { ...card, listingId: crypto.randomUUID(), seller: { state: "member", memberId: crypto.randomUUID(), handle: "sol", displayName: "Sol Example" } }, buyer: { state: "former" },
  };
  // Its wine's page is hidden, and the listing opens.
  const unnamed = { ...asked, enquiryId: crypto.randomUUID(), listing: { ...asked.listing, wine: null } };
  const unseen = { ...asked, enquiryId: crypto.randomUUID(), hidden: true, words: null, offer: null, listing: null };
  const [postId, commentId, mediaId, reviewId, noteId, eventId, pageId] = Array.from({ length: 7 }, () => crypto.randomUUID());
  const post = { kind: "post", postId, asPage: null, audience: "everyone", text: "Opened tonight.", photos: [{ mediaId, description: "A glass" }], wines: [{ wineId, editionId }], at, changedAt: null, hidden: false };
  const feed = [
    [post, { kind: "comment", commentId, postId, replyTo: null, text: "Still young.", at, hidden: true }],
    [{ ...post, postId: pageId, asPage: pageId, photos: [], wines: [] }, { kind: "like", item: { kind: "post", id: postId }, at }, { kind: "follow", target: { kind: "wine_page", id: wineId }, at }],
  ];
  const about = { wineId, editionId, wine, hidden: false }, review = { kind: "review", reviewId, ...about, halfStars: 9, text: "Better with air.", audience: "only_me", writtenAt: at, changedAt: at, current: true };
  const other = { ...review, reviewId: crypto.randomUUID(), wine: null, hidden: true, text: null, changedAt: null, current: false }, earlier = { kind: "earlier_version", reviewId, halfStars: 6, text: "Closed.", at };
  const seen = { kind: "price", priceId: crypto.randomUUID(), ...about, price, shop: "Bodega Ejemplo", seenOn: "2026-12-29", addedAt: at };
  // The earlier version is on the page after its review.
  const reviews = [[other, review], [earlier, seen, { ...seen, wine: null, hidden: true }]];
  const time = { startsAt: at, startsLocal: "2026-12-30T11:00", timeZone: "Europe/Madrid", endsAt: at, endsLocal: "2026-12-30T12:00" };
  const note = { noteId, eventId, pourId: crypto.randomUUID(), title: "Six from one hill", time, wine, words: "Plums", halfStars: 7, writtenAt: at }, covered = { ...note, title: null, wine: null, halfStars: null };
  /** Two pages of each list. Another cursor than the one it gave answers nothing. */
  const answer = (query: URLSearchParams, lane: string): object => {
    const view = query.get("view"), after = query.get("after"), cursor = `${lane}-${view}-${next}`;
    const pages = ([one, two]: object[][]) => ({ rows: after === null ? one : after === cursor ? two : [], next: after === null ? cursor : null });
    const page = (one: object, two: object) => pages([[one], [two]]);
    if (lane === "feed") return { body: pages(feed) };
    if (lane === "reviews") return { body: pages(reviews) };
    switch (view) {
      case "records": { const { rows, next: more } = page(first, second); return { messages: rows, next: more }; }
      case "my_notes": return { body: page(note, covered) };
      case "mine": return { body: page(shown, hidden) };
      case "enquiries": return { body: query.get("side") === "buying" ? pages([[asked, unnamed], [unseen]]) : page({}, {}) };
      default: return { body: { ...shown, listingId: query.get("id"), listingVersion: 1, note: "Kept lying down.", history: [], own: { ...shown.own, historyIds: [] }, enquiryId: null } };
    }
  };

  it("is in the file to its last page, without the name of anybody else", async () => {
    const { page } = await open();
    server.lane = answer;
    await download(page);
    expect(await contents()).toMatchObject({
      messages: [first, second],
      enquiries: [{ wine, words: "May I come and see it?", latestOffer: offer, leftOut: [] }, { enquiryId: unnamed.enquiryId, leftOut: ["wine"] }, { enquiryId: unseen.enquiryId, latestOffer: null, leftOut: ["wine", "words"] }],
      listings: [{ listingId: shown.listingId, bottleId, price, note: "Kept lying down.", hiddenByModerator: false, leftOut: [] }, { listingId: hidden.listingId, hiddenByModerator: true, leftOut: ["wine", "note", "history"] }],
    });
    expect(await text(files[0].blob)).not.toMatch(/sol|former/iu);
    expect(said(page)).toEqual([STARTED]);
  });

  it("has posts, comments, likes and what they follow, each with its own words", async () => {
    const { page } = await open();
    server.lane = answer;
    await download(page);
    const { posts, comments, likes, followedPages } = await contents();
    const held = { postId, forProducerPage: null, audience: "everyone", text: "Opened tonight.", photos: [{ mediaId, description: "A glass" }], wines: [{ wineId, editionId }], postedAt: at, changedAt: null, hiddenByModerator: false };
    expect({ posts, comments, likes, followedPages }).toEqual({
      posts: [held, { ...held, postId: pageId, forProducerPage: pageId, photos: [], wines: [] }],
      comments: [{ commentId, postId, replyTo: null, text: "Still young.", writtenAt: at, hiddenByModerator: true }],
      likes: [{ kind: "post", id: postId, likedAt: at }], followedPages: [{ kind: "wine_page", id: wineId, since: at }],
    });
  });

  it("has reviews in stars with what each said before, prices, and notes from tastings", async () => {
    const { page } = await open();
    server.lane = answer;
    await download(page);
    const { reviews: written, prices, tastingNotes } = await contents();
    const mine = { reviewId, wineId, editionId, wine, stars: 4.5, text: "Better with air.", audience: "only_me", writtenAt: at, changedAt: at, hiddenByModerator: false, replacedByLaterReview: false, leftOut: [] };
    const bought = { priceId: seen.priceId, wineId, editionId, wine, price, shop: "Bodega Ejemplo", seenOn: "2026-12-29", addedAt: at, hiddenByModerator: false, leftOut: [] };
    const noted = { noteId, eventId, pourId: note.pourId, tasting: "Six from one hill", time, wine, stars: 3.5, words: "Plums", writtenAt: at, leftOut: [] };
    expect({ written, prices, tastingNotes }).toEqual({
      written: [
        { ...mine, reviewId: other.reviewId, wine: null, text: null, changedAt: null, hiddenByModerator: true, replacedByLaterReview: true, earlierVersions: [], leftOut: ["wine"] },
        { ...mine, earlierVersions: [{ stars: 3, text: "Closed.", writtenAt: at }] },
      ],
      prices: [bought, { ...bought, wine: null, hiddenByModerator: true, leftOut: ["wine"] }],
      tastingNotes: [noted, { ...noted, tasting: null, wine: null, stars: null, leftOut: ["tasting", "wine"] }],
    });
  });

  it("holds the messages of a profile that is closed, and asks for nothing else then", async () => {
    const { page } = await open(await server.world.addAccount());
    server.lane = answer;
    await download(page);
    expect(await contents()).toMatchObject({ joined: false, messages: [first, second] });
    expect(vi.mocked(fetch).mock.calls.some(([url]) => /pilot\/(market|feed|reviews|clubs)/.test(String(url)))).toBe(false);
  });

  const READS = ["inbox records", "market mine", "market listing", "market enquiries", "feed records", "reviews records", "clubs/events my_notes"];
  const nameOf = (query: URLSearchParams, lane: string) => `${lane} ${query.get("view")}`;
  it.each(READS)("asks no further for someone who signs out while %s is read", async (read) => {
    const { page } = await open(), slow = later();
    let asked = "", isThere = false;
    server.lane = (query, lane) => { asked = nameOf(query, lane); return answer(query, lane); };
    server.onRead = async (reply) => {
      const given = await reply();
      if (asked === read) { isThere = true; await slow.wait; }
      return given;
    };
    const asks = () => vi.mocked(fetch).mock.calls.filter(([url]) => /pilot\/(inbox|market|feed|reviews|clubs)/.test(String(url))).length;
    await click(button(page, NAME));
    await act(async () => { await vi.waitFor(() => expect(isThere).toBe(true)); });
    server.account = null;
    await sessionChanged();
    const before = asks();
    await slow.release();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect([asks() - before, files, visible(page).includes("You're signed out")]).toEqual([0, [], true]);
  });

  it("stops when a page leads back to itself", async () => {
    const { page } = await open();
    server.lane = (query, lane) => lane === "inbox" ? { messages: [first], next } : answer(query, lane);
    await download(page);
    expect([files, said(page)]).toEqual([[], [FAILED]]);
  });

  it.each(READS)("makes no file when %s can't be read, or is about someone else", async (read) => {
    const { page } = await open();
    for (const spoiled of [{ accountId: crypto.randomUUID() }, { view: "other" }]) {
      server.lane = (query, lane) => ({ ...answer(query, lane), ...(nameOf(query, lane) === read ? spoiled : {}) });
      await download(page);
      expect([files, said(page)]).toEqual([[], [FAILED]]);
    }
  });
});

describe("while something changes", () => {
  it("reads once for two presses, and no further for someone who has signed out", async () => {
    const { page } = await open(), list = later();
    const reads = () => vi.mocked(fetch).mock.calls.filter(([url]) => /view=(records|requests|followers|following)/.test(String(url))).length;
    spoil("records", async (body) => { await list.wait; return Response.json(body); });
    await act(async () => { const pressed = button(page, NAME); pressed.click(); pressed.click(); });
    expect(reads()).toBe(1);
    server.account = null;
    await sessionChanged();
    await list.release();
    expect([reads(), files, said(page)]).toEqual([1, [], []]);
  });

  it("makes no file for someone else either when there was no profile", async () => {
    const { page } = await open(await server.world.addAccount());
    const records = later(), who = later();
    spoil("records", async (body) => { await records.wait; return Response.json(body); });
    await click(button(page, NAME));
    server.account = (await member("bea", "Bea Example")).account;
    server.onRead = async (reply) => { await who.wait; return reply(); };
    await backToTab();
    await records.release();
    expect(files).toEqual([]);
    await who.release();
    expect([files, visible(page).includes("@bea")]).toEqual([[], true]);
  });

  it("never loses someone whose request is answered on another device between two lists", async () => {
    const { ada, page } = await open(), bo = await member("bo_example", "Bo Example");
    await follow(bo, ada);
    let lists = 0;
    server.onRead = async (reply) => {
      const answer = await reply();
      if ("people" in await answer.clone().json() && (lists += 1) === 1) await yes(ada, bo);
      return answer;
    };
    await download(page);
    const { requests, followers } = await contents() as Record<string, { person: { handle: string } }[]>;
    expect([...requests, ...followers].map(({ person }) => person.handle)).toContain("bo_example");
  });

  it("makes no file while it is not known who is here, and none for someone else", async () => {
    const { page } = await open(), bea = await member("bea", "Bea Example");
    const list = later(), who = later();
    spoil("following", async (body) => { await list.wait; return Response.json(body); });
    await click(button(page, NAME));
    // Bea signs in on another tab and comes to this one.
    server.account = bea.account;
    server.onRead = async (reply) => { await who.wait; return reply(); };
    await backToTab();
    await list.release();
    expect([files, visible(page).includes("Checking your account")]).toEqual([[], true]);
    await who.release();
    expect([files, visible(page).includes("@bea"), said(page), button(page, NAME).disabled]).toEqual([[], true, [], false]);
  });

  it("makes it once the same person is confirmed, and only once", async () => {
    const { page } = await open();
    const list = later(), who = later();
    spoil("following", async (body) => { await list.wait; return Response.json(body); });
    await click(button(page, NAME));
    server.onRead = async (reply) => { await who.wait; return reply(); };
    await backToTab();
    await list.release();
    expect(files).toEqual([]);
    await who.release();
    expect([files.length, said(page)]).toEqual([1, [STARTED]]);
    act(() => (document.activeElement as HTMLElement).blur());
    await backToTab();
    expect([files.length, said(page), document.activeElement]).toEqual([1, [STARTED], document.body]);
  });

  it("gives the button the focus back, and leaves it alone when the person went on", async () => {
    const { page } = await open();
    for (const went of [false, true]) {
      const slow = later();
      server.onRead = async (reply) => { await slow.wait; return reply(); };
      act(() => button(page, NAME).focus());
      await click(button(page, NAME));
      const other = page.querySelector<HTMLElement>("[name=displayName]")!;
      act(() => { if (went) other.focus(); else dropFocus(); });
      await slow.release();
      await act(async () => { await vi.waitFor(() => expect(button(page, BUSY)).toBeUndefined()); });
      expect(document.activeElement).toBe(went ? other : button(page, NAME));
    }
  });
});

describe("no file at all", () => {
  it.each(["records", "followers", "following", "requests"])("when the %s can't be read, and one once they can", async (view) => {
    const { page } = await open();
    spoil(view, offline);
    await download(page);
    expect([files, said(page), button(page, NAME).disabled]).toEqual([[], [FAILED], false]);
    const slow = later();
    server.onRead = async (reply) => { await slow.wait; return reply(); };
    await click(button(page, NAME));
    expect(said(page)).toEqual([]);
    await slow.release();
    await act(async () => { await vi.waitFor(() => expect(button(page, BUSY)).toBeUndefined()); });
    expect([files.length, said(page)]).toEqual([1, [STARTED]]);
  });

  it.each(["records", "requests"])("when the %s are about someone else", async (view) => {
    const { page } = await open();
    const { account } = await member("bea", "Bea Example");
    spoil(view, async (body) => Response.json(view === "records" ? { ...body, membership: { ...body.membership as object, accountId: account } } : { ...body, accountId: account }));
    const asked = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("view=me")).length, before = asked();
    // The page asks who is here, once. That changes nothing, so it says that there is no file.
    for (let press = 0; press < 2; press += 1) {
      await download(page);
      expect([files, said(page), asked() - before]).toEqual([[], [FAILED], 1]);
    }
  });

  it("when the second page of a list is missing", async () => {
    const { ada, page } = await open();
    for (let index = 0; index <= PAGE_LIMIT; index += 1) await follow(await member(`guest_${index}`, `Guest ${index}`), ada);
    let pages = 0;
    spoil("requests", async (body) => (pages += 1) === 1 ? Response.json(body) : offline());
    await download(page);
    expect([pages, files, said(page)]).toEqual([2, [], [FAILED]]);
  });

  it("when this part isn't built, and doesn't offer another try for it", async () => {
    const { page } = await open();
    const message = "This part of Terroir isn't ready yet.";
    spoil("records", async () => Response.json({ code: "not_ready", message }, { status: 503 }));
    await download(page);
    expect([files, said(page)]).toEqual([[], [message]]);
  });

  it("when someone signs in or out meanwhile. A return to the tab stops nothing", async () => {
    const { page } = await open();
    for (const change of [backToTab, sessionChanged]) {
      const slow = later();
      spoil("records", async (body) => { await slow.wait; return Response.json(body); });
      await click(button(page, NAME));
      await change();
      await slow.release();
      await act(async () => { await vi.waitFor(() => expect(button(page, NAME)?.disabled).toBe(false)); });
      expect([files.length, said(page)]).toEqual([1, change === backToTab ? [STARTED] : []]);
    }
    expect(kept.size).toBe(0);
  });

  it("when the sign-in ended: the page says so in place of the button", async () => {
    const { page } = await open();
    server.account = null;
    await download(page);
    expect([files, visible(page).includes("You're signed out")]).toEqual([[], true]);
  });
});
