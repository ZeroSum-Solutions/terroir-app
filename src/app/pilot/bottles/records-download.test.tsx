import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BOTTLES_REFUSALS } from "@/domains/pilot/bottles/port";
import { cleanup, mount } from "@/test/render";

import { BottleHistory } from "./bottle-history";
import { actorOf, alerts, ana, bo, button, comeBack, drink, fails, HOME, later, leave, press, pretendBottles, status, settle, text, TINTO } from "./bottles-test-helpers";
import BottlesPage, { generateMetadata } from "./page";

let server: ReturnType<typeof pretendBottles>;
let bottle: string;
/** The files that were saved, and the addresses that still have one. */
let saved: { name: string; words: string }[];
let kept: string[];

beforeEach(() => {
  server = pretendBottles();
  [bottle] = server.bottles.add(actorOf(ana), TINTO);
  [saved, kept] = [[], []];
  const blobs = new Map<string, Blob>();
  const Real = URL;
  vi.stubGlobal("URL", Object.assign(class extends Real {}, {
    createObjectURL: (blob: Blob) => { const url = `blob:${blobs.size}`; blobs.set(url, blob); kept = [...kept, url]; return url; },
    revokeObjectURL: (url: string) => { kept = kept.filter((one) => one !== url); },
  }));
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    const blob = blobs.get(this.getAttribute("href")!)!, name = this.download;
    void blob.text().then((words) => { saved = [...saved, { name, words }]; });
  });
});
afterEach(leave);

const ALL = "Download all histories (CSV)", ONE = "Download this history (CSV)";
async function open() {
  const page = await mount(await BottlesPage({ searchParams: Promise.resolve({}) }));
  await settle();
  return page;
}
const lineCount = () => saved.map(({ words }) => words.trim().split("\r\n").length - 1);
const records = () => server.reads.filter((url) => url.includes("view=records"));

describe("a copy of all bottles", () => {
  it("is what the page is for when its address names no bottle, and reads no records before it is asked to", async () => {
    const page = await open();
    expect([...document.querySelectorAll("h1")].map((one) => one.textContent)).toEqual(["Your bottle histories"]);
    // A page that has another title is said when it comes.
    const titles = await Promise.all([{}, { id: bottle }].map((params) => generateMetadata({ searchParams: Promise.resolve(params) })));
    expect(titles).toEqual([{ title: "Your bottle histories" }, { title: "Bottle history" }]);
    expect(text()).toContain("Keep the file private: it has your own words and the names of your places. It isn’t a backup, because Terroir can’t read it back in.");
    expect([...document.querySelectorAll('[data-tone="primary"]')].map((one) => one.textContent)).toEqual([ALL]);
    expect(page.querySelector("a")?.getAttribute("href")).toBe("/pilot/collection");
    expect([records(), status(), alerts()]).toEqual([[], "", []]);
  });

  it("has a heading that takes the focus when the page comes after a failure", async () => {
    server.nextAccount = ["lost"];
    await open();
    await press("Try again");
    // This test page lets any heading take it, and a browser only one with a tab index.
    expect([document.activeElement?.textContent, document.activeElement?.getAttribute("tabindex")]).toEqual(["Your bottle histories", "-1"]);
  });

  it("reads page after page, says how far it is, and saves one file only when all of it is there", async () => {
    server.bottles.add(actorOf(ana), { ...TINTO, count: 120, wine: { ...TINTO.wine, wineName: "Año" } });
    server.bottles.add(actorOf(bo), { ...TINTO, wine: { ...TINTO.wine, wineName: "Not mine" } });
    server.bottles.retire(bottle);
    await open();
    const last = later();
    server.next = [null, last.wait];
    await press(ALL);
    expect([status(), text().includes("100 lines so far."), button(ALL)!.disabled, saved]).toEqual(["Reading everything first…", true, true, []]);
    await last.go();
    expect(status()).toBe("The download has started: 121 lines about 121 bottles. Look in your downloads to be sure that the file is there. What changed while we read it may be missing.");
    expect([records().length, lineCount(), alerts(), text().includes("so far")]).toEqual([2, [121], [], false]);
    expect(saved[0].name).toMatch(/^terroir-bottle-histories-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.csv$/);
    // Spreadsheets need the mark at the start to read the accents.
    expect([saved[0].words.charCodeAt(0), saved[0].words.includes("Año"), saved[0].words.includes("Not mine")]).toEqual([0xfeff, true, false]);
    expect([document.activeElement, document.querySelector("a[download]")]).toEqual([button(ALL), null]);
  });

  it("leaves the focus where the person put it while it was reading", async () => {
    await open();
    const answer = later();
    server.next = [answer.wait];
    await press(ALL);
    const link = document.querySelector("a")!;
    link.focus();
    await answer.go();
    expect([saved.length, document.activeElement]).toEqual([1, link]);
  });

  it("saves nothing when there is nothing", async () => {
    server.signedIn = bo;
    await open();
    await press(ALL);
    expect([status(), saved, kept]).toEqual(["There is nothing to download yet. No bottle was ever in your collection.", [], []]);
  });

  it.each([
    ["lost" as const, "We couldn’t load this. Check the connection, then try again."],
    [fails("oops", 500), "We couldn’t load this. Check the connection, then try again."],
    [fails("not_ready", 503), "This part of Terroir is not ready yet."],
    [fails("SETUP_ACTOR_DISABLED", 403), "This account is turned off, so we can’t show its bottles."],
  ])("saves no part of it when a later page doesn't come (%#), and starts again from the first", async (answer, words) => {
    server.bottles.add(actorOf(ana), { ...TINTO, count: 120 });
    await open();
    server.next = [null, answer];
    await press(ALL);
    expect([alerts(), status(), saved, document.activeElement]).toEqual([[`No file was saved. ${words}`], "", [], button(ALL)]);
    const first = later();
    server.next = [first.wait];
    await press(ALL);
    // Nothing more about the try before.
    expect([alerts(), status(), text().includes("so far")]).toEqual([[], "Reading everything first…", false]);
    await first.go();
    expect([alerts(), lineCount()]).toEqual([[], [121]]);
  });

  it("stops when the server sends it to the same place again and again", async () => {
    const page = () => Response.json({ version: 1, accountId: ana, view: "records", body: { rows: [], next: "same" } });
    await open();
    server.next = [page(), page(), page()];
    await press(ALL);
    expect([records().length, alerts(), saved]).toEqual([2, ["No file was saved. We couldn’t load this. Check the connection, then try again."], []]);
  });

  it("says so when the device can't make the file", async () => {
    await open();
    URL.createObjectURL = () => { throw new Error("full"); };
    await press(ALL);
    expect([alerts(), status(), button(ALL)!.disabled]).toEqual([["No file was saved. This device couldn’t make it. Try again."], "", false]);
  });
});

describe("whose copy it is", () => {
  it("asks who is here when the answer says that nobody is, or somebody else", async () => {
    await open();
    server.signedIn = bo;
    await press(ALL);
    expect([saved, alerts()]).toEqual([[], []]);
    // The page is that person's now.
    await press(ALL);
    expect([saved, status()]).toEqual([[], "There is nothing to download yet. No bottle was ever in your collection."]);
    server.signedIn = null;
    await press(ALL);
    expect([saved, text().includes("You’re signed out"), document.querySelector("a")?.getAttribute("href")]).toEqual([[], true, "/login?next=%2Fpilot%2Fbottles"]);
  });

  it("saves nothing once somebody signed out or the page was left, and keeps no file for the next person", async () => {
    await open();
    await press(ALL);
    expect(kept).toHaveLength(1);
    await press(ALL);
    // The file before it goes.
    expect([kept.length, saved.length]).toEqual([1, 2]);
    const answer = later();
    server.next = [answer.wait];
    await press(ALL);
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await answer.go();
    expect([kept, saved.length]).toEqual([[], 2]);
    const late = later();
    server.next = [late.wait];
    await press(ALL);
    await cleanup();
    await late.go();
    expect([kept, saved.length]).toEqual([[], 2]);
  });

  it("reads once for two presses at once, so signing out stops all of it", async () => {
    await open();
    const answer = later();
    server.next = [answer.wait];
    await act(async () => { for (let count = 0; count < 2; count += 1) button(ALL)!.click(); });
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await answer.go();
    expect([records().length, saved]).toEqual([1, []]);
  });

  it("gives the focus back once the page is there again, when it was hidden as the answer came", async () => {
    await open();
    const [answer, account] = [later(), later()];
    server.next = [answer.wait];
    await press(ALL);
    server.nextAccount = [account.wait];
    await comeBack();
    await answer.go();
    expect([saved.length, document.activeElement]).toEqual([1, document.body]);
    await account.go();
    expect(document.activeElement).toBe(button(ALL));
  });

  it("goes on while the page asks again who is here", async () => {
    await open();
    const answer = later();
    server.next = [answer.wait];
    await press(ALL);
    await comeBack();
    await answer.go();
    expect([saved.length, status().startsWith("The download has started")]).toEqual([1, true]);
  });
});

describe("a copy of one bottle", () => {
  it("has the whole history of that bottle, also what isn't on the screen yet", async () => {
    server.bottles.add(actorOf(ana), { wine: { ...TINTO.wine, wineName: "Another" }, place: HOME });
    await drink(server, bottle, 101);
    await mount(<BottleHistory bottleId={bottle} />);
    await settle();
    const before = document.querySelectorAll("ol > li").length;
    await press(ONE);
    expect(status()).toBe("The download has started: 102 lines. Look in your downloads to be sure that the file is there. What changed while we read it may be missing.");
    expect([before, document.querySelectorAll("ol > li").length, lineCount(), saved[0].name.startsWith("terroir-bottle-history-"), saved[0].words.includes("Another")]).toEqual([100, 100, [102], true, false]);
    expect([...document.querySelectorAll("a")].map((one) => [one.textContent, one.getAttribute("href")])).toEqual([["Bottles that left, and a copy of all your bottles", "/pilot/bottles"], ["Back to your collection", "/pilot/collection"]]);
    expect(document.querySelectorAll('[data-tone="primary"]')).toHaveLength(1);
  });

  it("shows nothing of the bottle any more when somebody else is here", async () => {
    await mount(<BottleHistory bottleId={bottle} />);
    await settle();
    server.signedIn = bo;
    await press(ONE);
    expect([saved, document.querySelectorAll("ol > li").length, text().includes("Casa Verde"), alerts()]).toEqual([[], 0, false, [BOTTLES_REFUSALS.BOTTLES_NOT_FOUND.message]]);
  });

  it("shows nothing of the bottle any more once the account is turned off", async () => {
    await mount(<BottleHistory bottleId={bottle} />);
    await settle();
    const off = () => fails("SETUP_ACTOR_DISABLED", 403);
    server.next = [off(), off()];
    await press(ONE);
    expect([saved, text().includes("Casa Verde"), alerts()]).toEqual([[], false, ["This account is turned off, so we can’t show its bottles."]]);
  });

  it("says when the bottle isn't theirs any more", async () => {
    await mount(<BottleHistory bottleId={bottle} />);
    await settle();
    server.next = [fails("BOTTLES_NOT_FOUND", 404)];
    await press(ONE);
    expect([alerts(), saved]).toEqual([[`No file was saved. ${BOTTLES_REFUSALS.BOTTLES_NOT_FOUND.message}`], []]);
  });
});
