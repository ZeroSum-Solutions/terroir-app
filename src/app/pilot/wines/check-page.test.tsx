import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { cleanup, click, mount } from "@/test/render";
import WinesPage from "./page";
import { ADA, backToTab, BEN, button, installWinesServer, NEW, OLD_ID, PAGE, refusal, row, server, uuid, visible, WINE } from "./wines.test-helper";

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
  Object.assign(server, { account: ADA, moderators: [ADA] });
});
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); router.push.mockReset(); router.replace.mockReset(); });

const open = async (asked: Record<string, string> = { id: WINE, check: "yes" }) => mount(await WinesPage({ searchParams: Promise.resolve(asked) }));
const part = (page: Element) => page.querySelector('section[aria-labelledby="check-page"]')!;
const tick = (page: Element, words: string) => click([...part(page).querySelectorAll("label")].find((label) => label.textContent === words)!.querySelector("input")!);
const ticked = (page: Element) => [...part(page).querySelectorAll<HTMLInputElement>("input:checked")].map((box) => box.closest("label")!.textContent);
const RIGHT = "All of this is right", WRONG = "Remove these, the rest is right", AGAIN = "Compare it again";
const focus = () => document.activeElement!.textContent;
const OTHER = { ...PAGE, factsVersion: "b".repeat(64), facts: PAGE.facts.slice(0, 1) };

describe("finding a page to check", () => {
  it("lists the pages, finds one by its words and opens it with the check", async () => {
    server.rows = [row(8), row(9, { name: "Tinto" })];
    const page = await open({ review: "pages" });
    expect(page.querySelectorAll('ul[aria-label="Pages found"] > li')).toHaveLength(2);
    await click(button(page, "This one: Clos Exemple, Tinto"));
    expect(router.push.mock.calls).toEqual([[`/pilot/wines?id=${uuid(9)}&check=yes`]]);
  });

  it("is led to by the pairs of pages, and leads back to them", async () => {
    const link = (page: Element, words: string) => [...page.querySelectorAll("a")].find((a) => a.textContent === words)?.getAttribute("href");
    expect(link(await open({ review: "merges" }), "Check what a page says")).toBe("/pilot/wines?review=pages");
    await cleanup();
    expect(link(await open({ review: "pages" }), "Pairs of pages that wait")).toBe("/pilot/wines?review=merges");
  });
});

describe("a moderator's check of a page", () => {
  it("stands on the page only when they came for it, and for somebody who is signed in", async () => {
    expect(part(await open({ id: WINE }))).toBeNull();
    await cleanup();
    server.account = null;
    const comesBack = async (asked: Record<string, string>) => {
      const page = await open(asked), href = [...page.querySelectorAll("a")].find((a) => a.textContent === "Sign in")!.getAttribute("href")!;
      expect(part(page)).toBeNull();
      await cleanup();
      return new URL(href, "https://app.example").searchParams.get("next");
    };
    // After signing in they go on with the check.
    expect(await comesBack({ id: WINE, check: "yes" })).toBe(`/pilot/wines?id=${WINE}&check=yes`);
    expect(await comesBack({ id: WINE, check: "merged" })).toBe(`/pilot/wines?id=${WINE}&check=merged`);
    expect(await comesBack({ id: WINE })).toBe(`/pilot/wines?id=${WINE}`);
  });

  it("says what it does, and saves that all is right", async () => {
    const page = await open();
    expect(focus()).toBe("Check this page");
    expect([...part(page).querySelectorAll("label")].map((label) => label.textContent)).toEqual(["Style: Red", "Country: France", "Grapes: Syrah, Grenache"]);
    for (const said of ["Clos Exemple, Cuvée Modèle", "nobody can put it back", "The vintages don’t.", "has the wrong name, don’t save this", "Another moderator has to decide about reports of this page"]) expect(part(page).textContent).toContain(said);
    expect(part(page).textContent).not.toContain("A newer version");
    // Enter on a box would send a form.
    expect(part(page).querySelector("form")).toBeNull();
    const before = server.reads.length;
    await click(button(page, RIGHT));
    expect(server.sent).toEqual([{ kind: "check_wine", wineId: WINE, seen: PAGE.factsVersion, wrong: [] }]);
    expect(focus()).toBe("Saved. The names and the facts count as checked now.");
    expect(server.reads).toHaveLength(before + 1);
    expect(button(page, AGAIN)).toBeUndefined();
  });

  it("takes away what was ticked, in the order of the page", async () => {
    const page = await open();
    await tick(page, "Grapes: Syrah, Grenache");
    await tick(page, "Country: France");
    await tick(page, "Style: Red");
    await tick(page, "Style: Red");
    await click(button(page, WRONG));
    expect(server.sent).toEqual([{ kind: "check_wine", wineId: WINE, seen: PAGE.factsVersion, wrong: ["country", "grapes"] }]);
    expect(focus()).toBe("Saved. What you ticked is gone: country and grapes. The rest counts as checked now.");
    expect(visible(page)).not.toContain("Grenache");
  });

  it("is refused for anybody else, and keeps the ticks", async () => {
    server.account = BEN;
    const page = await open();
    await tick(page, "Style: Red");
    await click(button(page, WRONG));
    expect(focus()).toBe(SAFETY_REFUSALS.SAFETY_NOT_MODERATOR.message);
    expect(ticked(page)).toEqual(["Style: Red"]);
  });

  it("starts over when the page says something else meanwhile, and not by itself", async () => {
    const page = await open();
    await tick(page, "Style: Red");
    server.page = OTHER;
    await backToTab();
    expect(part(page).textContent).toContain("The page says something else now than when you opened it. Look at it again");
    expect([button(page, WRONG), button(page, RIGHT)]).toEqual([undefined, undefined]);
    await click(button(page, AGAIN));
    expect([ticked(page), part(page).querySelectorAll("label").length]).toEqual([[], 1]);
    await click(button(page, RIGHT));
    expect(server.sent).toEqual([{ kind: "check_wine", wineId: WINE, seen: OTHER.factsVersion, wrong: [] }]);
  });

  it("reads the page again when the server says that it changed", async () => {
    const page = await open();
    server.onSend = async () => { server.page = OTHER; return refusal("WINES_FACTS_CHANGED"); };
    await click(button(page, RIGHT));
    expect(button(page, AGAIN)).toBeDefined();
    expect(part(page).textContent).not.toContain("got no answer");
  });

  it("says that a newer catalog doesn't change the page any more", async () => {
    server.page = { ...PAGE, origin: PAGE.facts[2].origin };
    expect(part(await open()).textContent).toContain(`A newer version of ${PAGE.facts[2].origin.name} doesn’t change the page after that.`);
  });

  it("never turns into the check of another page by itself", async () => {
    const MERGED = "The page that you came to check is part of this one now. A check doesn’t carry over, so compare this page if you want to check it.";
    const page = await open();
    await tick(page, "Style: Red");
    server.onSend = async () => { server.page = { ...PAGE, wineId: NEW }; return refusal("WINES_MERGE_GONE"); };
    await click(button(page, WRONG));
    expect(focus()).toBe(MERGED);
    expect([button(page, WRONG), button(page, RIGHT)]).toEqual([undefined, undefined]);
    expect(router.replace.mock.calls.at(-1)).toEqual([`/pilot/wines?id=${NEW}&check=merged`, { scroll: false }]);
    await cleanup();
    // The new address says it again, and an old address says it at once.
    for (const asked of [{ id: WINE, check: "merged" }, { id: OLD_ID, check: "yes" }]) {
      server.page = PAGE;
      const next = await open(asked);
      expect([focus(), button(next, RIGHT)]).toEqual([MERGED, undefined]);
      await click(button(next, "Compare this page"));
      expect([focus(), ticked(next), button(next, RIGHT) === undefined]).toEqual(["Check this page", [], false]);
      await cleanup();
    }
  });

  it("sends the same check under the same key after no answer, and says that it may have been saved", async () => {
    const page = await open();
    server.onSend = async (reply) => { reply(); throw new TypeError("No connection"); };
    await click(button(page, RIGHT));
    expect(part(page).textContent).toContain("we don't know if this was saved");
    await click(button(page, RIGHT));
    expect([server.sent.length, new Set(server.keys).size]).toEqual([2, 1]);
    await backToTab();
    expect(part(page).textContent).toContain("You sent a check and got no answer, so that may be why.");
  });
});
