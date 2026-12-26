import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup } from "@/test/render";

import {
  alertText, ana, bo, button, buttons, comeBack, eachTest, focused, holdBack, isCommand, isRead, link, loseAccount, member, noAnswer, press, refusal, said, settle, signIn,
} from "../clubs-test-helpers";
import { access, BEFORE, beforeWords, choose, edit, field, follow, go, leave, namesOf, open, organiserToo, stored, type, values, went, withPhoto } from "./form-test-helpers";

vi.mock("next/navigation", async () => (await import("../clubs-test-helpers")).navigation);
const here = eachTest(ana);

const clubs = async () => (await namesOf(here.server)).length;
const commands = () => here.server.sent.map(({ command }) => command);

describe("starting a club", () => {
  it("asks a visitor to sign in, and comes back here", async () => {
    here.server.signedIn = null;
    await open();
    expect([link("Sign in")?.getAttribute("href"), buttons(), here.server.reads]).toEqual([`/login?next=${encodeURIComponent("/pilot/clubs/club")}`, [], []]);
  });

  it("says before anything is typed that only members of Terroir can", async () => {
    here.server.clubs.leaveTerroir(ana);
    await open();
    expect([link("Join Terroir")?.getAttribute("href"), document.querySelector("form")]).toEqual(["/pilot/people/join", null]);
  });

  it("starts one from what was typed, once for two presses, and opens its page", async () => {
    await open();
    expect(values()).toEqual(["", "", "", "request"]);
    type("name", " Tuesday Tasters ");
    type("about", "One region a month.\n\nBring a glass.");
    choose("private");
    const start = button("Start the club");
    await act(async () => { start.click(); start.click(); });
    await settle();
    expect(commands()).toEqual([{ kind: "start_club", name: "Tuesday Tasters", area: null, about: "One region a month.\n\nBring a glass.", access: "private", photos: { photos: [], shown: [] } }]);
    expect(went()).toEqual([expect.stringMatching(/^replace \/pilot\/clubs\/club\?id=/)]);
    // The page is on its way, and a press now would start a second club.
    expect([button("Saving…").disabled, button("Cancel").disabled]).toEqual([true, true]);
  });

  it("puts a space for a tab, which comes with words from a table", async () => {
    await open();
    type("name", "Tuesday\tTasters");
    type("about", "Region\tWine\n");
    await press("Start the club");
    expect(commands()).toEqual([expect.objectContaining({ name: "Tuesday Tasters", about: "Region Wine" })]);
  });

  it.each([["name", "", "Give the club a name."], ["name", "@tasters", "without an @"], ["area", "Porto\u202e", "a hidden character"], ["about", "Wine\u0007", "a hidden character"]])(
    "says what is wrong with the %s %j and goes there", async (name, text, words) => {
      await open();
      type("name", "Tuesday Tasters");
      type(name, text);
      await press("Start the club");
      expect([here.server.sent, document.activeElement, alertText()?.includes(words), field(name).getAttribute("aria-invalid")]).toEqual([[], field(name), true, "true"]);
    });

  it("keeps the words as they are after no answer, and starts only one club", async () => {
    here.server.next = ["saved but lost"];
    await open();
    type("name", "Tuesday Tasters");
    await press("Start the club");
    expect([field("name").disabled, alertText()?.includes("Nothing is saved twice")]).toEqual([true, true]);
    await press("Send it again");
    expect([await clubs(), went().length]).toEqual([1, 1]);
  });

  it("starts only one club when the page is opened again after no answer", async () => {
    await open();
    type("name", "Tuesday Tasters");
    here.server.next = ["saved but lost"];
    await press("Start the club");
    await cleanup();
    await open();
    await press("Send it again");
    expect([commands().length, await clubs()]).toEqual([2, 1]);
  });

  it("keeps the words through a check of the account that has no answer, and a warning that nobody knows", async () => {
    here.server.next = ["saved but lost"];
    await open();
    type("name", "Tuesday Tasters");
    await press("Start the club");
    const back = loseAccount();
    await comeBack();
    expect(alertText()).toContain("Anything you typed is still here.");
    back();
    await press("Try again");
    expect([values(), alertText()?.includes("Nothing is saved twice")]).toEqual([["Tuesday Tasters", "", "", "request"], true]);
    await press("Send it again");
    expect(await clubs()).toBe(1);
  });

  it("says that the sign-in ended, and has the words when the same person is back", async () => {
    await open();
    type("name", "Tuesday Tasters");
    here.server.signedIn = null;
    await press("Start the club");
    expect([alertText(), link("Sign in") !== null, document.querySelector("form")]).toEqual(["You were signed out. Sign in again, and the words you typed are here. Photos may have to be added again.", true, null]);
    await signIn(here.server, ana);
    // The sign-in can end after the club was started, so nobody knows.
    expect([values()[0], beforeWords(), field("name").disabled]).toEqual(["Tuesday Tasters", "You sent this before.", true]);
    await press("Send it again");
    expect([await clubs(), here.server.sent.length]).toEqual([1, 2]);
  });

  it("shows nobody else what somebody typed", async () => {
    await open();
    type("name", "Tuesday Tasters");
    await signIn(here.server, bo);
    expect(values()).toEqual(["", "", "", "request"]);
    await signIn(here.server, ana);
    expect(values()).toEqual(["", "", "", "request"]);
  });

  it("has the words after the browser's own way back, until the person drops them", async () => {
    const clubId = await here.server.start("public");
    await open();
    type("name", "Porto Pours");
    choose("private");
    await go(`id=${clubId}`);
    // They belong to that form alone.
    await go(`id=${clubId}&show=edit`);
    expect([values()[0], document.querySelector("form")?.textContent?.includes(BEFORE)]).toEqual(["Tuesday Tasters", false]);
    await go("");
    expect([values(), button("Start with an empty form") !== undefined]).toEqual([["Porto Pours", "", "", "private"], true]);
    await press("Start with an empty form");
    expect([values(), document.activeElement === field("name"), document.querySelector("form")?.textContent?.includes(BEFORE)]).toEqual([["", "", "", "request"], true, false]);
    await cleanup();
    await open();
    expect(values()).toEqual(["", "", "", "request"]);
  });
});

describe("changing a club", () => {
  it("opens with what is stored, saves the change, and goes back to the club", async () => {
    const clubId = await here.server.start("request"), photo = await withPhoto(here.server, clubId);
    await open(`id=${clubId}`);
    expect(link("Change the club")?.getAttribute("href")).toBe(`/pilot/clubs/club?id=${clubId}&show=edit`);
    await cleanup();
    await edit(clubId);
    expect(values()).toEqual(["Tuesday Tasters", "Porto", "Old words", "request"]);
    type("about", "");
    choose("public");
    await press("Save");
    expect(await stored(here.server, clubId)).toMatchObject({ name: "Tuesday Tasters", about: null, area: "Porto", access: "public", clubVersion: 3, photos: [photo] });
    expect([went(), alertText()]).toEqual([[`replace /pilot/clubs/club?id=${clubId}`], null]);
  });

  it("shows the club as it is now once it is saved, says so, and goes on there", async () => {
    follow();
    const clubId = await here.server.start("public");
    await open(`id=${clubId}`);
    await go(`id=${clubId}&show=edit`);
    type("name", "Porto Pours");
    const release = holdBack(isRead("club"));
    await press("Save");
    // Nothing moves before the club can be shown with the change.
    expect([went(), button("Saving…").disabled]).toEqual([[], true]);
    await release();
    expect([document.querySelector("h1")?.textContent, said(), focused()]).toEqual(["Porto Pours", "Your changes are saved.", "Your changes are saved."]);
    // It is said once.
    await go(`id=${clubId}&show=people`);
    await go(`id=${clubId}`);
    expect(said()).toBe("");
  });

  it("says that the page is old when the club can't be read after the save", async () => {
    follow();
    const clubId = await here.server.start("public");
    await open(`id=${clubId}`);
    await go(`id=${clubId}&show=edit`);
    type("name", "Porto Pours");
    here.server.nextRead = [noAnswer()];
    await press("Save");
    expect([document.querySelector("h1")?.textContent, said()]).toEqual(["Tuesday Tasters", "Your changes are saved. This page still shows the club as it was."]);
    expect(button("Close the club")).toBeDefined();
    await press("Try again");
    expect([document.querySelector("h1")?.textContent, said()]).toEqual(["Porto Pours", "Your changes are saved."]);
  });

  it("sends nothing when nothing changed, and says nothing of a change", async () => {
    follow();
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("name", "Porto Pours");
    type("name", "Tuesday Tasters");
    await press("Save");
    expect([commands(), document.querySelector("h1")?.textContent, said()]).toEqual([[], "Tuesday Tasters", ""]);
  });

  it("warns that a club that turns private drops whoever is asking", async () => {
    const warns = () => access("private").closest("label")!.textContent!.includes("People who are asking to join now lose their request");
    await edit(await here.server.start("request"));
    expect(warns()).toBe(true);
    await cleanup();
    await edit(await here.server.start("private"));
    expect(warns()).toBe(false);
    await cleanup();
    await open();
    expect(warns()).toBe(false);
  });

  it("doesn't blame somebody else for the person's own save, when its answer was lost", async () => {
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("about", "New words");
    here.server.next = ["saved but lost"];
    await press("Save");
    const back = loseAccount();
    await comeBack();
    expect(alertText()).toContain("Anything you typed is still here.");
    back();
    await comeBack();
    expect([alertText()?.includes("Nothing is saved twice"), button("Send it again").disabled, button("Open the newest version")]).toEqual([true, false, undefined]);
    await press("Send it again");
    expect([(await stored(here.server, clubId))?.clubVersion, went()]).toEqual([2, [`replace /pilot/clubs/club?id=${clubId}`]]);
  });

  it("says nothing of a change that is still on its way, also when the club shows it already", async () => {
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("about", "New words");
    const release = holdBack(isCommand);
    await press("Save");
    await comeBack();
    expect([alertText(), button("Saving…").disabled]).toEqual([null, true]);
    await release();
    expect(went()).toEqual([`replace /pilot/clubs/club?id=${clubId}`]);
  });

  it("keeps no words that are the same as what is saved", async () => {
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("name", "Porto Pours");
    type("name", "Tuesday Tasters");
    await go(`id=${clubId}`);
    await go(`id=${clubId}&show=edit`);
    expect(document.querySelector("form")?.textContent).not.toContain(BEFORE);
  });

  it("has the words again after the way back, and says so when the club changed since", async () => {
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("about", "New words");
    await go(`id=${clubId}`);
    await go(`id=${clubId}&show=edit`);
    expect([field("about").value, beforeWords()]).toEqual(["New words", BEFORE]);
    await go(`id=${clubId}`);
    await here.server.run(ana, { kind: "save_club", clubId, expectedVersion: 1, name: "Their name", about: null, area: null, access: "public" });
    await comeBack();
    await go(`id=${clubId}&show=edit`);
    expect([field("about").value, beforeWords()]).toEqual(["New words", `${BEFORE} The club changed since then, so check everything before you save.`]);
    // It is still true for the older words once somebody typed more and came back again.
    type("about", "Newer words");
    await go(`id=${clubId}`);
    await go(`id=${clubId}&show=edit`);
    expect([field("about").value, beforeWords()]).toEqual(["Newer words", `${BEFORE} The club changed since then, so check everything before you save.`]);
    await press("Show what is saved");
    expect(values()).toEqual(["Their name", "", "", "public"]);
  });

  it("saves once when it is sent again after an answer that never came", async () => {
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("about", "One\r\nTwo");
    here.server.next = ["saved but lost"];
    await press("Save");
    await press("Send it again");
    expect([await stored(here.server, clubId), went().length]).toMatchObject([{ about: "One\nTwo", clubVersion: 2 }, 1]);
  });

  it("keeps what was typed when somebody else was first, until the newest version is asked for", async () => {
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("name", "My name");
    await here.server.run(ana, { kind: "save_club", clubId, expectedVersion: 1, name: "Their name", about: null, area: null, access: "public" });
    await press("Save");
    expect([field("name").value, alertText(), focused(), button("Save").disabled]).toEqual([
      "My name", "This club changed after you opened it, so this can’t be saved. Copy what you want to keep, then open the newest version.", alertText(), true,
    ]);
    await press("Open the newest version");
    expect([values(), said(), focused()]).toEqual([["Their name", "", "", "public"], "This is the newest version.", "Change the club"]);
    type("name", "My name");
    await press("Save");
    expect(await stored(here.server, clubId)).toMatchObject({ name: "My name", clubVersion: 3 });
  });

  it.each([
    ["it is closed, which Save finds out", "This club is closed now", (clubId: string) => here.server.run(ana, { kind: "close_club", clubId }), () => press("Save")],
    ["it is closed, which a return to the tab finds out", "This club is closed now", (clubId: string) => here.server.run(ana, { kind: "close_club", clubId }), comeBack],
    ["the role is gone", "You can’t change this club any more", (clubId: string) => here.server.run(ana, { kind: "set_role", clubId, memberId: member(bo), role: "member" }), comeBack],
    ["a moderator took it down", "You can’t change this club any more", async (clubId: string) => here.server.clubs.hide(clubId), comeBack],
  ])("keeps the words to copy when %s", async (_what, why, happens, learns) => {
    const clubId = await here.server.start("public");
    await organiserToo(here.server, clubId);
    here.server.signedIn = bo;
    await edit(clubId);
    type("about", "Ten minutes of words");
    await happens(clubId);
    await learns();
    expect([field("about").value, alertText(), button("Save").disabled, button("Open the newest version")]).toEqual(["Ten minutes of words", `${why}, so this can’t be saved. Copy what you want to keep.`, true, undefined]);
  });

  it("shows no form to somebody who doesn't run the club", async () => {
    const clubId = await here.server.start("public");
    here.server.signedIn = bo;
    const page = await edit(clubId);
    expect([page.textContent, link("Back to the club")?.getAttribute("href")]).toEqual(["Change the clubYou can’t change this club now.Back to the club", `/pilot/clubs/club?id=${clubId}`]);
  });

  it("says why a private club can't open up", async () => {
    const clubId = await here.server.start("private");
    await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
    await here.server.run(bo, { kind: "join_club", clubId });
    await edit(clubId);
    choose("public");
    await press("Save");
    expect([alertText()?.startsWith("People joined this club because it's private"), went()]).toEqual([true, []]);
  });
});

describe("words that aren't saved", () => {
  const closing = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

  it.each([["a word", () => type("about", "New words")], ["a choice", () => choose("public")]])("asks before %s is lost", async (_what, change) => {
    const clubId = await here.server.start("request");
    await edit(clubId);
    expect([await leave(), closing()]).toEqual([true, true]);
    change();
    expect([await leave(), closing(), focused()]).toEqual([false, false, "What you typed isn’t saved. It goes if you leave this page."]);
    // Another link asks again.
    button("Stay here").focus();
    await leave();
    expect(focused()).toBe("What you typed isn’t saved. It goes if you leave this page.");
    await press("Stay here");
    expect([buttons().at(-1), focused(), went()]).toEqual(["Cancel", "Save", []]);
    await leave();
    await press("Leave without saving");
    expect([went(), closing()]).toEqual([["/pilot/wines"], true]);
    // They were asked, so the words are gone.
    await cleanup();
    await edit(clubId);
    expect(values()).toEqual(["Tuesday Tasters", "Porto", "One region a month.\n\nBring a glass.", "request"]);
  });

  it("says that it is still being saved to somebody who leaves meanwhile, and doesn't call them back", async () => {
    await open();
    type("name", "Tuesday Tasters");
    const release = holdBack(isCommand);
    await press("Start the club");
    expect(field("name").disabled).toBe(true);
    await leave();
    expect(focused()).toBe("This is still being saved. If you leave now, you won’t see how it ends.");
    await press("Leave anyway");
    await release();
    expect([went(), await clubs()]).toEqual([["/pilot/wines"], 1]);
  });

  it("keeps the words for somebody who left meanwhile, when it wasn't saved after all", async () => {
    await open();
    type("name", "Tuesday Tasters");
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    const release = holdBack(isCommand);
    await press("Start the club");
    await leave();
    await press("Leave anyway");
    await release();
    await cleanup();
    await open();
    expect([values()[0], await clubs()]).toEqual(["Tuesday Tasters", 0]);
  });

  it("doesn't call somebody back who left while a change was being saved", async () => {
    const clubId = await here.server.start("public");
    await edit(clubId);
    type("name", "Porto Pours");
    const release = holdBack(isCommand);
    await press("Save");
    await leave();
    await press("Leave anyway");
    await release();
    expect([went(), (await stored(here.server, clubId))?.name]).toEqual([["/pilot/wines"], "Porto Pours"]);
  });

  it("doesn't call somebody back who went the browser's own way while it was being saved", async () => {
    await open();
    type("name", "Tuesday Tasters");
    const release = holdBack(isCommand);
    await press("Start the club");
    await cleanup();
    await release();
    expect([went(), await clubs()]).toEqual([[], 1]);
    // It was saved, so the next form is empty.
    await open();
    expect(values()[0]).toBe("");
  });

  it("tells somebody who leaves that nobody knows if it was saved, and has the words if they come back", async () => {
    await open();
    type("name", "Tuesday Tasters");
    here.server.next = ["lost"];
    await press("Start the club");
    await leave();
    expect([focused(), buttons().slice(-2)]).toEqual(["We don’t know if this was saved. Stay and send it again to find out.", ["Stay here", "Leave anyway"]]);
    await press("Leave anyway");
    expect(went()).toEqual(["/pilot/wines"]);
    await cleanup();
    await open();
    expect([values()[0], alertText()?.includes("we don’t know if this was saved")]).toEqual(["Tuesday Tasters", true]);
    await press("Send it again");
    expect(await clubs()).toBe(1);
  });

  it("asks nothing while the page is out of sight, where nobody could answer", async () => {
    await open();
    type("name", "Tuesday Tasters");
    const back = loseAccount();
    await comeBack();
    expect(await leave()).toBe(true);
    back();
  });

  it("asks before a photo is lost, but not somebody who has already said yes", async () => {
    const clubId = await here.server.start("public");
    await withPhoto(here.server, clubId);
    await edit(clubId);
    expect(await leave()).toBe(true);
    await press("Remove");
    expect([requestWorkspaceNavigation("/pilot/wines", { asked: true }), await leave()]).toEqual([true, false]);
  });

  it("saves nothing without a photo that is still on its way, says so, and asks before it is lost", async () => {
    await open();
    type("name", "Tuesday Tasters");
    const answer = fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (url === "/api/pilot/media" ? new Promise(() => {}) : answer(url, init)));
    await act(async () => document.querySelector<HTMLInputElement>('form input[type="radio"]:not([name="access"])')!.click());
    const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(picker, "files", { configurable: true, value: [new File(["one"], "one.jpg", { type: "image/jpeg" })] });
    await act(async () => { picker.dispatchEvent(new Event("change", { bubbles: true })); });
    await press("Start the club");
    expect([commands(), alertText()]).toEqual([[], "A photo isn’t ready yet. Wait for it, or remove it."]);
    type("name", "");
    expect(await leave()).toBe(false);
  });

  it("only stops signing out, which has its own words", async () => {
    await open();
    type("name", "Tuesday Tasters");
    expect([await leave("sign-out"), button("Stay here")]).toEqual([false, undefined]);
  });

  it("lets a person cancel, and then go on", async () => {
    await open();
    type("name", "Tuesday Tasters");
    await press("Cancel");
    expect([went(), await leave(), said()]).toEqual([["replace /pilot/clubs"], true, ""]);
    await cleanup();
    await open();
    expect(values()[0]).toBe("");
  });
});
