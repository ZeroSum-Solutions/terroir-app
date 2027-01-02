import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BOTTLES_REFUSALS } from "@/domains/pilot/bottles/port";
import { cleanup, mount } from "@/test/render";

import { BottleHistory } from "./bottle-history";
import { HistoryDownload } from "./history-download";
import { actorOf, alerts, ana, bo, button, comeBack, drink, fails, later, leave, lines, press, pretendBottles, settle, status, text, TINTO } from "./bottles-test-helpers";

let server: ReturnType<typeof pretendBottles>;
let bottle: string;
/** The files that were saved, and the addresses that still have one. */
let saved: { name: string; words: string }[];
let kept: string[];

beforeEach(() => {
  server = pretendBottles();
  [bottle] = server.bottles.add(actorOf(ana), { ...TINTO, wine: { ...TINTO.wine, wineName: "Año" } });
  [saved, kept] = [[], []];
  const blobs = new Map<string, Blob>();
  const Real = URL;
  vi.stubGlobal("URL", Object.assign(class extends Real {}, {
    createObjectURL: (blob: Blob) => { const url = `blob:${blobs.size}`; blobs.set(url, blob); kept = [...kept, url]; return url; },
    revokeObjectURL: (url: string) => { kept = kept.filter((one) => one !== url); },
  }));
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    const blob = blobs.get(this.getAttribute("href")!)!, name = this.download;
    // A browser's own click is seen all over the page.
    this.dispatchEvent(new Event("click", { bubbles: true }));
    void blob.text().then((words) => { saved = [...saved, { name, words }]; });
  });
});
afterEach(leave);

const ONE = "Download this history (CSV)", STARTED = "The download has started: ";
async function open() {
  await mount(<BottleHistory bottleId={bottle} />);
  await settle();
  server.reads = [];
}
/** What this part says: the page has a status of its own. */
const said = () => button(ONE)?.parentElement?.querySelector('[role="status"]')?.textContent;
const lineCount = () => saved.map(({ words }) => words.trim().split("\r\n").length - 1);
const signOut = () => act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });

describe("a copy of one bottle's history", () => {
  it("has the lines that aren't on the screen yet too, says how far it is, and is saved only when all of it is there", async () => {
    server.bottles.add(actorOf(ana), { ...TINTO, wine: { ...TINTO.wine, wineName: "Another" } });
    await drink(server, bottle, 101);
    await open();
    expect([text().includes("Keep the file private: it has your notes and the names of your places."), said(), server.reads]).toEqual([true, "", []]);
    const last = later();
    server.next = [null, last.wait];
    await press(ONE);
    expect([said(), text().includes("100 lines so far."), button(ONE)!.disabled, saved]).toEqual(["Reading the whole history first…", true, true, []]);
    // The file says of the bottle what the last page says.
    server.bottles.retire(bottle);
    await last.go();
    expect(saved[0].words.split("\r\n").slice(1, -1).every((line) => line.includes('"750","open","no"'))).toBe(true);
    expect(said()).toBe(`${STARTED}102 lines. Look in your downloads to be sure that the file is there. Changes saved while it was being prepared may be missing.`);
    expect([server.reads.length, lines().length, lineCount(), alerts(), text().includes("so far")]).toEqual([2, 100, [102], [], false]);
    expect(saved[0].name).toMatch(/^terroir-bottle-history-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.csv$/);
    expect([saved[0].words.charCodeAt(0), saved[0].words.includes("Año"), saved[0].words.includes("Another")]).toEqual([0xfeff, true, false]);
    expect([document.activeElement, document.querySelector("a[download]")]).toEqual([button(ONE), null]);
    // The page's own first step stays the only one in red.
    expect([...document.querySelectorAll('[data-tone="primary"]')].includes(button(ONE)!)).toBe(false);
  });

  it("says one line for a bottle that was only added", async () => {
    await open();
    await press(ONE);
    expect([said(), lineCount()]).toEqual([`${STARTED}1 line. Look in your downloads to be sure that the file is there.`, [1]]);
  });

  it("leaves the focus where the person put it while it was reading", async () => {
    await open();
    const answer = later();
    server.next = [answer.wait];
    await press(ONE);
    const link = document.querySelector("a")!;
    link.focus();
    await answer.go();
    expect([saved.length, document.activeElement]).toEqual([1, link]);
  });

  it("leaves the focus to what the person pressed after it, also while that is busy", async () => {
    await drink(server, bottle, 101);
    await open();
    const [whole, more] = [later(), later()];
    server.next = [whole.wait, more.wait];
    await press(ONE);
    await press("Show later lines");
    // A browser takes the focus from a busy button, and this test page doesn't.
    (document.activeElement as HTMLElement).blur();
    await whole.go();
    expect([saved.length, document.activeElement]).toEqual([1, document.body]);
    await more.go();
    expect(document.activeElement).toBe(lines()[100]);
  });

  it.each([["lost" as const], [fails("oops", 500)]])("saves no part of it when a later page doesn't come (%#), and starts again from the first", async (answer) => {
    await drink(server, bottle, 101);
    await open();
    server.next = [null, answer];
    await press(ONE);
    expect([alerts(), said(), saved, document.activeElement]).toEqual([["No file was saved. We couldn’t load this. Check the connection, then try again."], "", [], button(ONE)]);
    const first = later();
    server.next = [first.wait];
    await press(ONE);
    // Nothing more about the try before.
    expect([alerts(), said(), text().includes("so far")]).toEqual([[], "Reading the whole history first…", false]);
    await first.go();
    expect([alerts(), lineCount()]).toEqual([[], [102]]);
  });

  it("stops when the server sends it to the same place again and again", async () => {
    const answer = await server.bottles.as(ana).read({ view: "bottle", id: bottle });
    if (!answer.ok) throw new Error(answer.refusal);
    const page = () => Response.json({ version: 1, accountId: ana, view: "bottle", body: { ...answer.value, next: "same" } });
    await open();
    server.next = [page(), page(), page()];
    await press(ONE);
    expect([server.reads.length, alerts(), saved]).toEqual([2, ["No file was saved. We couldn’t load this. Check the connection, then try again."], []]);
  });

  it("says so when the device can't make the file", async () => {
    await open();
    URL.createObjectURL = () => { throw new Error("full"); };
    await press(ONE);
    expect([alerts(), said(), button(ONE)!.disabled]).toEqual([["No file was saved. This device couldn’t make it. Try again."], "", false]);
  });
});

describe("whose copy it is", () => {
  it("shows nothing of the bottle any more when somebody else is here, or nobody", async () => {
    await open();
    server.signedIn = bo;
    await press(ONE);
    expect([saved, lines().length, text().includes("Casa Verde"), alerts()]).toEqual([[], 0, false, [BOTTLES_REFUSALS.BOTTLES_NOT_FOUND.message]]);
    await cleanup();
    server.signedIn = ana;
    await open();
    server.signedIn = null;
    await press(ONE);
    expect([saved, text().includes("Casa Verde"), text().includes("You’re signed out")]).toEqual([[], false, true]);
  });

  it("shows nothing of the bottle any more once the account is turned off", async () => {
    await open();
    const off = () => fails("SETUP_ACTOR_DISABLED", 403);
    server.next = [off(), off()];
    await press(ONE);
    expect([saved, text().includes("Casa Verde"), alerts()]).toEqual([[], false, ["This account is turned off, so we can’t show its bottles."]]);
  });

  it("says only that there is no file when it was the same person after all", async () => {
    await open();
    server.next = [fails("SETUP_AUTH_REQUIRED", 401)];
    await press(ONE);
    expect([alerts(), saved, lines().length]).toEqual([["No file was saved. Try again."], [], 1]);
  });

  it("says when the bottle wasn't theirs at that moment, and the page reads it again", async () => {
    await open();
    server.next = [fails("BOTTLES_NOT_FOUND", 404)];
    await press(ONE);
    expect([alerts(), saved, server.reads.length]).toEqual([[`No file was saved. ${BOTTLES_REFUSALS.BOTTLES_NOT_FOUND.message}`], [], 2]);
  });

  it("saves nothing once somebody signed out or the page was left, and keeps no file for the next person", async () => {
    await open();
    await press(ONE);
    await press(ONE);
    // The file before it goes.
    expect([kept.length, saved.length]).toEqual([1, 2]);
    const answer = later();
    server.next = [answer.wait];
    await press(ONE);
    await signOut();
    await answer.go();
    expect([kept, saved.length]).toEqual([[], 2]);
    const late = later();
    server.next = [late.wait];
    await press(ONE);
    await cleanup();
    await late.go();
    expect([kept, saved.length]).toEqual([[], 2]);
  });

  it("reads once for two presses at once, so signing out stops all of it", async () => {
    await open();
    const answer = later();
    server.next = [answer.wait];
    await act(async () => { for (let count = 0; count < 2; count += 1) button(ONE)!.click(); });
    expect(server.reads).toHaveLength(1);
    await signOut();
    await answer.go();
    expect(saved).toEqual([]);
  });

  it("goes on while the page asks again who is here, and gives the focus back once the page is there again", async () => {
    await open();
    const [answer, account] = [later(), later()];
    server.next = [answer.wait];
    await press(ONE);
    server.nextAccount = [account.wait];
    await comeBack();
    await answer.go();
    expect([saved.length, document.activeElement]).toEqual([1, document.body]);
    await account.go();
    expect([document.activeElement, said()?.startsWith(STARTED)]).toEqual([button(ONE), true]);
  });
});

describe("a copy of every history", () => {
  const ALL = "Download all histories (CSV)";
  /** A page that was lost is asked for again a second later, and then once more after four. */
  const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await settle(); };
  const LOST = "No file was saved. We couldn’t read all of it. Check the connection, then try again. The page of a bottle has a file of its own history too.";
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true }); });
  afterEach(() => { vi.useRealTimers(); });
  const openAll = async (accountId = ana) => { await mount(<HistoryDownload accountId={accountId} bottleId={null} />); await settle(); };

  it("has every line of every bottle, those that left too, and nobody else's", async () => {
    const [left] = server.bottles.add(actorOf(ana), { ...TINTO, wine: { ...TINTO.wine, wineName: "Gone" } });
    server.bottles.add(actorOf(bo), { ...TINTO, wine: { ...TINTO.wine, wineName: "Not mine" } });
    server.bottles.retire(left);
    await drink(server, bottle, 101);
    await openAll();
    expect([server.reads, text().includes("from every collection that is yours. Bottles that are finished or have left are in it too. Photos aren’t included. Keep the file private")]).toEqual([[], true]);
    const last = later();
    server.next = [null, last.wait];
    await press(ALL);
    expect([status().startsWith("Reading every history first…"), text().includes("100 lines so far."), saved]).toEqual([true, true, []]);
    await last.go();
    expect(server.reads.map((url) => new URL(url, "http://test").searchParams.get("view"))).toEqual(["records", "records"]);
    expect(status()).toBe(`${STARTED}103 lines about 2 bottles. Look in your downloads to be sure that the file is there. Changes saved while it was being prepared may be missing.`);
    expect([saved[0].name.startsWith("terroir-bottle-histories-"), lineCount(), ...["Año", "Gone", "Not mine"].map((name) => saved[0].words.includes(name))]).toEqual([true, [103], true, true, false]);
  });

  it("saves no file when there is nothing in it", async () => {
    server.signedIn = bo;
    await openAll(bo);
    await press(ALL);
    expect([status(), saved, kept, alerts()]).toEqual(["There is nothing to download yet. You have never had a bottle in your collection.", [], [], []]);
  });

  it("says where a history can still be had when one of them stops the file", async () => {
    await openAll();
    server.next = [fails("oops", 503), fails("oops", 503), fails("oops", 503)];
    await press(ALL);
    await wait(1_000);
    expect([server.reads.length, alerts(), button(ALL)!.disabled]).toEqual([2, [], true]);
    await wait(4_000);
    expect([server.reads.length, alerts(), saved, document.activeElement]).toEqual([3, [LOST], [], button(ALL)]);
  });

  it.each([
    ["not_ready", "This part of Terroir is not ready yet.", 0],
    // The place to go on from isn't on a bottle of whoever is here now.
    ["BOTTLES_REQUEST_INVALID", "We couldn’t load this. Try again to start from the first line.", 1],
    ["SETUP_ACTOR_DISABLED", "This account is turned off, so we can’t show its bottles.", 1],
  ])("says at once why there is none for %s, and has the page checked only when that says something about who is here", async (code, words, checks) => {
    await openAll();
    const rechecks = vi.fn();
    window.addEventListener("terroir:session-changed", rechecks);
    server.next = [fails(code, 503)];
    await press(ALL);
    await wait(6_000);
    window.removeEventListener("terroir:session-changed", rechecks);
    expect([alerts(), server.reads.length, rechecks.mock.calls.length]).toEqual([[`No file was saved. ${words}`], 1, checks]);
  });

  it.each([1, 2])("asks again for a page that was lost %i times on the way, and the file has every line once", async (times) => {
    await drink(server, bottle, 101);
    await openAll();
    server.next = [null, ...Array<"lost">(times).fill("lost")];
    await press(ALL);
    expect([server.reads.length, text().includes("100 lines so far."), saved]).toEqual([2, true, []]);
    await wait(6_000);
    expect([new Set(server.reads.slice(1)).size, server.reads.length, lineCount(), alerts()]).toEqual([1, 2 + times, [102], []]);
  });

  it("doesn't ask again once somebody signed out while it waited", async () => {
    await openAll();
    server.next = ["lost"];
    await press(ALL);
    await signOut();
    await wait(6_000);
    expect([server.reads.length, saved, alerts()]).toEqual([1, [], []]);
  });

  it("saves nothing of somebody else who is here now", async () => {
    await openAll();
    server.signedIn = bo;
    server.bottles.add(actorOf(bo), TINTO);
    await press(ALL);
    expect([saved, alerts()]).toEqual([[], ["No file was saved. Try again."]]);
  });
});
