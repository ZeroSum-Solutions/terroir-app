import { act, StrictMode } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup, mount } from "@/test/render";

import {
  alertText, ana, bo, button, buttons, comeBack, eachTest, focused, holdBack, isCommand, isRead, link, member, noAnswer, press, refusal, said, settle, stopClock, uuid,
} from "../clubs-test-helpers";
import { ClubScreen } from "./club-screen";
import { BEFORE, beforeWords, edit, field, follow, go, leave, namesOf, open, openFields, organiserToo, stored, type, values, went, withPhoto } from "./form-test-helpers";

vi.mock("next/navigation", async () => (await import("../clubs-test-helpers")).navigation);
const here = eachTest(ana);

const names = () => namesOf(here.server);
const keys = () => new Set(here.server.sent.map(({ operationKey }) => operationKey)).size;
const SAVED_TWICE = "Nothing is saved twice.";
/** Types a new club and sends it. */
async function start(name = "Tuesday Tasters") { await open(); type("name", name); await press("Start the club"); }

/** The media route stores what comes, and answers once the function that this returns is called. */
function storesPhotos() {
  const real = fetch as unknown as (url: string, init?: RequestInit) => Promise<Response>;
  let answer!: () => void;
  const gate = new Promise<void>((done) => { answer = done; });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url !== "/api/pilot/media") return real(url, init);
    await gate;
    const { operationKey, command } = JSON.parse(String((init!.body as FormData).get("request")));
    here.server.clubs.photos.set(uuid(802), { accountId: ana, width: 40, height: 30 });
    return Response.json({ version: 1, operationKey, replayed: false, command, photo: { mediaId: uuid(802), width: 40, height: 30 } });
  });
  return async () => { answer(); await vi.waitFor(async () => { await act(async () => {}); if (!document.body.textContent?.includes("1 new photo is ready.")) throw new Error("The photo isn't there."); }); };
}
async function addPhoto() {
  await act(async () => document.querySelector<HTMLInputElement>('form input[type="radio"]:not([name="access"])')!.click());
  const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(picker, "files", { configurable: true, value: [new File(["one"], "one.jpg", { type: "image/jpeg" })] });
  await act(async () => { picker.dispatchEvent(new Event("change", { bubbles: true })); });
}

describe("a club that was sent before", () => {
  it("is waited for by the next form, which can't start it again, and opens once it is there", async () => {
    await open();
    type("name", "Tuesday Tasters");
    const release = holdBack(isCommand);
    await press("Start the club");
    await cleanup();
    await open();
    expect([values()[0], openFields(), beforeWords(), button("Saving…").disabled, button("Cancel").disabled, alertText()]).toEqual(["Tuesday Tasters", [], "You sent this before.", true, true, null]);
    await release();
    expect([await names(), here.server.sent.length, went(), beforeWords()]).toEqual([["Tuesday Tasters"], 1, [expect.stringMatching(/^replace \/pilot\/clubs\/club\?id=/)], null]);
    // It was saved, so the next form is empty.
    await cleanup();
    await open();
    expect([values()[0], beforeWords()]).toEqual(["", null]);
  });

  it("opens for a form that React draws twice, as it does while the app is being built", async () => {
    await open();
    type("name", "Tuesday Tasters");
    const release = holdBack(isCommand);
    await press("Start the club");
    await cleanup();
    await mount(<StrictMode><ClubScreen /></StrictMode>);
    await settle();
    expect(button("Saving…").disabled).toBe(true);
    await release();
    expect([await names(), here.server.sent.length, went().length]).toEqual([["Tuesday Tasters"], 1, 1]);
  });

  it("is waited for from the first moment of the next form, which doesn't say that nobody knows", async () => {
    await open();
    type("name", "Tuesday Tasters");
    const release = holdBack(isCommand);
    await press("Start the club");
    await cleanup();
    const drawn: string[] = [], watch = new MutationObserver(() => { drawn.push(document.body.textContent ?? ""); });
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    await open();
    watch.disconnect();
    expect([drawn.some((words) => words.includes("Saving…")), drawn.some((words) => words.includes(SAVED_TWICE) || words.includes("Send it again"))]).toEqual([true, false]);
    await release();
    expect([await names(), here.server.sent.length]).toEqual([["Tuesday Tasters"], 1]);
  });

  it.each([
    ["the host", () => new Response(null, { status: 429 })], ["the gate", () => Response.json({ message: "Request not allowed." }, { status: 403 })],
    ["a part that isn't there", () => Response.json({ code: "not_ready", message: "x" }, { status: 503 })],
  ])("isn't started twice when the second try is turned away by %s, which can't know of the first", async (_who, answer) => {
    here.server.next = ["saved but lost", answer()];
    await start();
    await press("Send it again");
    expect([openFields(), alertText()?.endsWith(SAVED_TWICE)]).toEqual([[], true]);
    await press("Send it again");
    expect([await names(), keys(), went().length]).toEqual([["Tuesday Tasters"], 1, 1]);
  });

  it("can be changed after the first try was turned away, because nothing was saved", async () => {
    here.server.next = [new Response(null, { status: 429 })];
    await start();
    expect([openFields().length > 0, alertText()?.includes("nothing was saved")]).toEqual([true, true]);
  });

  it("names what is missing in the person's account when only that keeps them from hearing it", async () => {
    here.server.next = ["saved but lost", Response.json({ code: "age_needed", message: "Confirm your age." }, { status: 403 })];
    await start();
    await press("Send it again");
    expect([openFields(), alertText()?.endsWith(SAVED_TWICE), link("Confirm your age")?.getAttribute("href")]).toEqual([[], true, "/pilot/age"]);
  });

  it("isn't started twice in a tab that can keep nothing", async () => {
    vi.stubGlobal("sessionStorage", { length: 0, key: () => null, getItem: () => null, removeItem: () => {}, clear: () => {}, setItem: () => { throw new DOMException("Full", "QuotaExceededError"); } });
    here.server.next = ["saved but lost"];
    await start();
    await press("Send it again");
    expect([await names(), keys(), went().length]).toEqual([["Tuesday Tasters"], 1, 1]);
  });

  it("is told why it was refused in the next form too, where the words can be changed then", async () => {
    await open();
    type("name", "Tuesday Tasters");
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    const release = holdBack(isCommand);
    await press("Start the club");
    await cleanup();
    await open();
    await release();
    expect([alertText()?.startsWith("You've done this many times"), field("name").disabled, beforeWords()]).toEqual([true, false, BEFORE]);
    type("name", "Porto Pours");
    await press("Start the club");
    expect([await names(), keys()]).toEqual([["Porto Pours"], 2]);
  });

  it("can only be sent as it was while nobody knows if it was saved, also in the next form", async () => {
    here.server.next = ["saved but lost"];
    await start();
    expect(openFields()).toEqual([]);
    await cleanup();
    await open();
    expect([values()[0], openFields(), beforeWords(), alertText()?.endsWith(SAVED_TWICE), button("Start with an empty form").disabled]).toEqual(["Tuesday Tasters", [], "You sent this before.", true, true]);
    // Still nobody knows.
    here.server.next = ["lost"];
    await press("Send it again");
    expect([openFields(), alertText()?.endsWith(SAVED_TWICE)]).toEqual([[], true]);
    await press("Send it again");
    expect([await names(), keys(), went().length]).toEqual([["Tuesday Tasters"], 1, 1]);
  });

  it("takes its photos with it, which the next form doesn't show", async () => {
    const arrives = storesPhotos();
    await open();
    type("name", "Tuesday Tasters");
    await addPhoto();
    await arrives();
    here.server.next = ["saved but lost"];
    await press("Start the club");
    await cleanup();
    await open();
    expect([beforeWords(), document.querySelector("form li")]).toEqual(["You sent this before. Its photos go with it, though this page doesn’t show them now.", null]);
    await press("Send it again");
    expect([await names(), keys()]).toEqual([["Tuesday Tasters"], 1]);
  });

  it("can be changed again after a clear no to the second try", async () => {
    here.server.next = ["lost", refusal("SAFETY_SLOW_DOWN")];
    await start();
    await press("Send it again");
    expect([field("name").disabled, button("Start the club").disabled]).toEqual([false, false]);
    await cleanup();
    await open();
    expect([values()[0], field("name").disabled, alertText()]).toEqual(["Tuesday Tasters", false, null]);
  });

  it("is dropped by Cancel", async () => {
    here.server.next = ["lost"];
    await start();
    await press("Cancel");
    await cleanup();
    await open();
    expect([values()[0], openFields().length > 0, alertText()]).toEqual(["", true, null]);
  });

  it("isn't started twice when another club is changed in between", async () => {
    const other = await here.server.start("public", "Porto Pours");
    here.server.next = ["saved but lost"];
    await start();
    await go(`id=${other}&show=edit`);
    type("about", "New words");
    await press("Save");
    await go("");
    await press("Send it again");
    expect([await names(), await stored(here.server, other)]).toEqual([["Tuesday Tasters", "Porto Pours"], expect.objectContaining({ about: "New words" })]);
  });

  it("leaves the words of another form alone when its answer comes late", async () => {
    await open();
    type("name", "Tuesday Tasters");
    const release = holdBack(isCommand);
    await press("Start the club");
    await cleanup();
    // As if they were typed in another window of the same tab.
    const slot = Object.keys(sessionStorage).find((name) => name.includes("draft:club:new"))!, words = JSON.stringify({ version: null, words: { name: "Porto Pours", area: "", about: "", access: "request" } });
    sessionStorage.setItem(slot, words);
    await release();
    expect([await names(), sessionStorage.getItem(slot)]).toEqual([["Tuesday Tasters"], words]);
  });
});

describe("a change that was sent before", () => {
  it("still says that the club changed since, however often it was sent", async () => {
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("name", "Porto Pours");
    here.server.next = ["lost", "lost"];
    await press("Save");
    await cleanup();
    await here.server.run(ana, { kind: "save_club", clubId, expectedVersion: 1, name: "Their name", about: null, area: null, access: "public" });
    for (let time = 0; time < 2; time += 1) {
      await edit(clubId);
      await press("Send it again");
      if (time === 0) await cleanup();
    }
    expect(beforeWords()).toBe(`${BEFORE} The club changed since then, so check everything before you save.`);
  });

  it("says it of words from before that were sent, refused, and found again", async () => {
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("name", "Porto Pours");
    await cleanup();
    await here.server.run(ana, { kind: "save_club", clubId, expectedVersion: 1, name: "Their name", about: null, area: null, access: "public" });
    await edit(clubId);
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await press("Save");
    await cleanup();
    await edit(clubId);
    expect([values()[0], beforeWords()]).toEqual(["Porto Pours", `${BEFORE} The club changed since then, so check everything before you save.`]);
  });

  it("goes on to the club for somebody who went back and forward meanwhile", async () => {
    follow();
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("name", "Porto Pours");
    const release = holdBack(isCommand);
    await press("Save");
    await go(`id=${clubId}`);
    await go(`id=${clubId}&show=edit`);
    expect([values()[0], button("Saving…").disabled, alertText()]).toEqual(["Porto Pours", true, null]);
    await release();
    expect([document.querySelector("h1")?.textContent, said(), alertText(), window.location.search]).toEqual(["Porto Pours", "Your changes are saved.", null, `?id=${clubId}`]);
  });

  it("is found out by sending it again, and the club is shown as it is", async () => {
    follow();
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("name", "Porto Pours");
    here.server.next = ["saved but lost"];
    await press("Save");
    await cleanup();
    // The form opens on the club as it was saved, and still nobody has told them.
    await edit(clubId);
    expect([values()[0], alertText()?.endsWith(SAVED_TWICE)]).toEqual(["Porto Pours", true]);
    await press("Send it again");
    expect([document.querySelector("h1")?.textContent, said(), (await stored(here.server, clubId))?.clubVersion]).toEqual(["Porto Pours", "Your changes are saved.", 2]);
  });

  it("shows the words again also when the club has been closed since, to copy them", async () => {
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("about", "New words");
    here.server.next = ["lost"];
    await press("Save");
    await cleanup();
    await here.server.run(ana, { kind: "close_club", clubId });
    await edit(clubId);
    await press("Send it again");
    expect([values()[2], alertText()?.startsWith("This club is closed now, so this can’t be saved. Copy what you want to keep."), button("Save").disabled]).toEqual(["New words", true, true]);
    await press("Cancel");
    await cleanup();
    await edit(clubId);
    expect([field("about"), document.body.textContent?.includes("You can’t change this club now.")]).toEqual([null, true]);
  });

  it("says that the club changed since, when it was not saved and somebody else was first", async () => {
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("name", "Porto Pours");
    here.server.next = ["lost"];
    await press("Save");
    await cleanup();
    await here.server.run(ana, { kind: "save_club", clubId, expectedVersion: 1, name: "Their name", about: null, area: null, access: "public" });
    await edit(clubId);
    await press("Send it again");
    expect([values()[0], beforeWords(), button("Save").disabled]).toEqual(["Porto Pours", `${BEFORE} The club changed since then, so check everything before you save.`, false]);
  });

  it("opens the form with the newest club, and says so when that can't be read", async () => {
    follow();
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("name", "Porto Pours");
    here.server.nextRead = [noAnswer()];
    await press("Save");
    expect(document.querySelector("h1")?.textContent).toBe("Tuesday Tasters");
    await go(`id=${clubId}&show=edit`);
    expect([document.querySelector("form"), alertText()?.startsWith("We couldn’t load this.")]).toEqual([null, true]);
    const release = holdBack(isRead("club"));
    await press("Try again");
    expect([document.querySelector("form"), said()]).toEqual([null, "Loading…"]);
    await release();
    expect([values()[0], beforeWords()]).toEqual(["Porto Pours", null]);
  });
});

describe("the question before somebody leaves", () => {
  it("goes when the change is saved, and doesn't say that it isn't", async () => {
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("about", "New words");
    const saves = holdBack(isCommand);
    await press("Save");
    await leave();
    expect(focused()).toBe("This is still being saved. If you leave now, you won’t see how it ends.");
    const reads = holdBack(isRead("club"));
    await saves();
    expect([buttons().slice(-2), document.activeElement]).toEqual([["Saving…", "Cancel"], document.querySelector("form")]);
    await reads();
    expect(went()).toEqual([`replace /pilot/clubs/club?id=${clubId}`]);
  });

  describe("beside something else that holds unsaved words, such as a question to Ask", () => {
    /** It listens after the form does, and stops every way out until it is done. */
    function holds() {
      const stop = vi.fn((event: Event) => { if (!event.defaultPrevented) event.preventDefault(); });
      window.addEventListener("terroir:workspace-navigation", stop);
      onTestFinished(() => window.removeEventListener("terroir:workspace-navigation", stop));
      return () => window.removeEventListener("terroir:workspace-navigation", stop);
    }

    it.each([["leaves", "Leave without saving", "/pilot/wines"], ["cancels", "Cancel", "replace /pilot/clubs"]])("stays when somebody %s, and goes once nothing holds them", async (_what, words, to) => {
      await open();
      const done = holds();
      type("name", "Tuesday Tasters");
      if (words !== "Cancel") await leave();
      await press(words);
      expect([went(), field("name").value, button(words).disabled]).toEqual([[], "Tuesday Tasters", false]);
      done();
      // The words can still be lost, so another way out asks again.
      expect(await leave()).toBe(false);
      if (words === "Cancel") await press("Stay here");
      await press(words);
      expect(went()).toEqual([to]);
    });

    it("calls nobody back to the club who left with the last yes there while it was being saved", async () => {
      await open();
      const done = holds(), release = holdBack(isCommand);
      type("name", "Tuesday Tasters");
      await press("Start the club");
      await leave();
      await press("Leave anyway");
      done();
      // The same way out again, with the yes that the other question got.
      await act(async () => { requestWorkspaceNavigation("/pilot/wines", { asked: true }); });
      await release();
      expect(went()).toEqual([]);
    });

    it("goes on to the club once it is saved, when a link was stopped", async () => {
      const clubId = await here.server.start("public");
      await edit(clubId);
      holds();
      type("about", "New words");
      const reads = holdBack(isRead("club"));
      await press("Save");
      expect(await leave()).toBe(false);
      await reads();
      expect(went()).toEqual([`replace /pilot/clubs/club?id=${clubId}`]);
    });
  });

  it("isn't needed once it is saved, and nobody is called back from where they went", async () => {
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("about", "New words");
    const reads = holdBack(isRead("club"));
    await press("Save");
    expect([button("Saving…").disabled, await leave()]).toEqual([true, true]);
    await reads();
    expect(went()).toEqual([]);
  });

  it("still goes on to the club when a link was pressed before, and led nowhere", async () => {
    await open();
    expect(await leave()).toBe(true);
    type("name", "Tuesday Tasters");
    await press("Start the club");
    expect([went().length, went()[0]]).toEqual([1, expect.stringContaining("replace /pilot/clubs/club?id=")]);
  });

  it("still goes on to the club when the way out was signing out, which can be stopped", async () => {
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("about", "New words");
    const reads = holdBack(isRead("club"));
    await press("Save");
    await leave("sign-out");
    await reads();
    expect(went()).toEqual([`replace /pilot/clubs/club?id=${clubId}`]);
  });

  it("brings both answers into view again when the notice about a lost answer comes above them", async () => {
    await open();
    type("name", "Tuesday Tasters");
    here.server.next = ["lost"];
    const release = holdBack(isCommand);
    await press("Start the club");
    const seen: (string | null)[] = [];
    HTMLElement.prototype.scrollIntoView = function scrollIntoView(this: HTMLElement) { seen.push(this.textContent); };
    await leave();
    expect(seen).toEqual([expect.stringMatching(/^This is still being saved\..*Stay hereLeave anyway$/)]);
    await release();
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    expect(seen.at(-1)).toMatch(/^We don’t know if this was saved\..*Stay hereLeave anyway$/);
  });

  it("brings them into view again too when the club turns out to have changed", async () => {
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("about", "New words");
    await leave();
    const seen: (string | null)[] = [];
    HTMLElement.prototype.scrollIntoView = function scrollIntoView(this: HTMLElement) { seen.push(this.textContent); };
    await here.server.run(ana, { kind: "save_club", clubId, expectedVersion: 1, name: "Their name", about: null, area: null, access: "public" });
    await comeBack();
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    expect([alertText()?.startsWith("This club changed after you opened it"), seen]).toEqual([true, [expect.stringMatching(/Stay hereLeave without saving$/)]]);
  });

  it("gives the keyboard a place when somebody stays while it is being saved", async () => {
    await open();
    type("name", "Tuesday Tasters");
    const release = holdBack(isCommand);
    await press("Start the club");
    await leave();
    await press("Stay here");
    expect([buttons().slice(-2), document.activeElement]).toEqual([["Saving…", "Cancel"], document.querySelector("form")]);
    await release();
  });

  it("doesn't take the second half of a double tap on Stay for a press on the button that comes there", async () => {
    const tapAfter = stopClock();
    await open();
    type("name", "Half a name");
    await leave();
    await tapAfter(1000, button("Stay here"));
    await tapAfter(130, button("Start the club"));
    expect(here.server.sent).toEqual([]);
    await tapAfter(1000, button("Start the club"));
    expect(await names()).toEqual(["Half a name"]);
  });

  it.each([
    ["outdated terms", { consent: "outdated" }], ["an age answer that is missing", { ageConfirmed: false }],
  ] as const)("keeps the words of somebody who has to do something about %s first", async (_what, needs) => {
    Object.assign(here.server.clubs.members.get(member(ana))!, needs);
    await start();
    expect([field("name").disabled, link("Open your profile")?.getAttribute("href")]).toEqual([false, "/pilot/people/me"]);
    expect(await leave("/pilot/people/me")).toBe(false);
    expect(focused()).toBe("This isn’t saved yet. The words you typed are still here when you come back. Photos aren’t.");
    await press("Leave for now");
    expect(went()).toEqual(["/pilot/people/me"]);
    await cleanup();
    Object.assign(here.server.clubs.members.get(member(ana))!, { consent: "given", ageConfirmed: true });
    await open();
    expect([values()[0], beforeWords()]).toEqual(["Tuesday Tasters", BEFORE]);
    await press("Start the club");
    expect(await names()).toEqual(["Tuesday Tasters"]);
  });
});

describe("what the form says", () => {
  it("names the reason of the person's own account, and saves once it is put right", async () => {
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("about", "Ten minutes of words");
    const me = here.server.clubs.members.get(member(ana))!;
    me.ageConfirmed = false;
    await press("Save");
    expect([alertText()?.startsWith("Confirm that you are 21 or older first."), link("Open your profile") !== null, button("Save").disabled]).toEqual([true, true, false]);
    me.ageConfirmed = true;
    await comeBack();
    await press("Save");
    expect((await stored(here.server, clubId))?.about).toBe("Ten minutes of words");
  });

  it("finds a hidden character in a name that looks right", async () => {
    await open();
    type("name", "Loire\u200b Letters");
    await press("Start the club");
    expect([alertText(), here.server.sent]).toEqual(["There is a hidden character in this. Paste it as plain text, or type it again.", []]);
  });

  it("doesn't take a space at the end for a change", async () => {
    follow();
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("area", "Porto ");
    expect(await leave()).toBe(true);
    await press("Save");
    expect([here.server.sent, document.querySelector("h1")?.textContent, said()]).toEqual([[], "Tuesday Tasters", ""]);
  });

  it("explains each way to join beside its own words", async () => {
    await open();
    const label = (value: string) => document.querySelector(`[name="access"][value="${value}"]`)?.closest("label")?.textContent;
    expect([label("public"), label("request"), label("private")?.startsWith("PrivateOnly the people in it and the people you invite see it.")]).toEqual([
      "Open to everyoneAnyone can find it, and every member of Terroir can join at once.", "Ask to joinAnyone can find it. An organiser says yes or no to each person.", true,
    ]);
  });

  it("calls a version the newest only as long as it is", async () => {
    const clubId = await here.server.start("public");
    const theirs = (expectedVersion: number) => here.server.run(ana, { kind: "save_club", clubId, expectedVersion, name: `Name ${expectedVersion}`, about: null, area: null, access: "public" });
    await edit(clubId);
    await theirs(1);
    await comeBack();
    await press("Open the newest version");
    expect(said()).toBe("This is the newest version.");
    await theirs(2);
    await comeBack();
    expect([said(), alertText()?.startsWith("This club changed after you opened it")]).toEqual(["", true]);
  });

  it("goes to the top before the next page, which would open at its end on a phone held sideways", async () => {
    const top = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    await start();
    expect([top.mock.calls, went().length]).toEqual([[[0, 0]], 1]);
    await cleanup();
    await open();
    await press("Cancel");
    expect([top.mock.calls.length, went().at(-1)]).toEqual([2, "replace /pilot/clubs"]);
  });

  it("lets nobody cancel what is on its way", async () => {
    await open();
    type("name", "Tuesday Tasters");
    const release = holdBack(isCommand);
    await press("Start the club");
    expect(button("Cancel").disabled).toBe(true);
    await release();
  });
});

describe("the photos in the form", () => {
  it("are saved when only the words about one changed", async () => {
    const clubId = await here.server.start("request"), { mediaId } = await withPhoto(here.server, clubId);
    await edit(clubId);
    const about = [...document.querySelectorAll<HTMLInputElement>("form li input")][0];
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(about, "Twelve friends at one long table");
      about.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("Save");
    expect((await stored(here.server, clubId))?.photos).toEqual([expect.objectContaining({ mediaId, description: "Twelve friends at one long table" })]);
  });

  it("are waited for, and the notice about it goes when they are there", async () => {
    const arrives = storesPhotos();
    await open();
    type("name", "Tuesday Tasters");
    await addPhoto();
    await press("Start the club");
    expect(alertText()).toBe("A photo isn’t ready yet. Wait for it, or remove it.");
    await arrives();
    expect(alertText()).toBeNull();
    await press("Start the club");
    expect(here.server.sent.map(({ command }) => command)).toEqual([expect.objectContaining({ photos: { photos: [{ mediaId: uuid(802), description: null }], shown: [] } })]);
  });
});

describe("somebody else who runs the club", () => {
  it("finds their own words, and not those of the person before them", async () => {
    const clubId = await here.server.start("public");
    await organiserToo(here.server, clubId);
    here.server.next = ["lost"];
    await edit(clubId);
    type("about", "Words of Ana");
    await press("Save");
    await cleanup();
    here.server.signedIn = bo;
    await edit(clubId);
    expect([field("about").value.startsWith("One region a month."), openFields().length > 0, beforeWords()]).toEqual([true, true, null]);
  });
});
