import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BOTTLES_REFUSALS, CLAIM_CONFIDENCES, CLAIM_KINDS, CLAIM_SOURCES } from "@/domains/pilot/bottles/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { mount } from "@/test/render";

import { BottleHistory } from "./bottle-history";
import {
  actorOf, alerts, ana, bo, button, comeBack, drink, fails, field, fill, GIFT, isKept, later, leave, lines, press, pretendBottles, rowsOf, settle, status, text, TINTO, VALID,
} from "./bottles-test-helpers";
import { ClaimForm } from "./claim-form";

const UNKNOWN = "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice.";
const DOUBT = "We don’t know if that was saved. Look for it in the list before you write it again.";
const STOPPED = "Nothing was sent. Check the fields marked above.";
const AGAIN = "This was already saved, so it wasn’t written again.";
const CHANGED = "This note changed after you opened this page. Look at it again. Nothing was saved.";
let server: ReturnType<typeof pretendBottles>;
let bottle: string;

beforeEach(() => {
  server = pretendBottles();
  [bottle] = server.bottles.add(actorOf(ana), TINTO);
});
afterEach(leave);

const open = async () => { await mount(<BottleHistory bottleId={bottle} />); await settle(); };
const begin = async (values: Record<string, string> = VALID) => { await open(); await press("Add what you know"); await fill(values); };
const claims = () => rowsOf(server, bottle, "claim");
const form = () => document.querySelector("form");
const keys = () => new Set(server.sent.map(({ operationKey }) => operationKey)).size;
const saysOf = (name: string) => document.getElementById(field(name).getAttribute("aria-describedby") ?? "")?.textContent;

it("writes no time of the history anew for a form", async () => {
  await drink(server, bottle, 3);
  await server.run(ana, { kind: "add_claim", bottleId: bottle, claim: GIFT });
  await open();
  const made = vi.spyOn(Intl, "DateTimeFormat");
  await press("Add what you know");
  await press("Cancel");
  expect(made).not.toHaveBeenCalled();
});

describe("adding what the owner knows", () => {
  it("starts empty, says what each field is, and takes a day", async () => {
    await open();
    await press("Add what you know");
    expect(document.activeElement?.textContent).toBe("What do you know of its past?");
    expect(document.getElementById(form()?.getAttribute("aria-labelledby") ?? "")?.textContent).toBe("What do you know of its past?");
    expect([...document.querySelectorAll("form label")].map((label) => [label.firstChild?.textContent, label.querySelector<HTMLInputElement>("[name]")?.name])).toEqual([
      ["What happened", "kind"], ["Year", "year"], ["Month", "month"], ["Day", "day"], ["In your words, if you like. Needed for “Something else”.", "words"], ["How you know", "source"], ["How sure you are", "confidence"],
    ]);
    expect(document.querySelector("legend")?.textContent).toBe("When, as far as you know");
    for (const name of ["kind", "year", "month", "day", "words", "source", "confidence"]) expect(field(name).value, name).toBe("");
    const choices = (name: string) => [...field(name).querySelectorAll("option")].map((one) => [one.value, one.textContent]);
    expect([choices("month").length, ...choices("month").slice(0, 2)]).toEqual([13, ["", "Not known"], ["01", "January"]]);
    expect([choices("day").length, ...choices("day").slice(0, 2), choices("day")[31]]).toEqual([32, ["", "Not known"], ["01", "1"], ["31", "31"]]);
    for (const [name, all] of [["kind", CLAIM_KINDS], ["source", CLAIM_SOURCES], ["confidence", CLAIM_CONFIDENCES]] as const) {
      expect(choices(name)).toEqual([["", "Choose"], ...Object.entries(all)]);
    }
    const year = field("year");
    expect([year.getAttribute("inputmode"), year.maxLength, year.getAttribute("autocomplete")]).toEqual(["numeric", 4, "off"]);
  });

  it("saves what was chosen, and goes on at the new line once it is there", async () => {
    await begin({ ...VALID, day: "07", words: "  A small\tshop " });
    const read = later();
    server.next = [read.wait];
    await press("Save");
    expect(await claims()).toMatchObject([{ said: { kind: "bought", when: "2019-05-07", words: "A small shop", source: "paper", confidence: "likely" } }]);
    expect([form(), status()]).toEqual([null, "What you said was saved."]);
    await read.go();
    expect(document.activeElement).toBe(lines()[0]);
    expect(lines()[0].textContent).toContain("May 7, 2019");
  });

  it("says what is missing beside each field, goes to the first one, and sends nothing", async () => {
    await begin({ kind: "other", month: "05" });
    await press("Save");
    expect(server.sent).toEqual([]);
    expect(["kind", "year", "words", "source", "confidence"].map(saysOf)).toEqual([undefined, "Add the year too, or leave out the date.", "Say what happened.", "Choose how you know.", "Choose how sure you are."]);
    expect(["kind", "year", "words", "source", "confidence"].map((name) => field(name).getAttribute("aria-invalid"))).toEqual([null, "true", "true", "true", "true"]);
    expect([document.activeElement, alerts()]).toEqual([field("year"), [STOPPED]]);
    await fill({ year: "2019", words: "Found it", source: "memory", confidence: "sure" });
    server.nextSent = [fails("BOTTLES_CLAIMS_FULL", 409)];
    await press("Save");
    expect(document.querySelectorAll("form [aria-invalid]")).toHaveLength(0);
    expect(alerts()).toEqual(["This bottle can't hold more notes about its past. Nothing was saved."]);
  });

  it("says each time that nothing was sent, also to somebody who is in the wrong field already", async () => {
    await begin({ ...VALID, year: "19" });
    // What a screen reader is told of the field when the focus gets there.
    let told: string | null | undefined;
    field("year").addEventListener("focus", () => { told = saysOf("year"); });
    const enter = async () => { await act(async () => form()!.requestSubmit()); await settle(); return document.querySelector("form > [role=alert]"); };
    const first = await enter();
    expect([told, first?.textContent]).toEqual(["Use a year from 1800 on, like 2019.", STOPPED]);
    const second = await enter();
    expect([document.activeElement, second?.textContent, second === first, server.sent.length]).toEqual([field("year"), STOPPED, false, 0]);
  });

  it("doesn't cut words that are too long, and says how many fit", async () => {
    await begin({ ...VALID, words: "a".repeat(603) });
    await press("Save");
    expect([field("words").hasAttribute("maxlength"), field("words").value.length, saysOf("words"), server.sent.length]).toEqual([false, 603, "Use at most 500 characters.", 0]);
  });

  it("keeps what was typed after a refusal, and shows the plain words of it", async () => {
    await begin({ ...VALID, words: "Kept" });
    await act(async () => (document.activeElement as HTMLElement).blur());
    server.nextSent = [fails("BOTTLES_CLAIMS_FULL", 409)];
    await press("Save");
    expect(alerts()).toEqual(["This bottle can't hold more notes about its past. Nothing was saved."]);
    expect([field("words").value, field("words").disabled]).toEqual(["Kept", false]);
    expect(document.activeElement).toBe(button("Save"));
    // Other words are another request.
    await fill({ words: "Shorter" });
    await press("Save");
    expect([keys(), (await claims()).length]).toEqual([2, 1]);
  });

  it("closes after a refusal without a doubt, and starts again without the old words", async () => {
    await begin();
    server.nextSent = [fails("BOTTLES_CLAIMS_FULL", 409)];
    await press("Save");
    await press("Cancel");
    expect([status(), alerts()]).toEqual(["", []]);
    await press("Add what you know");
    expect(alerts()).toEqual([]);
  });

  it("leaves the focus where the person put it while it was on its way", async () => {
    await begin();
    const away = () => document.querySelector<HTMLElement>('a[href="/pilot/collection"]')!;
    for (const [answer, words] of [[fails("BOTTLES_CLAIMS_FULL", 409), ""], [null, "What you said was saved."]] as const) {
      const post = later();
      server.nextSent = [post.wait.then(() => answer)];
      await press("Save");
      await act(async () => away().focus());
      await post.go();
      expect([status(), document.activeElement]).toEqual([words, away()]);
    }
  });

  it("saves the same words a second time when they were saved before", async () => {
    await begin({ ...VALID, words: "Twice" });
    await press("Save");
    await press("Add what you know");
    await fill({ ...VALID, words: "Twice" });
    await press("Save");
    expect([keys(), (await claims()).length]).toEqual([2, 2]);
  });

  it("closes without saving, and says when the new line is further down", async () => {
    await drink(server, bottle, 100);
    await begin();
    await press("Cancel");
    expect([form(), server.sent.length]).toEqual([null, 0]);
    expect(document.activeElement).toBe(button("Add what you know"));
    await press("Add what you know");
    const [year, month, day] = new Date(server.clock.time).toISOString().slice(0, 10).split("-");
    await fill({ ...VALID, year, month, day });
    await press("Save");
    expect(status()).toBe("What you said was saved. It is further down, with the later lines.");
    expect(document.activeElement).toBe(button("Add what you know"));
  });

  it("goes to the new line when it could only be read later, and never a second time", async () => {
    await begin();
    server.next = ["lost"];
    await press("Save");
    expect([status(), lines().length]).toEqual(["What you said was saved.", 1]);
    expect(document.activeElement).toBe(button("Add what you know"));
    await press("Try again");
    expect(document.activeElement).toBe(lines()[0]);
    await act(async () => button("Add what you know")!.focus());
    await comeBack();
    expect(document.activeElement).toBe(button("Add what you know"));
  });

  it("goes to the new line when the read after it is answered 401 once, and the same person is still here", async () => {
    await drink(server, bottle, 101);
    await begin();
    server.next = [fails("SETUP_AUTH_REQUIRED", 401)];
    await press("Save");
    expect([status(), document.activeElement]).toEqual(["What you said was saved.", lines()[0]]);
  });

  it("doesn't take the focus out of a field when the lines come late", async () => {
    await drink(server, bottle, 101);
    await open();
    const page = later();
    server.next = [page.wait];
    await press("Show later lines");
    await press("Add what you know");
    await act(async () => field("words").focus());
    await page.go();
    expect(lines()).toHaveLength(102);
    expect(document.activeElement).toBe(field("words"));
  });

  it("keeps a new line when an older read comes after it", async () => {
    await drink(server, bottle, 101);
    await open();
    const page = later();
    server.next = [page.wait];
    await press("Show later lines");
    await press("Add what you know");
    await fill(VALID);
    await press("Save");
    await page.go();
    expect([lines()[0].querySelector("h3")?.textContent, status()]).toEqual(["Bought", "What you said was saved."]);
  });
});

describe("when nobody knows if it was saved", () => {
  it.each([
    ["BOTTLES_UNCONFIRMED", 503, UNKNOWN, "Send again"], ["oops", 500, UNKNOWN, "Send again"], ["oops", 408, UNKNOWN, "Send again"],
    ["oops", 502, UNKNOWN, "Send again"], ["oops", 504, UNKNOWN, "Send again"],
    ["not_ready", 503, "This part of Terroir is not ready yet. Nothing was saved.", "Save"], ["oops", 400, "Terroir didn’t accept this, so nothing was saved. Reload the page and try again.", "Save"],
  ])("says so after %s %i, and only then", async (code, state, words, next) => {
    await begin();
    server.nextSent = [fails(code, state)];
    await press("Save");
    expect([alerts(), document.querySelector('form [type="submit"]')?.textContent]).toEqual([[words], next]);
  });

  it("says that nobody is signed in when the shared check of that answers with words only", async () => {
    await begin();
    const read = later();
    server.next = [read.wait];
    server.nextSent = [Response.json({ message: "Sign in again." }, { status: 401 })];
    await press("Save");
    expect(alerts()).toEqual(["Sign in again to continue."]);
    await read.go();
  });

  it("says so when an answer never comes, or is about another request", async () => {
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    const other = await server.run(ana, { kind: "add_claim", bottleId: bottle, claim: GIFT });
    await begin();
    const [post, answer] = [later(), globalThis.fetch];
    vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => (init.method !== "POST" ? answer(url, init)
      : new Promise((_, stop) => init.signal?.addEventListener("abort", () => stop(new DOMException("", "TimeoutError"))))));
    await press("Save");
    expect(alerts()).toEqual([]);
    await act(async () => limit.abort());
    await post.go();
    expect([timeout.mock.calls, alerts()]).toEqual([[[20_000]], [UNKNOWN]]);
    vi.stubGlobal("fetch", answer);
    server.nextSent = [Response.json(other)];
    await press("Send again");
    expect(alerts()).toEqual([UNKNOWN]);
  });

  it("sends the same words with the same key until it knows, so they are saved once", async () => {
    await begin({ ...VALID, words: "Mine" });
    server.nextSent = ["saved but lost", fails("BOTTLES_NOT_FOUND", 404)];
    await press("Save");
    expect(["kind", "year", "words"].map((name) => field(name).disabled)).toEqual([true, true, true]);
    await press("Send again");
    await act(async () => { button("Save")!.click(); button("Save")?.click(); });
    await settle();
    expect([server.sent.length, keys(), (await claims()).length, form()]).toEqual([3, 1, 1, null]);
  });

  it.each([
    ["oops", 429], ["oops", 403], ["not_ready", 503], ["SETUP_AUTH_REQUIRED", 401], [ACCOUNT_CHANGED, 409], ["SETUP_ACTOR_DISABLED", 403],
  ])("still doesn't know after %s %i, which says nothing of the first try", async (code, state) => {
    await begin({ ...VALID, words: "Mine" });
    server.nextSent = ["saved but lost", fails(code, state)];
    await press("Save");
    await press("Send again");
    expect([alerts(), field("words").disabled]).toEqual([[UNKNOWN], true]);
    await press("Send again");
    expect([status(), keys(), (await claims()).length]).toEqual([AGAIN, 1, 1]);
  });

  it.each([
    ["BOTTLES_KEY_CONFLICT", 409], ["BOTTLES_NOT_FOUND", 404], ["BOTTLES_CLAIM_CHANGED", 409], ["BOTTLES_CLAIMS_FULL", 409], ["BOTTLES_DATE_AHEAD", 422],
  ] as const)("knows that the first try wasn't saved after %s, which comes after the search for the key", async (code, state) => {
    await begin();
    server.nextSent = ["lost", fails(code, state)];
    await press("Save");
    await press("Send again");
    expect([alerts(), field("words").disabled]).toEqual([[BOTTLES_REFUSALS[code].message], false]);
  });

  it("doesn't hold an older doubt against another note", async () => {
    await begin({ ...VALID, words: "Mine" });
    server.nextSent = ["lost", fails("oops", 429)];
    await press("Save");
    await press("Close");
    await press("Add what you know");
    await fill({ ...VALID, words: "Another" });
    await press("Save");
    expect([alerts(), field("words").disabled]).toEqual([["Terroir didn’t accept this, so nothing was saved. Reload the page and try again."], false]);
  });

  it("gives the fields back when the form is made new, and still saves the same words once", async () => {
    await begin({ ...VALID, words: "Mine" });
    server.nextSent = ["saved but lost"];
    server.next = [fails("not_ready", 503)];
    await press("Save");
    expect(form()).toBeNull();
    await comeBack();
    // There is nothing to send again here, so it says where to look.
    expect([field("words").value, field("words").disabled, button("Send again"), alerts()]).toEqual(["", false, undefined, [DOUBT]]);
    await fill({ ...VALID, words: "Mine" });
    await press("Save");
    expect([keys(), (await claims()).length]).toEqual([1, 1]);
  });

  it("can't be changed or left while it is on its way", async () => {
    await begin();
    server.nextSent = ["lost"];
    await press("Save");
    const post = later();
    server.nextSent = [post.wait];
    await press("Send again");
    expect([alerts(), button("Save")?.disabled, button("Cancel")?.disabled, field("words").disabled]).toEqual([[], true, true, true]);
    await act(async () => { requestWorkspaceNavigation("/pilot/collection"); });
    expect(alerts()).toEqual(["This is still being sent. Wait for the answer, then leave."]);
    await post.go();
    expect([form(), status()]).toEqual([null, "What you said was saved."]);
  });

  it("says where to look when the answer of an older form is lost while a new one is open", async () => {
    await begin({ ...VALID, words: "Mine" });
    const post = later();
    server.nextSent = [post.wait.then(() => { throw new TypeError("Failed to fetch"); })];
    await press("Save");
    server.nextAccount = ["lost"];
    await comeBack();
    await press("Clear what I typed");
    await press("Try again");
    await press("Add what you know");
    await post.go();
    expect([alerts(), field("words").value, field("words").disabled, button("Save")?.disabled]).toEqual([[DOUBT], "", false, false]);
  });

  it("says that it doesn't know when the form is closed, and still saves the same words once", async () => {
    await begin({ ...VALID, words: "Mine" });
    server.nextSent = ["saved but lost"];
    server.next = ["lost"];
    await press("Save");
    expect(lines()).toHaveLength(1);
    await press("Close");
    expect([status(), lines().length]).toEqual([DOUBT, 2]);
    await press("Add what you know");
    expect(status()).toBe("");
    await fill({ ...VALID, words: "Mine" });
    await press("Save");
    expect([(await claims()).length, status()]).toEqual([1, AGAIN]);
  });
});

describe("leaving with something typed", () => {
  const toCollection = () => document.querySelector('a[href="/pilot/collection"]')!;

  it("asks first, and lets go once it is cancelled", async () => {
    await begin({ year: "2019" });
    expect(await isKept(toCollection())).toBe(true);
    expect(await isKept(document.querySelector('a[href="/pilot/bottles"]')!)).toBe(true);
    expect(alerts()).toEqual(["Save this or cancel it before you leave this page."]);
    await press("Cancel");
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
  });

  it("asks first after a lost answer too", async () => {
    await begin();
    server.nextSent = ["saved but lost"];
    await press("Save");
    expect(await isKept(toCollection())).toBe(true);
    expect(alerts()).toEqual([UNKNOWN, "We don’t know yet if this was saved. Send it again or close it before you leave this page."]);
    await press("Close");
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
    // Also when nothing was typed.
    await press("Change: ");
    server.nextSent = ["lost"];
    await press("Save");
    expect(await isKept(toCollection())).toBe(true);
  });

  it("keeps it, and the key of what was sent, on a return to the tab without a connection", async () => {
    await begin({ ...VALID, words: "Mine" });
    server.nextSent = ["saved but lost"];
    await press("Save");
    server.nextAccount = ["lost", "lost"];
    await comeBack();
    expect(form()?.closest("[hidden]")).not.toBeNull();
    expect(alerts()[0]).toBe("We can’t show which account is signed in right now. Anything you typed is still here.");
    await comeBack();
    await press("Try again");
    expect([form()?.closest("[hidden]"), field("words").value, alerts()]).toEqual([null, "Mine", [UNKNOWN]]);
    await press("Send again");
    expect([keys(), (await claims()).length]).toEqual([1, 1]);
  });

  it("keeps it when 'Try again' is pressed while it still asks who is here", async () => {
    await begin({ words: "Mine" });
    const account = later();
    server.nextAccount = [account.wait];
    await comeBack();
    await press("Try again");
    await account.go();
    expect(field("words").value).toBe("Mine");
  });

  it("keeps it when one read is answered 401 and the same person is still here", async () => {
    await begin({ words: "Mine" });
    server.next = [fails("SETUP_AUTH_REQUIRED", 401)];
    await comeBack();
    expect(field("words").value).toBe("Mine");
  });

  it("can be cleared while nobody knows who is here", async () => {
    await begin({ words: "Mine" });
    server.nextAccount = ["lost"];
    await comeBack();
    await press("Clear what I typed");
    expect(form()).toBeNull();
    await press("Try again");
    expect([form(), lines().length, alerts()]).toEqual([null, 1, []]);
    // Nothing is typed any more.
    server.nextAccount = ["lost"];
    await comeBack();
    expect([alerts(), button("Clear")]).toEqual([["We can’t show which account is signed in right now."], undefined]);
  });

  it.each([
    [null, "What you said was saved."], ["lost", DOUBT],
  ])("still gets the answer (%s) of what was on its way when it was cleared", async (answer, words) => {
    await begin({ ...VALID, words: "Mine" });
    const post = later();
    server.nextSent = [post.wait.then(() => { if (answer) throw new TypeError("Failed to fetch"); return null; })];
    await press("Save");
    server.nextAccount = ["lost"];
    await comeBack();
    await press("Clear what I typed");
    await press("Try again");
    await post.go();
    expect([form(), status(), lines().length]).toEqual([null, words, answer ? 1 : 2]);
  });

  it.each([["not_ready", 503, 1], ["SETUP_AUTH_REQUIRED", 401, 2]])("doesn't say that something typed is still here when %s took the form away", async (code, state, times) => {
    await begin({ words: "Mine" });
    server.next = Array.from({ length: times }, () => fails(code, state));
    await comeBack();
    expect(form()).toBeNull();
    server.nextAccount = ["lost"];
    await comeBack();
    expect([alerts().filter((words) => words?.startsWith("We can’t show")), button("Clear")]).toEqual([["We can’t show which account is signed in right now."], undefined]);
  });

  it.each([["somebody else", bo, "We can't find this bottle in your collection."], ["nobody", null, "You’re signed out"]])("drops it when %s is signed in, found on a return or by saving", async (_, now, words) => {
    for (const find of [comeBack, () => press("Save")]) {
      server.signedIn = ana;
      await begin({ ...VALID, words: "Mine" });
      server.signedIn = now;
      await find();
      expect([form(), (await claims()).length]).toEqual([null, 0]);
      expect(text()).toContain(words);
      await leave();
      server = pretendBottles();
      [bottle] = server.bottles.add(actorOf(ana), TINTO);
    }
  });

  it("drops it on a new session, also of the same person", async () => {
    await begin({ words: "Mine" });
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await settle();
    expect([form(), lines().length]).toEqual([null, 1]);
  });
});

describe("changing a line", () => {
  beforeEach(async () => { await server.run(ana, { kind: "add_claim", bottleId: bottle, claim: { ...GIFT, when: "2019-05-07" } }); });
  const elsewhere = async (words: string) => server.run(ana, { kind: "correct_claim", bottleId: bottle, entryId: (await claims())[0].entryId, claim: { ...GIFT, words } });

  it("starts from what it says now, keeps the old words under it, and goes on at it", async () => {
    await server.run(ana, { kind: "add_claim", bottleId: bottle, claim: { ...GIFT, when: "2020" } });
    await open();
    expect([...document.querySelectorAll("ol button")].map((one) => one.getAttribute("aria-label"))).toEqual([
      "Change: Received as a gift, May 7, 2019", "Take back: Received as a gift, May 7, 2019", "Change: Received as a gift, 2020", "Take back: Received as a gift, 2020",
    ]);
    await press("Change: Received as a gift");
    expect(document.activeElement?.textContent).toBe("Change what you said");
    expect(form()?.textContent).toContain("What you said before stays in the history below it.");
    expect(["kind", "year", "month", "day", "words", "source", "confidence"].map((name) => field(name).value)).toEqual(["gift", "2019", "05", "07", "From a cousin", "memory", "sure"]);
    expect([button("Change"), button("Take back")]).toEqual([undefined, undefined]);
    await fill({ year: "2018", month: "", day: "" });
    await press("Save");
    expect((await claims())[0]).toMatchObject({ said: { ...GIFT, when: "2018" }, earlier: [{ said: { when: "2019-05-07" } }] });
    expect(lines()[0].textContent).toContain("What you said before");
    expect([status(), document.activeElement]).toEqual(["What you said was saved.", lines()[0]]);
    await press("Change: Received as a gift");
    expect(status()).toBe("");
  });

  it("goes back to the line when it is cancelled, also when it was changed elsewhere since", async () => {
    await open();
    await press("Change: ");
    await press("Cancel");
    expect(document.activeElement).toBe(lines()[0]);
    await press("Change: ");
    await elsewhere("Phone");
    await comeBack();
    await press("Cancel");
    expect(document.activeElement).toBe(button("Add what you know"));
  });

  it("says when somebody was first, keeps what was typed, and replaces the newer words only after that", async () => {
    await open();
    await press("Change: ");
    await elsewhere("Phone");
    await comeBack();
    await fill({ words: "Changed here" });
    await press("Save");
    expect([alerts(), field("words").value]).toEqual([[CHANGED], "Changed here"]);
    expect(document.querySelector("ol")?.textContent).toContain("Phone");
    await press("Save");
    expect(await claims()).toMatchObject([{ said: { words: "Changed here" }, earlier: [{}, { said: { words: "Phone" } }] }]);
    expect([alerts(), status()]).toEqual([[], "What you said was saved."]);
  });

  it("writes a new line when the old one was taken back elsewhere, and says so first", async () => {
    await open();
    await press("Change: ");
    await server.run(ana, { kind: "take_back_claim", bottleId: bottle, entryId: (await claims())[0].entryId });
    await fill({ words: "Again" });
    await press("Save");
    expect(alerts()).toEqual([`${CHANGED} It was taken back, so Save writes a new line.`]);
    await press("Save");
    expect((await claims()).map(({ said, takenBackAt }) => [said.words, takenBackAt !== null])).toEqual([["From a cousin", true], ["Again", false]]);
  });

  it("writes a change once when its answer was lost, although the list shows it already", async () => {
    await open();
    await press("Change: ");
    await fill({ words: "From an aunt" });
    server.nextSent = ["saved but lost"];
    await press("Save");
    expect(lines()[0].textContent).toContain("From an aunt");
    await press("Send again");
    expect(await claims()).toMatchObject([{ said: { words: "From an aunt" }, earlier: [{}] }]);
    expect([form(), status()]).toEqual([null, AGAIN]);
  });

  it("can't be left while it is on its way, also when nothing was typed", async () => {
    await open();
    await press("Change: ");
    const post = later();
    server.nextSent = [post.wait];
    await press("Save");
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false);
    await post.go();
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
  });

  it("is still possible on a bottle that is gone", async () => {
    server.bottles.retire(bottle);
    await open();
    expect([button("Change: "), button("Add what you know")]).not.toContain(undefined);
  });
});

it("names the months right west of Greenwich", async () => {
  const zone = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  vi.resetModules();
  const { ClaimForm: Fresh } = await import("./claim-form") as { ClaimForm: typeof ClaimForm };
  const command = { send: async () => null, busy: false, problem: null, missed: null, state: null, reset: () => {}, leave: () => {}, isUnknown: () => false };
  await mount(<Fresh bottleId={bottle} command={command} entry={null} now={null} onSaved={() => {}} onChanged={() => {}} onClose={() => {}} />);
  expect(field("month").querySelectorAll("option")[1].textContent).toBe("January");
  if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
});
