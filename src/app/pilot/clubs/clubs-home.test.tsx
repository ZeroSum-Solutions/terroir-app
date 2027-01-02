import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import { sendClubs } from "./clubs-api";
import { ClubsHome } from "./clubs-home";
import {
  alertText, ana, bo, button, buttons, comeBack, cy, eachTest, focused, goTo, holdBack, isCommand, isRead, link, member, noAnswer, press, refusal, router, said, section, settle, signIn, stopClock, uuid,
} from "./clubs-test-helpers";

vi.mock("next/navigation", async () => (await import("./clubs-test-helpers")).navigation);
const here = eachTest();

async function open(address = "/pilot/clubs") {
  goTo(address);
  const page = await mount(<ClubsHome />);
  await settle();
  return page;
}
const rows = (title: string) => [...section(title)?.querySelectorAll("li") ?? []].map((row) => row.textContent);
const field = () => document.querySelector("input")!;
async function search(text: string) {
  await act(async () => { field().value = text; button("Search").click(); });
  await settle();
}
const many = async (last: number, each?: (clubId: string) => Promise<unknown>) => {
  for (let n = 1; n <= last; n += 1) {
    here.server.time.now += 3_600_001;
    const clubId = await here.server.start("public", `Club ${n}`);
    await each?.(clubId);
  }
};
const joins = (who: string) => (clubId: string) => here.server.run(who, { kind: "join_club", clubId });

describe("the clubs that anyone can find", () => {
  it("are the ones that aren't private, newest first, with a link to each", async () => {
    const { server } = here;
    server.signedIn = null;
    const first = await server.start("public", "Porto Pours");
    await server.start("private", "Secret Sippers");
    await server.start("request", "Garage Reds", null);
    await open();
    expect(rows("Find a club")).toEqual(["Garage RedsAsk to join · 1 member", "Porto PoursPorto · Open to everyone · 1 member"]);
    expect(link("Porto Pours")?.getAttribute("href")).toBe(`/pilot/clubs/club?id=${first}`);
    expect([section("Your clubs"), server.reads, said()]).toEqual([undefined, ["clubs"], ""]);
    // Above them, so that it doesn't move as they come.
    expect(link("Start a club")!.compareDocumentPosition(section("Find a club")!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("are found by name or area, and the count is said", async () => {
    await here.server.start("public", "Porto Pours", "Lisbon");
    await here.server.start("public", "Garage Reds", "Porto");
    await open();
    await search("lisb");
    expect([rows("Find a club"), said()]).toEqual([["Porto PoursLisbon · Open to everyone · 1 member"], "1 club found for “lisb”."]);
    await search(" porto ");
    expect([rows("Find a club").length, said()]).toEqual([2, "2 clubs found for “porto”."]);
    await search("nowhere");
    expect(said()).toBe("We found no club with “nowhere” in its name, town or region. Private clubs don’t show here.");
    await search("");
    expect([rows("Find a club").length, said(), window.location.search]).toEqual([2, "", ""]);
  });

  it("are the same after the way back from a club", async () => {
    await here.server.start("public", "Porto Pours", "Lisbon");
    await here.server.start("public", "Garage Reds", "Madrid");
    await open();
    await search("Lisbon & more");
    expect(window.location.pathname + window.location.search).toBe("/pilot/clubs?text=Lisbon+%26+more");
    await cleanup();
    await open("/pilot/clubs?text=lisbon");
    expect([rows("Find a club").length, field().value]).toEqual([1, "lisbon"]);
  });

  it("show the picture of a club that has one", async () => {
    const clubId = await here.server.start("public"), photo = { mediaId: uuid(801), description: "A table" };
    here.server.clubs.photos.set(photo.mediaId, { accountId: ana, width: 40, height: 30 });
    await here.server.run(ana, { kind: "save_club", clubId, expectedVersion: 1, name: "Tuesday Tasters", about: null, area: null, access: "public", photos: { photos: [photo], shown: [] } });
    await open();
    expect([section("Find a club")?.querySelector("li img")?.getAttribute("src")?.includes(photo.mediaId), section("Find a club")?.querySelector("li img")?.getAttribute("alt")]).toEqual([true, ""]);
  });

  it("aren't searched for the next person with the words of the one before", async () => {
    await open("/pilot/clubs?text=porto");
    await comeBack();
    expect([field().value, window.location.search]).toEqual(["porto", "?text=porto"]);
    // Their sign-in ends by itself.
    here.server.signedIn = null;
    await comeBack();
    expect([field().value, window.location.search, link("Sign in")?.getAttribute("href")]).toEqual(["", "", `/login?next=${encodeURIComponent("/pilot/clubs")}`]);
    await cleanup();
    here.server.signedIn = bo;
    await open("/pilot/clubs?text=porto");
    await signIn(here.server, cy);
    expect([field().value, window.location.search]).toEqual(["", ""]);
  });

  it("take the first tap after a return to the tab that moved nothing", async () => {
    const tapAfter = stopClock();
    await many(51);
    await open();
    await tapAfter(5000, document.querySelector("h2")!);
    await comeBack();
    await tapAfter(100, button("Show more clubs"));
    expect(rows("Find a club")).toHaveLength(51);
  });

  it("don't take a tap for a club that a return to the tab has just put there", async () => {
    const tapAfter = stopClock();
    await here.server.start("public", "Porto Pours");
    await open();
    await tapAfter(5000, field());
    here.server.time.now += 3_600_001;
    await here.server.start("public", "Garage Reds");
    await comeBack();
    const opened = vi.fn((event: Event) => event.preventDefault());
    link("Garage Reds")!.addEventListener("click", opened);
    await tapAfter(200, link("Garage Reds")!);
    expect(opened).not.toHaveBeenCalled();
  });

  it("follow the address, and so does the field", async () => {
    await here.server.start("public", "Porto Pours", "Lisbon");
    await here.server.start("public", "Garage Reds", "Madrid");
    await open("/pilot/clubs?text=lisbon");
    await search("x");
    await act(async () => goTo("/pilot/clubs?text=madrid"));
    await settle();
    expect([rows("Find a club"), field().value, alertText()]).toEqual([["Garage RedsMadrid · Open to everyone · 1 member"], "madrid", null]);
    await act(async () => goTo("/pilot/clubs"));
    await settle();
    expect([rows("Find a club").length, field().value]).toEqual([2, ""]);
    // What was wrong the first time doesn't come back with the search.
    await act(async () => goTo("/pilot/clubs?text=lisbon"));
    await settle();
    expect([field().value, field().getAttribute("aria-invalid"), alertText()]).toEqual(["lisbon", null, null]);
  });

  it("don't take a tap that was meant for what stood there before they came", async () => {
    const tapAfter = stopClock();
    await here.server.start("public", "Porto Pours");
    const release = holdBack(isRead("clubs"));
    await open();
    await tapAfter(5000, field());
    await release();
    const opened = vi.fn((event: Event) => event.preventDefault());
    link("Porto Pours")!.addEventListener("click", opened);
    await tapAfter(200, link("Porto Pours")!);
    expect(opened).not.toHaveBeenCalled();
    await tapAfter(1000, link("Porto Pours")!);
    expect(opened).toHaveBeenCalledOnce();
  });

  it("leave what somebody is typing alone while they are read again", async () => {
    await here.server.start("public");
    await open();
    field().value = "por";
    await comeBack();
    expect(field().value).toBe("por");
  });

  it("can be none at all", async () => {
    await open();
    expect(said()).toBe("There are no clubs to find yet.");
  });

  it("stay as they are while a search can't be made, and the field says why", async () => {
    await here.server.start("public");
    await open();
    for (const [text, why] of [["x", "Type at least 2 letters."], ["por\u202eto", "We can’t search for that. Use plain words."]]) {
      await search(text);
      expect([alertText(), document.activeElement === field(), field().getAttribute("aria-invalid"), rows("Find a club").length]).toEqual([why, true, "true", 1]);
    }
    await search("porto");
    expect([alertText(), field().getAttribute("aria-invalid")]).toEqual([null, null]);
  });

  it("can be looked for again after no answer, with the same words too", async () => {
    await here.server.start("public");
    await open();
    here.server.nextRead = [noAnswer(), noAnswer()];
    await search("porto");
    expect([alertText()?.startsWith("We couldn’t load this."), said()]).toEqual([true, ""]);
    await search("porto");
    expect(alertText()).not.toBeNull();
    await press("Try again");
    expect([alertText(), rows("Find a club").length, focused()]).toEqual([null, 1, "Find a club"]);
  });

  it("come fifty at a time, and a keyboard goes on at the first new one", async () => {
    await many(52);
    await open();
    expect(rows("Find a club")).toHaveLength(50);
    await press("Show more clubs");
    expect([rows("Find a club").length, focused()?.startsWith("Club 2Porto"), buttons()]).toEqual([52, true, ["Search"]]);
    await search("porto");
    expect([rows("Find a club").length, said()]).toEqual([50, "More than 50 clubs found for “porto”."]);
  });

  it("don't take the keyboard from somebody who went back to the search", async () => {
    await many(51);
    await open();
    const release = holdBack(isRead("clubs"));
    await press("Show more clubs");
    expect(button("Show more clubs").getAttribute("aria-busy")).toBe("true");
    field().focus();
    await release();
    expect([rows("Find a club").length, document.activeElement === field()]).toEqual([51, true]);
  });

  it("say under them that the next ones didn't come", async () => {
    await many(51);
    await open();
    here.server.nextRead = [noAnswer()];
    await press("Show more clubs");
    expect([rows("Find a club").length, focused(), buttons()]).toEqual([50, "We couldn’t load this. Check the connection, then try again.", ["Search", "Try again"]]);
    expect(section("Find a club")!.querySelector("ul")!.compareDocumentPosition(document.activeElement!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await press("Try again");
    expect([rows("Find a club").length, focused()?.startsWith("Club 1Porto")]).toEqual([51, true]);
  });

  it("ask for an answer to the age question first", async () => {
    here.server.signedIn = null;
    here.server.nextRead = [Response.json({ code: "age_needed", message: "Confirm that you are 21 or older to see this." }, { status: 403 })];
    await open("/pilot/clubs?text=porto");
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(`/pilot/age?next=${encodeURIComponent("/pilot/clubs?text=porto")}`);
  });

  it("stay for a visitor while a return to the tab asks who is there", async () => {
    here.server.signedIn = null;
    await here.server.start("public");
    await open();
    const coming = comeBack();
    expect(rows("Find a club")).toHaveLength(1);
    await coming;
    expect(here.server.reads).toEqual(["clubs", "clubs"]);
  });

  it("say once that this part is not built", async () => {
    const answer = () => Response.json({ code: "not_ready", message: "x" }, { status: 503 });
    here.server.nextRead = [answer(), answer()];
    expect((await open()).textContent).toBe("This part of Terroir is not ready yet.");
  });
});

describe("a person's own clubs", () => {
  const invite = (clubId: string) => here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
  const mine = () => rows("Your clubs");

  it("show where they stand, private ones too", async () => {
    const [secret, asks, runs] = [await here.server.start("private", "Secret Sippers"), await here.server.start("request", "Garage Reds"), await here.server.start("public", "Porto Pours")];
    await invite(secret);
    await joins(bo)(asks);
    await joins(bo)(runs);
    await here.server.run(ana, { kind: "set_role", clubId: runs, memberId: member(bo), role: "organiser" });
    await open();
    expect(mine().sort()).toEqual([
      "Garage RedsPorto · Ask to join · 1 memberYou asked to join", "Porto PoursPorto · Open to everyone · 2 membersYou’re a member · You’re asked to run it too", "Secret SippersPorto · Private · 1 memberYou’re invited",
    ]);
  });

  it("tell an organiser who waits", async () => {
    here.server.signedIn = ana;
    const clubId = await here.server.start("request", "Garage Reds");
    await joins(bo)(clubId);
    await open();
    expect(mine()).toEqual(["Garage RedsPorto · Ask to join · 1 memberYou run this club · 1 person asks to join"]);
    await joins(cy)(clubId);
    await comeBack();
    expect(mine()[0]).toContain("2 people ask to join");
  });

  it("stand above the search, which waits for them so that nothing moves", async () => {
    await joins(bo)(await here.server.start("public"));
    const release = holdBack(isRead("mine"));
    const page = await open();
    expect(page.textContent).toBe("Loading…");
    await release();
    expect([mine().length, rows("Find a club").length]).toEqual([1, 1]);
    // From then on it stays, also while they are read again.
    const again = holdBack(isRead("mine"));
    await comeBack();
    expect([mine().length, rows("Find a club").length]).toEqual([1, 1]);
    await again();
  });

  it("don't keep the search away when they can't be read", async () => {
    await joins(bo)(await here.server.start("public"));
    // Both are asked for at once, and this one goes first.
    here.server.nextRead = [noAnswer()];
    await open();
    expect([section("Your clubs")?.textContent, rows("Find a club").length]).toEqual(["Your clubsWe couldn’t load this. Check the connection, then try again.Try again", 1]);
    expect(button("Try again").getAttribute("aria-label")).toBe("Try again: your clubs");
    const release = holdBack(isRead("mine"));
    await press("Try again");
    expect([section("Your clubs")?.textContent, focused()?.startsWith("Your clubs")]).toEqual(["Your clubsLoading…", true]);
    await release();
    expect([mine().length, focused()?.startsWith("Your clubs")]).toEqual([1, true]);
  });

  it("still open when only the search has no answer", async () => {
    await joins(bo)(await here.server.start("public"));
    const real = fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.includes("view=clubs") ? noAnswer() : real(url, init)));
    await open();
    expect([section("Your clubs")?.querySelector("a")?.textContent, buttons()]).toEqual([expect.stringContaining("Tuesday Tasters"), ["Search", "Try again"]]);
  });

  it("show a club that was still being started when they were read", async () => {
    // The request is on its way, and the server hasn't had it yet.
    let arrives!: () => void;
    const gate = new Promise<void>((done) => { arrives = done; }), real = fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => { if (init?.method === "POST") await gate; return real(url, init); });
    void sendClubs({ version: 1, accountId: bo, operationKey: uuid(60), command: { kind: "start_club", name: "Slow Sippers", about: null, area: null, access: "public" } });
    await open();
    expect(section("Your clubs")).toBeUndefined();
    await act(async () => arrives());
    await settle();
    expect(mine()).toEqual([expect.stringContaining("Slow Sippers")]);
  });

  it("make room for the search when it turns out that there are none", async () => {
    here.server.nextRead = [noAnswer()];
    await open();
    await press("Try again");
    expect([section("Your clubs"), document.activeElement !== document.body]).toEqual([undefined, true]);
  });

  it.each([
    ["somebody who hasn't joined Terroir", () => refusal("PEOPLE_NOT_JOINED")], ["anybody while they aren't built", () => Response.json({ code: "not_ready", message: "x" }, { status: 503 })],
  ])("stay out of sight without a word for %s", async (_who, answer) => {
    await here.server.start("public");
    here.server.nextRead = [answer()];
    await open();
    expect([section("Your clubs"), rows("Find a club").length, alertText()]).toEqual([undefined, 1, null]);
  });

  it("say so when the account is turned off, and the search still finds clubs", async () => {
    await here.server.start("public");
    here.server.clubs.members.get(member(bo))!.disabled = true;
    await open();
    expect([section("Your clubs")?.querySelector("[role=alert]")?.textContent, rows("Find a club").length]).toEqual(["This account is turned off.", 1]);
  });

  it("come fifty at a time", async () => {
    await many(52, joins(bo));
    await open();
    expect(mine()).toHaveLength(50);
    await press("Show more of your clubs");
    expect([mine().length, focused()?.startsWith("Club 2Porto")]).toEqual([52, true]);
  });

  it("are gone for the next person at once", async () => {
    await invite(await here.server.start("private", "Secret Sippers"));
    const page = await open();
    await signIn(here.server, cy);
    expect(page.textContent).not.toContain("Secret");
  });

  it("are gone too for somebody who took over the sign-in without a word of it here", async () => {
    await invite(await here.server.start("private", "Secret Sippers"));
    const page = await open();
    here.server.signedIn = cy;
    const release = holdBack(isRead("mine"));
    await comeBack();
    expect(page.textContent).not.toContain("Secret");
    await release();
    expect(page.textContent).not.toContain("Secret");
  });
});

describe("somebody whose age answer is missing, for whom no club opens", () => {
  it("can still leave a club, take back a request and say no, and sees which club it is", async () => {
    const [open_, asks] = [await here.server.start("public", "Porto Pours"), await here.server.start("request", "Garage Reds")];
    for (const clubId of [open_, asks]) await joins(bo)(clubId);
    here.server.clubs.members.get(member(bo))!.ageConfirmed = false;
    await open();
    expect([rows("Your clubs"), section("Your clubs")?.querySelector("a"), link("Open your profile") !== null]).toEqual([["Garage RedsYou asked to joinTake back your request", "Porto PoursYou’re a memberLeave the club"], null, true]);
    expect([...document.querySelectorAll('[role="group"]')].map((one) => document.getElementById(one.getAttribute("aria-labelledby")!)?.textContent)).toEqual(["Garage RedsYou asked to join", "Porto PoursYou’re a member"]);
    await press("Leave the club");
    expect(focused()).toBe("Leave the club? The club is open to everyone right now, but that can change. You won’t find what was written in the club’s chat any more, even if you come back. What you wrote there stays. If a message there should be reported or deleted, do that first.");
    await press("Leave");
    expect([rows("Your clubs").length, said().split("|")[0]]).toEqual([1, "You left the club."]);
    await press("Take back your request");
    expect(section("Your clubs")?.textContent).toBe("Your clubsYou took back your request.");
  });

  it("keeps the ways out while the search is read again, or can't be", async () => {
    await joins(bo)(await here.server.start("public", "Porto Pours"));
    here.server.clubs.members.get(member(bo))!.ageConfirmed = false;
    await open();
    await press("Leave the club");
    const release = holdBack(isRead("clubs"));
    await comeBack();
    expect(buttons()).toEqual(["Stay", "Leave", "Search"]);
    await release();
    expect(buttons()).toEqual(["Stay", "Leave", "Search"]);
    const real = fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.includes("view=clubs") ? noAnswer() : real(url, init)));
    await comeBack();
    expect(buttons()).toEqual(["Stay", "Leave", "Search", "Try again"]);
    vi.stubGlobal("fetch", real);
    // They answered on another tab.
    here.server.clubs.members.get(member(bo))!.ageConfirmed = true;
    await comeBack();
    expect([buttons(), section("Your clubs")?.querySelector("a") !== null]).toEqual([["Search"], true]);
  });

  it("isn't taken to an open question about one club by a refusal at another", async () => {
    for (const [name, access] of [["Porto Pours", "public"], ["Garage Reds", "request"]] as const) await joins(bo)(await here.server.start(access, name));
    here.server.clubs.members.get(member(bo))!.ageConfirmed = false;
    await open();
    await press("Leave the club");
    const shown = vi.fn();
    HTMLElement.prototype.scrollIntoView = shown;
    here.server.next = [refusal("SAFETY_SLOW_DOWN"), refusal("SAFETY_SLOW_DOWN"), refusal("SAFETY_SLOW_DOWN")];
    await press("Take back your request");
    expect([shown.mock.calls, document.querySelectorAll("li [role=alert]").length, button("Stay") !== undefined]).toEqual([[], 1, true]);
    // Nor when the refusal at this one goes with a press at the other.
    await press("Leave");
    expect(shown).toHaveBeenCalledOnce();
    await press("Take back your request");
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    expect([shown.mock.calls.length, document.querySelectorAll("li [role=alert]").length]).toEqual([1, 1]);
  });

  it("sees the whole question again when a notice about the list comes above it", async () => {
    await joins(bo)(await here.server.start("public", "Porto Pours"));
    here.server.clubs.members.get(member(bo))!.ageConfirmed = false;
    await open();
    const seen: (string | null)[] = [], real = fetch;
    HTMLElement.prototype.scrollIntoView = function scrollIntoView(this: HTMLElement) { seen.push(this.textContent); };
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.includes("view=mine") ? noAnswer() : real(url, init)));
    await press("Leave the club");
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    expect([seen.length, seen[1], section("Your clubs")?.querySelector("[role=alert]") !== null]).toEqual([2, seen[0], true]);
  });

  it("hears that a closed club can't be read any more, and doesn't see an old place while it is read again", async () => {
    const clubId = await here.server.start("public", "Porto Pours");
    await joins(bo)(clubId);
    await here.server.run(ana, { kind: "close_club", clubId });
    here.server.clubs.members.get(member(bo))!.ageConfirmed = false;
    await open();
    await press("Leave the club");
    expect(focused()).toBe("Leave the club? This club is closed. If you leave, you can’t read it or its chat any more. What you wrote there stays. If a message there should be reported or deleted, do that first.");
    const release = holdBack(isRead("mine"));
    await press("Leave");
    expect(rows("Your clubs")).toEqual(["Porto Pours"]);
    await release();
    expect(rows("Your clubs")).toEqual([]);
  });
});

describe("a club that a moderator took down, which has no page any more", () => {
  const DOWN = "A moderator took this club down. ";
  /** Bo is in two of them, or asks to be. */
  const two = async (access: "public" | "request") => {
    for (const name of ["One", "Two"]) {
      const clubId = await here.server.start(access, name);
      await joins(bo)(clubId);
      here.server.clubs.hide(clubId);
    }
    await open();
  };
  it("lets a person out, and says that there may be no way back", async () => {
    const clubId = await here.server.start("public", "Porto Pours");
    await joins(bo)(clubId);
    here.server.clubs.hide(clubId);
    await open();
    expect(rows("Your clubs")).toEqual([`${DOWN}You’re a member · since December 26, 2026Leave the club`]);
    await press("Leave the club");
    expect(focused()).toBe("Leave the club? You may not be able to come back, even when the club is up again. You won’t find what was written in the club’s chat any more, even if you come back.");
    const release = holdBack(isRead("mine"));
    await press("Leave");
    expect(rows("Your clubs")).toEqual([DOWN]);
    await release();
    expect([rows("Your clubs"), said().split("|")[0], focused()]).toEqual([[], "You left the club.", "You left the club."]);
    // By the next check the words may be untrue.
    await comeBack();
    expect(section("Your clubs")).toBeUndefined();
  });

  it("asks before an invite to it is turned down, and says the same words again for the next one", async () => {
    for (const name of ["One", "Two"]) {
      const clubId = await here.server.start("private", name);
      await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
      here.server.clubs.hide(clubId);
    }
    await open();
    for (const left of [1, 0]) {
      await press("Say no");
      expect([focused(), buttons().slice(0, 2)]).toEqual(["Say no to the invite? You may not be able to come back, even when the club is up again.", ["Keep the invite", "Say no"]]);
      await press("Say no");
      expect([rows("Your clubs").length, focused()]).toEqual([left, "You said no to the invite."]);
    }
  });

  it("doesn't take the second half of a double tap for a press on the next one", async () => {
    const tapAfter = stopClock();
    for (const name of ["One", "Two", "Three"]) {
      const clubId = await here.server.start("request", name);
      await joins(bo)(clubId);
      here.server.clubs.hide(clubId);
    }
    await open();
    // The words are the same after the second one, and only the list is shorter.
    for (const left of [2, 1]) {
      await tapAfter(1000, button("Take back your request"));
      await tapAfter(200, button("Take back your request"));
      expect([here.server.sent.length, rows("Your clubs").length]).toEqual([3 - left, left]);
    }
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await tapAfter(1000, button("Take back your request"));
    await tapAfter(200, button("Take back your request"));
    expect([here.server.sent.length, alertText()?.includes("many times")]).toEqual([3, true]);
    await tapAfter(1000, button("Take back your request"));
    expect(rows("Your clubs")).toEqual([]);
  });

  it("shows a refusal once, beside the club it is about, and drops it with the next visit", async () => {
    await two("public");
    await press("Leave the club");
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await press("Leave");
    expect([document.querySelectorAll('[role="alert"]').length, rows("Your clubs").map((row) => row?.includes("many times"))]).toEqual([1, [true, false]]);
    await comeBack();
    expect(alertText()).toBeNull();
  });

  it("keeps the way out of the others while the list is read again after one is left", async () => {
    await two("request");
    const release = holdBack(isRead("mine"));
    await press("Take back your request");
    expect(rows("Your clubs").map((row) => row?.includes("Take back your request"))).toEqual([false, true]);
    await press("Take back your request");
    expect(rows("Your clubs").map((row) => row?.includes("Take back your request"))).toEqual([false, false]);
    await release();
    expect(rows("Your clubs")).toEqual([]);
  });

  it("keeps nothing of what was done before a press that is refused", async () => {
    await two("request");
    await press("Take back your request");
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await press("Take back your request");
    expect([said().includes("You took back"), alertText()?.includes("many times")]).toEqual([false, true]);
  });

  it.each([
    ["a club that went from the list", async () => {
      const list = await here.server.clubs.as(bo).read({ view: "mine" });
      if (list.ok) await here.server.run(bo, { kind: "leave_club", clubId: list.value.rows[0].clubId });
      await comeBack();
    }],
    ["words that the list didn't come", async () => { here.server.nextRead = [noAnswer(), noAnswer()]; await comeBack(); }],
  ])("doesn't take a tap right after %s moved the buttons", async (_what, happens) => {
    const tapAfter = stopClock();
    await two("request");
    await tapAfter(5000, field());
    await happens();
    await tapAfter(200, button("Take back your request"));
    expect(here.server.sent).toEqual([]);
    await tapAfter(1000, button("Take back your request"));
    expect(here.server.sent).toHaveLength(1);
  });

  it.each([
    ["another club went", async (clubId: string) => { await here.server.run(bo, { kind: "leave_club", clubId }); }], ["the list didn't come", async () => { here.server.nextRead = [noAnswer()]; }],
  ])("doesn't take a tap for a yes when the read behind the question moved it: %s", async (_what, happens) => {
    const tapAfter = stopClock();
    await two("public");
    const list = await here.server.clubs.as(bo).read({ view: "mine" });
    await happens(list.ok ? list.value.rows[0].clubId : "");
    const release = holdBack(isRead("mine"));
    await tapAfter(5000, [...document.querySelectorAll("button")].filter((one) => one.textContent === "Leave the club")[1]);
    await tapAfter(5000, field());
    await release();
    await tapAfter(200, button("Leave"));
    expect(here.server.sent).toEqual([]);
    await tapAfter(1000, button("Leave"));
    expect(here.server.sent).toHaveLength(1);
  });

  it("doesn't take a tap right after a refusal that came late", async () => {
    const tapAfter = stopClock();
    await two("request");
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    const release = holdBack(isCommand, 1), lists = holdBack(isRead("mine"));
    await tapAfter(5000, button("Take back your request"));
    await tapAfter(5000, field());
    await release();
    await tapAfter(200, button("Take back your request"));
    expect(here.server.sent).toHaveLength(1);
    await lists();
  });

  it("doesn't take a tap for what the clubs have just moved there", async () => {
    const tapAfter = stopClock(), clubId = await here.server.start("request");
    await joins(bo)(clubId);
    here.server.clubs.hide(clubId);
    await open();
    here.server.nextRead = [noAnswer(), noAnswer()];
    await comeBack();
    await tapAfter(1000, button("Try again"));
    await tapAfter(200, button("Take back your request"));
    expect(here.server.sent).toEqual([]);
  });

  it("leaves nobody at a question that is gone, and doesn't open it again by itself", async () => {
    here.server.signedIn = ana;
    const clubId = await here.server.start("private");
    here.server.clubs.hide(clubId);
    await open();
    const reads = here.server.reads.length;
    await press("Close the club");
    // It speaks of the club as it is.
    expect(here.server.reads.slice(reads)).toEqual(["mine"]);
    await here.server.run(ana, { kind: "close_club", clubId });
    await comeBack();
    expect([buttons().slice(0, 1), document.activeElement !== document.body]).toEqual([["Leave the club"], true]);
    await press("Leave the club");
    await press("Stay");
    expect([buttons().slice(0, 1), focused()]).toEqual([["Leave the club"], "Leave the club"]);
  });

  it("keeps the words true when the list was read while the answer was on its way", async () => {
    const clubId = await here.server.start("public");
    await joins(bo)(clubId);
    here.server.clubs.hide(clubId);
    await open();
    await press("Leave the club");
    const release = holdBack(isCommand);
    await press("Leave");
    // It was done, and the page hasn't heard yet.
    here.server.nextRead = [noAnswer()];
    await comeBack();
    here.server.nextRead = [noAnswer()];
    await release();
    expect([rows("Your clubs"), said().split("|")[0]]).toEqual([[DOWN], "You left the club."]);
  });

  it("doesn't call somebody back who went on to the search", async () => {
    const clubId = await here.server.start("public");
    await joins(bo)(clubId);
    here.server.clubs.hide(clubId);
    await open();
    await press("Leave the club");
    const release = holdBack(isCommand);
    await press("Leave");
    field().focus();
    await release();
    expect([said().split("|")[0], document.activeElement === field()]).toEqual(["You left the club.", true]);
  });

  it("says of whoever runs it since when they are in it, because they may run it only since later", async () => {
    const clubId = await here.server.start("public");
    await joins(bo)(clubId);
    here.server.time.now += 200 * 86_400_000;
    for (const by of [ana, bo]) await here.server.run(by, { kind: "set_role", clubId, memberId: member(bo), role: "organiser" });
    here.server.clubs.hide(clubId);
    await open();
    expect(rows("Your clubs")).toEqual([`${DOWN}You run this club · in it since December 26, 2026Leave the club`]);
  });

  it("reads the rows before again too, when more are asked for after a read that had no answer", async () => {
    await many(51, joins(bo));
    const last = await here.server.start("public", "Last");
    here.server.time.now += 3_600_001;
    await joins(bo)(last);
    here.server.clubs.hide(last);
    await open();
    await press("Leave the club");
    const real = fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.includes("view=mine") ? noAnswer() : real(url, init)));
    await press("Leave");
    vi.stubGlobal("fetch", real);
    expect([rows("Your clubs")[0], button("Leave the club")]).toEqual([DOWN, undefined]);
    // Still no answer, and that is said of the whole list.
    here.server.nextRead = [noAnswer()];
    await press("Show more of your clubs");
    expect([rows("Your clubs").length, document.querySelector('[aria-label="Try again: your clubs"]') !== null, button("Show more of your clubs") !== undefined]).toEqual([50, true, true]);
    await press("Show more of your clubs");
    expect([rows("Your clubs").length, rows("Your clubs")[0]?.startsWith("Club 51"), section("Your clubs")?.querySelector("[role=alert]")]).toEqual([51, true, null]);
  });

  it("says that it looked again once the rows were read again with the next ones", async () => {
    await many(51, joins(bo));
    const last = await here.server.start("public", "Last");
    here.server.time.now += 3_600_001;
    await joins(bo)(last);
    here.server.clubs.hide(last);
    await open();
    await press("Leave the club");
    const real = fetch;
    here.server.next = ["lost"];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.includes("view=mine") ? noAnswer() : real(url, init)));
    await press("Leave");
    vi.stubGlobal("fetch", real);
    const alerts = () => [...section("Your clubs")!.querySelectorAll("[role=alert]")].map((one) => one.textContent);
    expect(alerts()).toEqual([expect.stringContaining("We couldn’t load this."), expect.stringContaining("we don’t know if this was saved")]);
    await press("Show more of your clubs");
    expect([rows("Your clubs").length, alerts()]).toEqual([52, [expect.stringContaining("so we looked again.")]]);
  });

  it("lets whoever runs it close it", async () => {
    here.server.signedIn = ana;
    here.server.clubs.hide(await here.server.start("public", "Porto Pours"));
    await open();
    await press("Close the club");
    expect(focused()).toBe("Close the club? Nobody can join, change the club or write in its chat any more, and it can’t be opened again.");
    await press("Close it for good");
    expect([said().split("|")[0], buttons()]).toEqual(["The club is closed.", ["Leave the club", "Search"]]);
  });

  it("says why a press did nothing, and shows how it is now", async () => {
    here.server.signedIn = ana;
    const clubId = await here.server.start("public", "Porto Pours");
    here.server.clubs.hide(clubId);
    await open();
    await press("Close the club");
    here.server.next = ["saved but lost"];
    await press("Close it for good");
    expect([alertText(), buttons()]).toEqual(["We didn’t get a clear answer, so we looked again. This page shows how it is now.", ["Leave the club", "Search"]]);
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await press("Leave the club");
    expect(alertText()).toBeNull();
    await press("Leave");
    expect([alertText()?.startsWith("You've done this many times"), rows("Your clubs").length]).toEqual([true, 1]);
  });

  it("says that it looked again also when the club has left the list by then", async () => {
    for (const name of ["One", "Two"]) {
      const clubId = await here.server.start("request", name);
      await joins(bo)(clubId);
      here.server.clubs.hide(clubId);
    }
    await open();
    for (const left of [1, 0]) {
      here.server.next = ["saved but lost"];
      await press("Take back your request");
      expect([rows("Your clubs").length, alertText(), focused()]).toEqual([left, "We didn’t get a clear answer, so we looked again. This page shows how it is now.", alertText()]);
    }
  });

  it("drops what was said about one with a press on the next", async () => {
    for (const name of ["One", "Two"]) {
      const clubId = await here.server.start("public", name);
      await joins(bo)(clubId);
      here.server.clubs.hide(clubId);
    }
    await open();
    await press("Leave the club");
    await press("Leave");
    expect(said()).toContain("You left the club.");
    await press("Leave the club");
    expect(said()).not.toContain("You left the club.");
  });
});
