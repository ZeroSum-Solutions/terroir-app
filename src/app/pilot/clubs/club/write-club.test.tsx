import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { cleanup } from "@/test/render";

import { alertText, ana, bo, button, buttons, comeBack, eachTest, link, loseAccount, press, settle, signIn } from "../clubs-test-helpers";
import { beforeWords, choose, field, namesOf, open, type, values, went } from "./form-test-helpers";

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
});
