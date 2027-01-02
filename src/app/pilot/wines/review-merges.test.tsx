import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { cleanup, click, mount } from "@/test/render";
import WinesPage from "./page";
import { ADA, backToTab, BEN, button, installWinesServer, later, PAGE, pair, refusal, server, uuid, visible, whole } from "./wines.test-helper";

vi.mock("next/link", () => ({ default: ({ children, scroll: _, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/image", () => ({ default: () => createElement("img", { alt: "" }) }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("../shell/wine-panels", () => ({ WinePanels: () => null }));
vi.mock("../safety/report-button", () => ({ ReportButton: () => null }));

installWinesServer();
const clock = vi.spyOn(performance, "now");
beforeEach(() => {
  let now = 0;
  clock.mockImplementation(() => (now += 1000));
  Object.assign(server, { account: ADA, moderators: [ADA], pairs: [pair(1), pair(2)] });
});
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); });

const open = async () => mount(await WinesPage({ searchParams: Promise.resolve({ review: "merges" }) }));
const rows = (page: Element) => [...page.querySelectorAll('ul[aria-label="Pairs of pages"] > li')].map((li) => li.textContent);
const sheet = () => document.querySelector("dialog");
const decide = (page: Element, n = 1) => click(button(page, `Decide: Clos Exemple, Cuvée ${n * 10}, and Clos Exemple, Cuvée ${n * 10 + 1}`));
const press = (words: string) => click(button(sheet()!, words));
const YES = "Yes, make them one wine", NO = "No, keep both pages";
const offline = () => { throw new TypeError("No connection"); };

describe("the pairs of pages that wait", () => {
  it("are for a moderator alone", async () => {
    server.account = BEN;
    const page = await open();
    expect(visible(page)).toContain(SAFETY_REFUSALS.SAFETY_NOT_MODERATOR.message);
    expect(rows(page)).toEqual([]);
    expect(button(page, "Try again")).toBeUndefined();
    server.moderators = [BEN];
    await backToTab();
    expect(rows(page)).toHaveLength(2);
    await cleanup();
    server.account = null;
    expect(visible(await open())).toContain("You’re signed out");
  });

  it("say what each page is, and where both are", async () => {
    server.pairs = [pair(1, { stays: { ...pair(1).stays, checked: true, style: null, country: null, region: null, years: null } })];
    const page = await open();
    expect(rows(page)[0]).toMatch(/This page would goCuvée 10Clos ExempleRed, Gard, FranceVintages 2018 to 2020\. Not checked yet\..*This page would stayCuvée 11Clos ExempleNo style or place givenNo year given\. A moderator checked it\./u);
    expect([...page.querySelectorAll("li a")].map((link) => link.getAttribute("href"))).toEqual([`/pilot/wines?id=${uuid(10)}`, `/pilot/wines?id=${uuid(11)}`]);
  });

  it("say so when there is none, and come part by part", async () => {
    server.pairs = [];
    expect(visible(await open())).toContain("No pair waits for you.");
    await cleanup();
    Object.assign(server, { limit: 2, pairs: [pair(1), pair(2), pair(3)] });
    const page = await open();
    expect(rows(page)).toHaveLength(2);
    await click(button(page, "Show more"));
    expect(rows(page)).toHaveLength(3);
    expect(document.activeElement!.textContent).toContain("Cuvée 30");
    expect(button(page, "Show more")).toBeUndefined();
  });

  it("can be asked for again after no answer, and stay when a later part gets none", async () => {
    server.onRead = async () => offline();
    const page = await open();
    expect(rows(page)).toEqual([]);
    server.onRead = async (reply) => reply();
    server.limit = 1;
    await click(button(page, "Try again"));
    expect(rows(page)).toHaveLength(1);
    server.onRead = async () => offline();
    await click(button(page, "Show more"));
    expect(rows(page)).toHaveLength(1);
    server.onRead = async (reply) => reply();
    await click(button(page, "Try again"));
    expect(rows(page)).toHaveLength(2);
  });

  it("start at the top again, once, when a later part is refused", async () => {
    Object.assign(server, { limit: 1, onRead: async (reply: () => Response, { cursor }: { cursor?: string }) => cursor ? refusal("WINES_REQUEST_INVALID") : reply() });
    const page = await open();
    const before = server.reads.length;
    await click(button(page, "Show more"));
    expect(server.reads.slice(before).map((query) => "cursor" in query)).toEqual([true, false]);
    expect([rows(page).length, page.querySelector('[role="alert"]')]).toEqual([1, null]);
  });
});

describe("the question whether two pages are one wine", () => {
  it("says what a yes does before anything is sent", async () => {
    const { goes, stays } = pair(1);
    server.pairs = [pair(1, { stays: { ...stays, region: null, years: { first: 2018, last: 2019 } } }), pair(2)];
    server.pages = [whole(goes, { vintages: PAGE.vintages, facts: [...whole(goes).facts, ...PAGE.facts.slice(2)] })];
    const page = await open();
    await decide(page);
    const words = sheet()!.textContent;
    for (const said of [
      "This page goesCuvée 10", "This page staysCuvée 11", "Clos Exemple, Cuvée 10 goes. Nobody can see what it says any more. Only this page says: region Gard and grapes Syrah, Grenache. That is lost.",
      "Clos Exemple, Cuvée 11 stays, with its own names and facts. It gets the vintages that it lacks: 2020 and non-vintage.",
      "Old links, and the bottles, reviews and posts of the page that goes, lead to the page that stays. If somebody reviewed the same vintage on both pages, or both wines as a whole, only their later review shows.",
      "a search for names that only the page that goes has can miss the wine", "Nobody can undo a yes.",
    ]) expect(words).toContain(said);
    for (const not of ["check is lost", "page of a producer"]) expect(words).not.toContain(not);
    expect(document.activeElement!.textContent).toBe("Are these one wine?");
    await press("Not now");
    expect(sheet()).toBeNull();
    expect([server.sent, rows(page).length]).toEqual([[], 2]);
  });

  it("goes by what the pages say now, and not by the list", async () => {
    const page = await open(), { goes, stays } = pair(1);
    server.pages = [whole(goes, { checked: true, producer: "Clos Modèle" })];
    await decide(page);
    expect(sheet()!.textContent).toContain("A moderator checked the page that goes, and nobody checked the one that stays. That check is lost.");
    expect(sheet()!.textContent).toContain("So this wine can leave the page of Clos Modèle.");
    expect(sheet()!.textContent).toContain("It gets no new vintage.");
    server.pages = [whole(goes), whole(stays)];
    await backToTab();
    expect(sheet()!.textContent).not.toContain("check is lost");
  });

  it("takes no yes until both pages are read", async () => {
    const page = await open(), gate = later();
    server.onRead = async (_, query) => { await gate.wait; return "id" in query && query.id === uuid(11) ? offline() : Response.json({}); };
    await decide(page);
    const canSay = () => [YES, NO].map((words) => !button(sheet()!, words).disabled);
    expect([canSay(), sheet()!.textContent.includes("Reading both pages…")]).toEqual([[false, true], true]);
    await gate.release();
    expect(canSay()).toEqual([false, true]);
    server.onRead = async (reply) => reply();
    await press("Read both pages again");
    expect([canSay(), sheet()!.textContent.includes("Nobody can undo a yes.")]).toEqual([[true, true], true]);
  });

  it("says nothing of names that both pages have", async () => {
    const { goes, stays } = pair(1);
    server.pairs = [pair(1, { stays: { ...stays, name: goes.name } })];
    await click((await open()).querySelector("li button")!);
    expect(sheet()!.textContent).toContain("The first page goes.");
    expect(sheet()!.textContent).not.toContain("can miss the wine");
    await press(YES);
    expect(document.activeElement!.textContent).toBe("Done. These two pages of Clos Exemple, Cuvée 10 are one now.");
  });

  it("takes a yes, and drops every pair with the page that went", async () => {
    server.pairs = [pair(1), pair(2), pair(3, { stays: pair(1).goes })];
    const page = await open();
    await decide(page);
    await press(YES);
    expect(server.sent).toEqual([{ kind: "decide_merge", mergeId: uuid(1), accept: true }]);
    expect(sheet()).toBeNull();
    expect(document.activeElement!.textContent).toBe("Done. Clos Exemple, Cuvée 10 is part of Clos Exemple, Cuvée 11 now.");
    expect(rows(page)).toEqual([expect.stringContaining("Cuvée 20")]);
    expect(server.pairs).toHaveLength(1);
  });

  it("takes a no for a no", async () => {
    const page = await open();
    await decide(page, 2);
    await press(NO);
    expect(server.sent).toEqual([{ kind: "decide_merge", mergeId: uuid(2), accept: false }]);
    expect(document.activeElement!.textContent).toBe("Clos Exemple, Cuvée 20 and Clos Exemple, Cuvée 21 both stay.");
    expect(rows(page)).toEqual([expect.stringContaining("Cuvée 10")]);
  });

  it("sends one press once, and nothing for the second half of a double tap", async () => {
    const page = await open(), gate = later();
    clock.mockReturnValue(0);
    await decide(page);
    const yes = button(sheet()!, YES);
    yes.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    expect(server.sent).toEqual([]);
    server.onSend = async (reply) => { await gate.wait; return reply(); };
    await click(yes);
    await click(yes);
    await press("Not now");
    expect(sheet()).not.toBeNull();
    await gate.release();
    expect([server.sent.length, sheet()]).toEqual([1, null]);
  });

  it.each(["before the sheet opens", "while it is open"])("drops a pair that was answered elsewhere: %s", async (moment) => {
    const page = await open(), answer = () => { server.pairs = [pair(2)]; };
    if (moment.startsWith("before")) answer();
    await decide(page);
    if (moment.startsWith("while")) { answer(); await press(YES); }
    expect(sheet()!.textContent).toContain("This pair was answered already, or one of its pages is hidden or became part of another.");
    expect(button(sheet()!, YES)).toBeUndefined();
    await press("Close");
    expect(document.activeElement!.textContent).toBe("Clos Exemple, Cuvée 10 and Clos Exemple, Cuvée 11 left the list.");
    expect(rows(page)).toEqual([expect.stringContaining("Cuvée 20")]);
  });

  it("takes an old address of a page for a pair that is over", async () => {
    const page = await open();
    server.pages = [whole(pair(1).stays)];
    server.onRead = async (reply, query) => "id" in query && query.id === uuid(10) ? Response.json({ version: 1, accountId: ADA, view: "wine", body: server.pages[0] }) : reply();
    await decide(page);
    expect(sheet()!.textContent).toContain("Nothing more to decide");
  });

  it("stays open on any other refusal, with the reason", async () => {
    const page = await open();
    await decide(page);
    server.moderators = [];
    await press(YES);
    expect(sheet()!.querySelector('[role="alert"]')!.textContent).toBe(SAFETY_REFUSALS.SAFETY_NOT_MODERATOR.message);
    await press("Not now");
    expect(rows(page)).toHaveLength(2);
  });
});

describe("an answer that never came", () => {
  /** The command arrives, and its answer doesn't. */
  const lose = () => { server.onSend = async (reply) => { reply(); server.onSend = async (next) => next(); return offline(); }; };

  it("lets the same press go again under the same key", async () => {
    await decide(await open());
    lose();
    await press(YES);
    expect(sheet()!.querySelector('[role="alert"]')!.textContent).toContain("we don't know if this was saved");
    server.onSend = async (reply) => { reply(); return refusal("WINES_MERGE_GONE"); };
    await press(YES);
    expect([server.sent.length, new Set(server.keys).size]).toEqual([2, 1]);
  });

  it("has the list read again once the sheet closes", async () => {
    const page = await open();
    await decide(page);
    lose();
    await press(YES);
    expect(rows(page)).toHaveLength(2);
    await press("Not now");
    expect(rows(page)).toEqual([expect.stringContaining("Cuvée 20")]);
    expect(document.activeElement!.textContent).toBe("Clos Exemple, Cuvée 10 and Clos Exemple, Cuvée 11: we don’t know if your answer was saved. If this pair is still in the list, also behind “Show more”, nobody has answered it yet.");
  });

  it("is over when another answer comes too late", async () => {
    await decide(await open());
    lose();
    await press(YES);
    await press(NO);
    expect(new Set(server.keys).size).toBe(2);
    expect(sheet()!.textContent).toContain("This pair was answered already");
  });
});
