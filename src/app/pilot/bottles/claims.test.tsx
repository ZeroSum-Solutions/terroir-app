import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BOTTLES_REFUSALS, CLAIM_CONFIDENCES, CLAIM_KINDS, CLAIM_SOURCES } from "@/domains/pilot/bottles/port";
import { mount } from "@/test/render";

import { BottleHistory } from "./bottle-history";
import { actorOf, alerts, ana, button, comeBack, dialog, drink, fails, field, fill, GIFT, later, leave, lines, press, pretendBottles, rowsOf, settle, status, text, TINTO } from "./bottles-test-helpers";

const ADD = "Add what you know", CHANGED = BOTTLES_REFUSALS.BOTTLES_CLAIM_CHANGED.message, AGAIN = "This was already saved, so it wasn’t written again.", SAVED = "Saved as your own words.";
const REPLACES = `${CHANGED} Save replaces what it says now.`;
/** Fills the form with something that can be saved. */
const VALID = { kind: "bought", year: "2019", month: "05", source: "paper", confidence: "likely" };
const NAMES = ["kind", "year", "month", "day", "words", "source", "confidence"];
let server: ReturnType<typeof pretendBottles>;
let bottle: string;

beforeEach(() => {
  server = pretendBottles();
  [bottle] = server.bottles.add(actorOf(ana), TINTO);
});
afterEach(leave);

const open = async () => { await mount(<BottleHistory bottleId={bottle} />); await settle(); };
const begin = async (values: Record<string, string> = VALID) => { await open(); await press(ADD); await fill(values); };
const claims = () => rowsOf(server, bottle, "claim");
const form = () => document.querySelector("form");
const keys = () => new Set(server.sent.map(({ operationKey }) => operationKey)).size;
const problemOf = (name: string) => document.getElementById(field(name).getAttribute("aria-describedby") ?? "")?.textContent;
const given = () => server.run(ana, { kind: "add_claim", bottleId: bottle, claim: GIFT });
const elsewhere = async (words: string) => server.run(ana, { kind: "correct_claim", bottleId: bottle, entryId: (await claims())[0].entryId, claim: { ...GIFT, words } });

describe("writing down what the owner knows", () => {
  it("starts empty, and says what each field is", async () => {
    await open();
    await press(ADD);
    expect(document.activeElement?.textContent).toBe("What do you know of its past?");
    expect([...document.querySelectorAll("form label")].map((label) => [label.firstChild?.textContent, label.querySelector<HTMLInputElement>("[name]")?.name])).toEqual([
      ["What happened", "kind"], ["Year", "year"], ["Month", "month"], ["Day", "day"], ["In your words, if you like. Needed for “Something else”.", "words"], ["How you know", "source"], ["How sure you are", "confidence"],
    ]);
    expect([document.querySelector("legend")?.textContent, NAMES.map((name) => field(name).value).join("")]).toEqual(["When, as far as you know", ""]);
    const choices = (name: string) => [...field(name).querySelectorAll("option")].map((one) => [one.value, one.textContent]);
    for (const [name, all] of [["kind", CLAIM_KINDS], ["source", CLAIM_SOURCES], ["confidence", CLAIM_CONFIDENCES]] as const) expect(choices(name)).toEqual([["", "Choose"], ...Object.entries(all)]);
    expect([choices("month").length, choices("month")[0], choices("month")[1], choices("day").length, choices("day")[31]]).toEqual([13, ["", "Not known"], ["01", "January"], 32, ["31", "31"]]);
    await press("Cancel");
    expect([form(), document.activeElement, server.sent]).toEqual([null, button(ADD), []]);
  });

  it("saves it, and goes on at the new line, which stands where its date belongs", async () => {
    await begin({ ...VALID, day: "07", words: "  A small\tshop " });
    await press("Save");
    expect(server.sent.map(({ command }) => command)).toEqual([{ kind: "add_claim", bottleId: bottle, claim: { kind: "bought", when: "2019-05-07", words: "A small shop", source: "paper", confidence: "likely" } }]);
    expect([form(), status(), document.activeElement]).toEqual([null, "Saved as your own words.", lines()[0]]);
    expect(lines()[0].textContent).toMatch(/May 7, 2019[^]*What you said[^]*Bought[^]*A small shop/);
  });

  it("says what is missing beside each field, goes to the first one, and sends nothing", async () => {
    await begin({ kind: "other", month: "05" });
    await press("Save");
    expect(NAMES.map(problemOf)).toEqual([undefined, ...Array<string>(3).fill("Add the year too, or leave out the date."), "Say what happened.", "Choose how you know.", "Choose how sure you are."]);
    expect([server.sent, document.activeElement, alerts()]).toEqual([[], field("year"), ["Nothing was sent. Check the fields marked above."]]);
  });

  it("is there for a bottle that is finished or gone, without the right to open and pour", async () => {
    server.accounts[0].canService = false;
    server.bottles.retire(bottle);
    await begin();
    await press("Save");
    expect([status(), (await claims()).length, text().includes("No longer in your collection.")]).toEqual(["Saved as your own words.", 1, true]);
  });

  it("keeps what was typed when the server calls the date ahead, and closes when the bottle can hold no more", async () => {
    await begin({ ...VALID, words: "Kept" });
    server.nextSent = [fails("BOTTLES_DATE_AHEAD", 422), fails("BOTTLES_CLAIMS_FULL", 409)];
    // The button is off while it is busy, and that drops the keyboard's place.
    await act(async () => (document.activeElement as HTMLElement).blur());
    await press("Save");
    expect([alerts(), field("words").value, field("words").disabled, document.activeElement]).toEqual([[BOTTLES_REFUSALS.BOTTLES_DATE_AHEAD.message], "Kept", false, button("Save")]);
    await fill({ year: "2018" });
    await press("Save");
    expect([form(), alerts(), keys()]).toEqual([null, [BOTTLES_REFUSALS.BOTTLES_CLAIMS_FULL.message], 2]);
    await press(ADD);
    expect(alerts()).toEqual([]);
  });

  it("keeps what was typed while the server can't take it yet", async () => {
    await begin({ ...VALID, words: "Kept" });
    server.nextSent = [fails("not_ready", 503)];
    await press("Save");
    expect([field("words").value, field("words").disabled, alerts().length]).toEqual(["Kept", false, 1]);
  });

  it("knows that an earlier try wasn't saved either when the bottle can hold no more", async () => {
    await begin();
    server.nextSent = ["lost", fails("BOTTLES_CLAIMS_FULL", 409)];
    await press("Save");
    await press("Send again");
    expect([form(), alerts()]).toEqual([null, [BOTTLES_REFUSALS.BOTTLES_CLAIMS_FULL.message]]);
  });

  it.each([false, true])("writes the same words again after the line that a lost answer had left was taken back (changed elsewhere before: %s)", async (isChanged) => {
    await begin();
    server.nextSent = ["saved but lost"];
    await press("Save");
    await press("Close");
    if (isChanged) await elsewhere("Phone");
    await comeBack();
    await press("Take back: ");
    await press("Yes, take it back");
    await press(ADD);
    await fill(VALID);
    await press("Save");
    expect([status(), (await claims()).map(({ takenBackAt }) => takenBackAt !== null)]).toEqual([SAVED, [true, false]]);
  });

  it("is still written once when another line was taken back after the lost answer", async () => {
    await given();
    await begin();
    server.nextSent = ["saved but lost"];
    await press("Save");
    await press("Close");
    await press("Take back: Received as a gift");
    await press("Yes, take it back");
    await press(ADD);
    await fill(VALID);
    await press("Save");
    expect([status(), (await claims()).map(({ said }) => said.kind).sort()]).toEqual([AGAIN, ["bought", "gift"]]);
  });

  it("is written once after a lost answer", async () => {
    await begin();
    server.nextSent = ["saved but lost"];
    await press("Save");
    expect([field("words").disabled, button("Save")]).toEqual([true, undefined]);
    await press("Send again");
    expect([form(), status(), keys(), (await claims()).length]).toEqual([null, AGAIN, 1, 1]);
  });
});

describe("changing what was said", () => {
  beforeEach(given);

  it("starts from what it says now, and keeps the old words under it", async () => {
    await open();
    expect([...document.querySelectorAll("ol button")].map((one) => one.getAttribute("aria-label"))).toEqual(["Change: Received as a gift, May 2019", "Take back: Received as a gift, May 2019"]);
    await press("Change: ");
    expect([document.activeElement?.textContent, form()?.textContent?.includes("What you said before stays in the history below it.")]).toEqual(["Change what you said", true]);
    expect(NAMES.map((name) => field(name).value)).toEqual(["gift", "2019", "05", "", "From a cousin", "memory", "sure"]);
    expect([button("Change"), button("Take back"), button(ADD)]).toEqual([undefined, undefined, undefined]);
    await press("Cancel");
    expect(document.activeElement).toBe(lines()[0]);
    await press("Change: ");
    await fill({ year: "2018", month: "" });
    const [{ entryId }] = await claims();
    await press("Save");
    expect(server.sent.map(({ command }) => command)).toEqual([{ kind: "correct_claim", bottleId: bottle, entryId, claim: { ...GIFT, when: "2018" } }]);
    expect([status(), document.activeElement, lines()[0].textContent?.includes("What you said before"), lines().length]).toEqual(["Saved as your own words.", lines()[0], true, 2]);
  });

  it("says when it was changed elsewhere, keeps what was typed, and replaces the newer words only after that", async () => {
    await open();
    await press("Change: ");
    await elsewhere("Phone");
    // Also once the page has read the newer words: nobody has told the person yet.
    await comeBack();
    await fill({ words: "Changed here" });
    await press("Save");
    expect([alerts(), field("words").value, lines()[0].textContent?.includes("Phone")]).toEqual([[REPLACES], "Changed here", true]);
    await press("Save");
    expect(await claims()).toMatchObject([{ said: { words: "Changed here" }, earlier: [{}, { said: { words: "Phone" } }] }]);
    expect([form(), alerts(), status()]).toEqual([null, [], "Saved as your own words."]);
  });

  it("writes a new line when the old one was taken back elsewhere, and says so first", async () => {
    await open();
    await press("Change: ");
    await server.run(ana, { kind: "take_back_claim", bottleId: bottle, entryId: (await claims())[0].entryId });
    await comeBack();
    await press("Save");
    expect(alerts()).toEqual([`${CHANGED} It was taken back, so Save writes a new line.`]);
    await press("Save");
    expect((await claims()).map(({ said, takenBackAt }) => [said.words, takenBackAt !== null])).toEqual([["From a cousin", true], ["From a cousin", false]]);
  });

  it("says that Save replaces the newer words only once they are on the page, and goes back to their line", async () => {
    await open();
    await press("Change: ");
    await elsewhere("Phone");
    await fill({ words: "Changed here" });
    const reading = later();
    server.next = [reading.wait];
    await press("Save");
    expect([alerts(), lines()[0].textContent?.includes("Phone")]).toEqual([[CHANGED], false]);
    await reading.go();
    expect([alerts(), lines()[0].textContent?.includes("Phone")]).toEqual([[REPLACES], true]);
    await press("Cancel");
    expect(document.activeElement).toBe(lines()[0]);
  });

  it("says where the line is when its new date put it among the later ones", async () => {
    await drink(server, bottle, 101);
    await open();
    await press("Change: ");
    await server.run(ana, { kind: "correct_claim", bottleId: bottle, entryId: (await claims())[0].entryId, claim: { ...GIFT, when: new Date(server.clock.time).toISOString().slice(0, 10) } });
    await fill({ words: "Changed here" });
    await press("Save");
    expect([alerts(), lines().some((line) => line.textContent?.includes("What you said"))]).toEqual([[`${CHANGED} It is further down now. Show the later lines until you see it, then save.`], false]);
    await press("Show later lines");
    expect([alerts(), field("words").value]).toEqual([[REPLACES], "Changed here"]);
    await press("Save");
    expect([form(), (await claims())[0].said.words]).toEqual([null, "Changed here"]);
  });

  it("writes nothing when nothing was changed, and puts the own words back over newer ones", async () => {
    await open();
    await press("Change: ");
    await press("Save");
    expect([server.sent, problemOf("kind"), document.activeElement]).toEqual([[], "It says all this already. Change something, or cancel.", field("kind")]);
    await elsewhere("Phone");
    await comeBack();
    await press("Save");
    expect(alerts()).toEqual([REPLACES]);
    await press("Save");
    expect((await claims())[0]).toMatchObject({ said: GIFT, earlier: [{}, { said: { words: "Phone" } }] });
  });

  it("doesn't go by a line that is out of date, also the second time", async () => {
    await open();
    await press("Change: ");
    for (const words of ["Phone", "Tablet"]) {
      await elsewhere(words);
      // The first refusal is for the line as it was, the second one for "Phone".
      await fill({ words: "Changed here" });
      server.next = ["lost"];
      await press("Save");
      expect(alerts()).toEqual([CHANGED, expect.stringContaining("then try again")]);
      server.nextSent = [fails("REQUEST_TIMEOUT", 408)];
      await press("Save");
      // What the page still has is not what the line says, so this is a change.
      await fill({ words: words === "Phone" ? "From a cousin" : "Phone" });
      await press("Save");
      expect([server.sent.at(-1)?.command, alerts()]).toMatchObject([{ claim: { words: words === "Phone" ? "From a cousin" : "Phone" } }, [REPLACES]]);
    }
  });

  it("offers nothing on the line as it was while the list couldn't be read again", async () => {
    await open();
    await press("Change: ");
    await fill({ words: "New" });
    server.next = ["lost"];
    await press("Save");
    expect([status(), lines()[0].textContent?.includes("From a cousin"), button("Change"), button("Take back")]).toEqual([SAVED, true, undefined, undefined]);
    await press("Try again");
    expect([lines()[0].textContent?.includes("New"), button("Change") !== undefined]).toEqual([true, true]);
    server.next = ["lost"];
    await press("Take back: ");
    await press("Yes, take it back");
    expect([lines()[0].dataset.over, button("Change"), button("Take back")]).toEqual([undefined, undefined, undefined]);
  });

  it("knows after that refusal that an earlier try wasn't saved either", async () => {
    await open();
    await press("Change: ");
    await fill({ year: "2018" });
    server.nextSent = ["lost"];
    await press("Save");
    await elsewhere("Phone");
    await press("Send again");
    expect([alerts(), field("words").disabled, button("Save") !== undefined]).toEqual([[REPLACES], false, true]);
  });
});

describe("taking it back", () => {
  beforeEach(async () => { await given(); await open(); });

  it("asks first, and leaves it in the history, crossed out", async () => {
    await press("Take back: ");
    expect(dialog()).toBe("Take this back?Received as a gift, May 2019. It stays in the history, crossed out, with the date. You can write a new line later.Keep itYes, take it back");
    await press("Keep it");
    expect([server.sent, dialog()]).toEqual([[], null]);
    const [{ entryId }] = await claims();
    await press("Take back: ");
    await press("Yes, take it back");
    expect(server.sent.map(({ command }) => command)).toEqual([{ kind: "take_back_claim", bottleId: bottle, entryId }]);
    expect([dialog(), status(), document.activeElement, lines()[0].dataset.over]).toEqual([null, "You took it back. It stays in the history.", lines()[0], "true"]);
    expect([button("Change"), button("Take back"), button(ADD) !== undefined]).toEqual([undefined, undefined, true]);
  });

  it("goes on at the line when its button had the focus", async () => {
    await act(async () => button("Take back: ")!.focus());
    await press("Take back: ");
    await press("Yes, take it back");
    expect([document.activeElement, status()]).toEqual([lines()[0], "You took it back. It stays in the history."]);
  });

  it("takes back only the words that the question was about", async () => {
    await press("Take back: ");
    await elsewhere("Phone");
    await comeBack();
    await press("Yes, take it back");
    expect([dialog(), alerts(), lines()[0].dataset.over, lines()[0].textContent?.includes("Phone")]).toEqual([null, [CHANGED], undefined, true]);
  });

  it("is done once after a lost answer, and says where to look when the question is closed without one", async () => {
    server.nextSent = ["saved but lost", "saved but lost"];
    await press("Take back: ");
    await press("Yes, take it back");
    await press("Send again");
    await press("Close");
    expect([keys(), status(), lines()[0].dataset.over, (await claims()).length]).toEqual([1, "We don’t know if that was taken back. Look at the line once the list has loaded.", "true", 1]);
  });
});

it("names the months right west of Greenwich", async () => {
  vi.stubEnv("TZ", "America/Los_Angeles");
  vi.resetModules();
  const { ClaimFields } = await import("./claim-fields");
  await mount(<form><ClaimFields said={null} field={(name) => ({ name, className: "", disabled: false })} wrong={() => null} /></form>);
  expect(field("month").querySelectorAll("option")[1].textContent).toBe("January");
  vi.unstubAllEnvs();
});
