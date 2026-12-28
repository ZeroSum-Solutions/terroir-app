import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { recheckAccount } from "@/lib/pilot/page-account";
import { cleanup, click, mount } from "@/test/render";

import { ana, barolo, bo, focusAround, heldBack, loseFocus, otherField, pretendStory, said, settle, uuid } from "./story.test-helper";
import { WatchedWines } from "./watched-wines";

afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); otherField().remove(); });

const [gavi, soave] = [uuid(901), uuid(902)];
const rows = () => [...document.querySelectorAll("li")];
const button = (name: string) => [...document.querySelectorAll("button")].find((one) => (one.getAttribute("aria-label") ?? one.textContent) === name);
const alertText = () => document.querySelector('[role="alert"]')?.textContent ?? null;
const stop = async (name: string) => { await click(button(`Stop watching Invented Estate ${name}`)!); await settle(); };
const tryAgain = async () => { button("Try again")!.focus(); await click(button("Try again")!); await settle(); };
async function open() {
  await mount(<WatchedWines />);
  await settle();
}
/** Ana watches three wines, the first of them first. */
async function pretendWatched(signedIn: string | null = ana) {
  const server = pretendStory(signedIn);
  const pages = [server.story.addWine(gavi, "Invented Estate", "Gavi"), server.story.addWine(soave, "Invented Estate", "Soave")];
  for (const [n, wineId] of [barolo, gavi, soave].entries()) {
    await server.story.as(ana).run({ version: 1, accountId: ana, operationKey: uuid(5000 + n), command: { kind: "watch", wineId } });
  }
  return { ...server, server, pages };
}

describe("the watched wines", () => {
  it("lists what has something new first, and then the last one watched", async () => {
    const { post } = await pretendWatched();
    post();
    post();
    await open();
    expect(rows().map((row) => row.querySelector("a")!.textContent)).toEqual(["Invented Estate Barolo", "Invented Estate Soave", "Invented Estate Gavi"]);
    expect(rows()[0].textContent).toContain("2 new");
    expect(rows()[0].querySelector("a")!.getAttribute("href")).toBe(`/pilot/wines?id=${barolo}`);
    expect(document.querySelector("h2")!.textContent).toBe("New about 1 of 3 wines");
    for (const name of ["Gavi", "Soave"]) await stop(name);
    expect(document.querySelector("h2")!.textContent).toBe("New about this wine");
  });

  it("takes a tap right after the list was read again, unless a row moved under the finger", async () => {
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { post } = await pretendWatched();
    await open();
    /** Whether a finger's tap on the first link gets through to it. */
    const isTaken = () => {
      const link = rows()[0].querySelector("a")!, taps = vi.fn((event: Event) => { event.preventDefault(); event.stopPropagation(); });
      link.addEventListener("click", taps);
      link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
      link.removeEventListener("click", taps);
      return taps.mock.calls.length === 1;
    };
    const comeBack = async () => { await act(async () => recheckAccount()); await settle(); };
    now += 1000;
    await comeBack();
    expect(isTaken()).toBe(true);
    post();
    await comeBack();
    expect(rows()[0].textContent).toContain("Barolo");
    expect(isTaken()).toBe(false);
    now += 1000;
    expect(isTaken()).toBe(true);
  });

  it("clears the list and asks who is here when the session ended, though the answer has no code", async () => {
    const { server } = await pretendWatched();
    await open();
    expect(rows()).toHaveLength(3);
    const late = heldBack();
    server.next = [Response.json({ message: "Sign in again to continue." }, { status: 401 }), late.held];
    server.nextSent = ["lost"];
    const rechecks = vi.fn();
    window.addEventListener("terroir:session-changed", rechecks);
    await stop("Gavi");
    window.removeEventListener("terroir:session-changed", rechecks);
    // The rows are gone at once, not only when the account has answered.
    expect([rows().length, rechecks.mock.calls.length]).toEqual([0, 1]);
    server.signedIn = null;
    await late.go();
    await act(async () => { recheckAccount(); });
    await settle();
    expect([rows().length, document.querySelector("h2")!.textContent]).toEqual([0, "You’re signed out"]);
  });

  it("takes a wine off, says so, and keeps the reader's place", async () => {
    await pretendWatched();
    await open();
    button("Stop watching Invented Estate Gavi")!.focus();
    await stop("Gavi");
    expect(rows()).toHaveLength(2);
    expect(document.querySelector('section [role="status"]')!.textContent).toBe("You stopped watching Invented Estate Gavi.");
    expect(document.activeElement).toBe(document.querySelector("h2"));
    focusAround();
    await stop("Soave");
    expect(document.activeElement).toBe(document.querySelector("h2"));
  });

  it("finds out what happened after an answer that never came", async () => {
    const { server } = await pretendWatched();
    await open();
    const late = heldBack();
    server.nextSent = ["saved but lost", "lost", Response.json({ code: "STORY_REQUEST_INVALID" }, { status: 400 })];
    server.next = [late.held];
    await stop("Gavi");
    // Nothing can be pressed, and nothing is said, until that is known.
    expect([rows().length, document.querySelectorAll("li button:disabled").length, alertText()]).toEqual([3, 3, null]);
    otherField().focus();
    await late.go();
    expect([rows().length, alertText(), said(), document.activeElement]).toEqual([2, null, "You stopped watching Invented Estate Gavi.", otherField()]);
    const soaveLate = heldBack();
    server.next = [soaveLate.held];
    button("Stop watching Invented Estate Soave")!.focus();
    await stop("Soave");
    loseFocus();
    await soaveLate.go();
    expect([rows().length, alertText(), said()]).toEqual([2, expect.stringContaining("we don’t know if this was saved"), expect.not.stringContaining("Soave")]);
    expect(document.activeElement).toBe(button("Stop watching Invented Estate Soave"));
    await stop("Soave");
    expect([rows().length, alertText(), said()]).toEqual([2, "Something in this request isn't right. Reload the page and try again.", expect.not.stringContaining("Soave")]);
  });

  it("takes a wine off that is gone, also when the list can't be read again", async () => {
    const { server } = await pretendWatched();
    await open();
    server.next = ["lost"];
    await stop("Gavi");
    expect([rows().length, alertText()]).toEqual([2, "We couldn’t load this. Check the connection, then try again."]);
  });

  it("still tells what happened when only another try shows it", async () => {
    const { server } = await pretendWatched();
    await open();
    server.nextSent = ["saved but lost"];
    server.next = ["lost", "lost"];
    await stop("Gavi");
    expect([rows().length, document.querySelectorAll('[role="alert"]').length]).toEqual([3, 2]);
    for (const left of [3, 2]) {
      await tryAgain();
      expect([rows().length, document.activeElement]).toEqual([left, document.querySelector("h2")]);
    }
    expect([said(), alertText()]).toEqual(["You stopped watching Invented Estate Gavi.", null]);
  });

  it("keeps the reader at the next try until there is a list", async () => {
    const { server } = await pretendWatched();
    server.next = ["lost", "lost", "lost"];
    await open();
    await tryAgain();
    expect(document.activeElement).toBe(button("Try again"));
    focusAround();
    await click(button("Try again")!);
    await settle();
    expect(document.activeElement).toBe(button("Try again"));
    await tryAgain();
    expect([rows().length, document.activeElement]).toEqual([3, document.querySelector("h2")]);
  });

  it("doesn't take the next wine off with the second half of a double tap", async () => {
    const { server } = await pretendWatched();
    await open();
    const tap = async () => {
      await act(async () => { rows()[0].querySelector("button")!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })); });
      await settle();
    };
    const clock = vi.spyOn(performance, "now").mockReturnValue(10_000);
    await stop("Soave");
    await tap();
    expect([rows().length, server.sent.length]).toEqual([2, 1]);
    clock.mockReturnValue(11_000);
    await tap();
    expect([rows().length, server.sent.length]).toEqual([1, 2]);
  });

  it("keeps the list out of sight while the account is asked again", async () => {
    await pretendWatched();
    await open();
    const isHidden = () => rows()[0].closest("[hidden]") !== null;
    const late = heldBack();
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => { if (url === "/api/pilot/account") await late.held; return answer(url, init); });
    await act(async () => { recheckAccount(); });
    expect(isHidden()).toBe(true);
    await late.go();
    expect(isHidden()).toBe(false);
  });

  it("takes the list away once somebody else is signed in, and asks only once who that is", async () => {
    const { server } = await pretendWatched();
    await open();
    const before = server.reads.length;
    server.next = Array.from({ length: 9 }, () => Response.json({ version: 1, accountId: bo, view: "watched", body: { rows: [] } }));
    await act(async () => { recheckAccount(); });
    for (let n = 0; n < 3; n += 1) await settle();
    expect([rows().length, alertText()]).toEqual([0, "Someone else is signed in on this device now."]);
    expect(server.reads.length - before).toBeLessThan(5);
  });

  it("keeps a hidden page on the list, without a link, so it can be taken off", async () => {
    const { pages, server } = await pretendWatched();
    pages[0].hidden = true;
    await open();
    const row = rows().find((one) => one.textContent!.includes("hidden"))!;
    expect(row.querySelector("a")).toBeNull();
    expect(row.querySelector("button")!.getAttribute("aria-label")).toBe("Stop watching a hidden wine");
    await click(row.querySelector("button")!);
    await settle();
    expect(server.sent).toEqual([{ kind: "unwatch", wineId: gavi }]);
    expect(rows()).toHaveLength(2);
  });

  it("says how to start when nothing is watched", async () => {
    await pretendWatched(bo);
    await open();
    expect(document.querySelector("h2")!.textContent).toBe("You don’t watch any wines");
    expect(document.querySelector("a")!.getAttribute("href")).toBe("/pilot/wines");
  });

  it("asks a visitor to sign in, somebody new to join, and a member whose answer is old for their age", async () => {
    const { server } = await pretendWatched(null);
    await open();
    expect(document.querySelector("a")!.getAttribute("href")).toBe("/login");
    expect(server.reads).toEqual([]);
    await cleanup();
    server.signedIn = uuid(77);
    await open();
    expect(document.querySelector("a")!.getAttribute("href")).toBe("/pilot/people/join");
    await cleanup();
    server.signedIn = ana;
    server.story.people[0].ageConfirmed = false;
    await open();
    expect(document.querySelector("a")!.getAttribute("href")).toBe("/pilot/people/me");
    expect(rows()).toHaveLength(0);
    // Nothing was going to be saved, so nothing is said about that.
    expect(document.body.textContent).toBe("Confirm your age to see this.Confirm your age");
  });

  it("keeps the list after a fault, says so, and reads again when the person comes back", async () => {
    const { server, post } = await pretendWatched();
    await open();
    server.next = ["lost"];
    await act(async () => { recheckAccount(); });
    await settle();
    expect([rows().length, alertText()]).toEqual([3, "We couldn’t load this. Check the connection, then try again."]);
    post();
    await click(button("Try again")!);
    await settle();
    expect([rows()[0].textContent!.includes("1 new"), alertText()]).toEqual([true, null]);
  });

  it("says that this part isn't ready while the server says so", async () => {
    const { server } = await pretendWatched();
    server.next = [Response.json({ code: "not_ready" }, { status: 503 })];
    await open();
    expect(document.body.textContent).toBe("This part of Terroir is not ready yet.");
  });
});
