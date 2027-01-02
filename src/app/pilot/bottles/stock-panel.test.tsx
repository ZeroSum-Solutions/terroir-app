import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BOTTLES_PAGE_LIMIT, BOTTLES_REFUSALS } from "@/domains/pilot/bottles/port";
import { click, mount } from "@/test/render";

import { BottleHistory } from "./bottle-history";
import {
  actorOf, alerts, ana, bo, button, comeBack, dialog, drink, fails, field, fill, isKept, later, leave, lines, press, pretendBottles, RACK, rowsOf, settle, status, text, TINTO,
} from "./bottles-test-helpers";

const UNKNOWN = "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice.";
const DOUBT = "We don’t know if that was saved. Look at the bottle and its history once they have loaded, before you record it again.";
const PART = "Only a part of finishing the bottle was saved. Look at the bottle and its history before you go on.";
const ON_ITS_WAY = "What you recorded earlier is still being sent. You can go on once its answer is here.";
const SAVED = "The amount was recorded.";
const CHANGED = BOTTLES_REFUSALS.BOTTLES_CHANGED.message;
let server: ReturnType<typeof pretendBottles>;
let bottle: string;

beforeEach(() => {
  server = pretendBottles();
  [bottle] = server.bottles.add(actorOf(ana), TINTO);
});
afterEach(leave);

const open = async () => { await mount(<BottleHistory bottleId={bottle} />); await settle(); };
const opened = async () => { await server.run(ana, { kind: "open", bottleId: bottle, expectedVersion: 0, preservation: "none" }); await open(); };
const form = () => document.querySelector("form");
const kinds = () => server.sent.map(({ command }) => command.kind);
const keys = () => new Set(server.sent.map(({ operationKey }) => operationKey)).size;
const red = () => [...document.querySelectorAll('[data-tone="primary"]')].map((one) => one.textContent);
/** What the button says besides its name. */
const note = () => document.getElementById(document.querySelector('form [type="submit"]')?.getAttribute("aria-describedby") ?? "")?.textContent;
const facts = () => document.querySelector("header")?.textContent;
const titles = () => lines().map((line) => line.querySelector("h3")?.textContent);
/** Chooses first, because one field is only there after that. */
const choose = async (fate: string, more: Record<string, string> = {}) => { await fill({ fate }); await fill(more); };

describe("opening a bottle and pouring from it", () => {
  it("opens it, says so, and goes on at the new line", async () => {
    await open();
    expect(red()).toEqual(["Open it"]);
    await press("Open it");
    expect([document.activeElement?.textContent, document.activeElement?.id === form()?.getAttribute("aria-labelledby"), red(), button("Finish it")]).toEqual(["Open this bottle", true, ["Open it"], undefined]);
    expect([...field("preservation").querySelectorAll("option")].map((one) => [one.value, one.textContent])).toEqual([["none", "Nothing"], ["vacuum", "A vacuum stopper"], ["argon", "Argon"], ["coravin", "Coravin"]]);
    expect(note()).toBe("It is recorded with the time now. This can’t be undone.");
    await fill({ preservation: "argon" });
    await press("Open it");
    expect([form(), status(), titles(), document.activeElement]).toEqual([null, "Opened.", ["Added to your collection", "Opened"], lines()[1]]);
    expect(text()).toContain("Kept with argon.");
    expect(text()).toContain("Open, 750 of 750 ml left");
    expect(red()).toEqual(["Pour or throw away"]);
  });

  it("pours some, or throws it away with a reason", async () => {
    await opened();
    await press("Pour or throw away");
    expect(note()).toBe("It is recorded with the time now. You can undo it until the bottle is finished, or counted again.");
    expect(form()?.textContent).toContain("How much, in ml. 750 ml were left when you began.");
    expect(document.querySelector('[name="reason"]')).toBeNull();
    await choose("pour", { amount: "150" });
    await press("Save");
    expect([status(), titles().at(-1), document.activeElement]).toEqual([SAVED, "Poured 150 ml", lines().at(-1)]);
    await press("Pour or throw away");
    await choose("waste", { reason: "corked", amount: "600" });
    await press("Save");
    expect([titles().at(-1), text().includes("Reason: Corked")]).toEqual(["Threw away 600 ml", true]);
    expect(note()).toBeUndefined();
    // Nothing is left to pour.
    expect([button("Pour or throw away"), red(), keys()]).toEqual([undefined, ["Finish it"], 2]);
  });

  it("leaves a reader alone who went to another line while the list was read", async () => {
    await opened();
    await press("Pour or throw away");
    await choose("pour", { amount: "150" });
    const list = later();
    server.next = [list.wait];
    await press("Save");
    expect(form()).toBeNull();
    lines()[0].focus();
    await list.go();
    expect([titles().at(-1), document.activeElement]).toEqual(["Poured 150 ml", lines()[0]]);
  });

  it("says what is wrong beside the field, goes there, and sends nothing", async () => {
    await opened();
    await press("Pour or throw away");
    await choose("waste", { amount: "800" });
    await press("Save");
    const says = (name: string) => document.getElementById(field(name).getAttribute("aria-describedby") ?? "")?.textContent;
    expect(["fate", "reason", "amount"].map(says)).toEqual([undefined, "Choose why.", "Write at most 750 ml."]);
    expect([document.activeElement, field("amount").getAttribute("aria-invalid"), alerts(), server.sent]).toEqual([field("reason"), "true", ["Nothing was sent. Check the fields marked above."], []]);
    // A reason that nobody asks for any more needs no checking.
    await fill({ amount: "150" });
    await press("Save");
    expect(alerts()).toHaveLength(1);
    await fill({ fate: "pour" });
    expect(alerts()).toEqual([]);
    await press("Cancel");
    expect([form(), document.activeElement, alerts()]).toEqual([null, button("Pour or throw away"), []]);
    // Once something was sent, it no longer says that nothing was.
    await press("Pour or throw away");
    await press("Save");
    await choose("pour", { amount: "150" });
    server.nextSent = ["lost"];
    await press("Save");
    expect(alerts()).toEqual([UNKNOWN]);
  });

  it("asks before something typed is left, and drops it when it is cleared", async () => {
    await opened();
    await press("Pour or throw away");
    await fill({ amount: "150" });
    expect(await isKept(document.querySelector('a[href="/pilot/collection"]')!)).toBe(true);
    expect(alerts()).toEqual(["Save this or cancel it before you leave this page."]);
    server.nextAccount = ["lost"];
    await comeBack();
    expect(form()?.closest("[hidden]")).not.toBeNull();
    await press("Clear what I typed");
    await press("Try again");
    expect([form(), server.sent]).toEqual([null, []]);
  });

  it("says once that the right to it is gone", async () => {
    await open();
    await press("Open it");
    server.accounts[0].canService = false;
    await press("Open it");
    const { message } = BOTTLES_REFUSALS.BOTTLES_SERVICE_OFF;
    expect([form(), alerts(), text().split(message).length - 1]).toEqual([null, [message], 1]);
  });

  it("says so once also when that comes after the form was cleared", async () => {
    await open();
    await press("Open it");
    const post = later();
    server.nextSent = [post.wait];
    await press("Open it");
    server.nextAccount = ["lost"];
    await comeBack();
    await press("Clear what I typed");
    await press("Try again");
    server.accounts[0].canService = false;
    await post.go();
    const { message } = BOTTLES_REFUSALS.BOTTLES_SERVICE_OFF;
    expect([alerts(), text().split(message).length - 1]).toEqual([[`What you recorded of the bottle earlier wasn’t saved. ${message}`], 1]);
  });

  it("says so once after an undo too", async () => {
    await drink(server, bottle, 2);
    await open();
    await press("Undo: ");
    server.accounts[0].canService = false;
    await press("Yes, undo it");
    const { message } = BOTTLES_REFUSALS.BOTTLES_SERVICE_OFF;
    expect([alerts(), text().split(message).length - 1]).toEqual([[message], 1]);
  });

  it("offers nothing for a bottle that is finished or gone, or without the right to it", async () => {
    const offered = () => ["Open it", "Pour or throw away", "Finish it"].filter((words) => button(words) !== undefined);
    const saysOff = () => text().includes(BOTTLES_REFUSALS.BOTTLES_SERVICE_OFF.message);
    server.accounts[0].canService = false;
    await open();
    expect([offered(), red(), saysOff()]).toEqual([[], [], true]);
    server.accounts[0].canService = true;
    await comeBack();
    expect([offered(), saysOff()]).toEqual([["Open it", "Finish it"], false]);
    server.bottles.retire(bottle);
    await comeBack();
    expect([offered(), saysOff()]).toEqual([[], false]);
    server.accounts[0].canService = false;
    await comeBack();
    expect([offered(), saysOff()]).toEqual([[], false]);
  });
});

describe("finishing a bottle", () => {
  it("does all the steps in order, each with its own key, and stays busy between them", async () => {
    await open();
    await press("Finish it");
    expect(form()?.textContent).toContain("What happened to the last 750 ml");
    expect(note()).toBe("It is recorded as opened, emptied and finished. It is recorded with the time now. This can’t be undone, and no earlier pour can be undone after it.");
    await choose("pour");
    const [first, second] = [later(), later()];
    server.nextSent = [first.wait, second.wait];
    await act(async () => { form()!.requestSubmit(); });
    await first.go();
    expect([kinds(), document.querySelector<HTMLButtonElement>('form [type="submit"]')?.disabled, button("Cancel")?.disabled]).toEqual([["open", "pour"], true, true]);
    await second.go();
    expect([kinds(), keys(), form(), status()]).toEqual([["open", "pour", "close"], 3, null, "Finished."]);
    expect([titles(), document.activeElement]).toEqual([["Added to your collection", "Opened", "Poured 750 ml", "Finished"], lines()[3]]);
    expect(text()).toContain("Finished, 750 ml");
    expect(red()).toEqual([]);
  });

  it("asks only about what is left", async () => {
    await drink(server, bottle, 2);
    await open();
    await press("Finish it");
    expect(form()?.textContent).toContain("What happened to the last 749 ml");
    expect(note()).toBe("It is recorded with the time now. This can’t be undone, and no earlier pour can be undone after it.");
  });

  it("asks nothing when nothing is left", async () => {
    await server.run(ana, { kind: "open", bottleId: bottle, expectedVersion: 0, preservation: "none" });
    await server.run(ana, { kind: "pour", bottleId: bottle, expectedVersion: 1, remainingMl: 750, amountMl: 750 });
    await open();
    await press("Finish it");
    expect(document.querySelectorAll("form select, form input")).toHaveLength(0);
    await press("Finish it");
    expect([kinds(), status()]).toEqual([["close"], "Finished."]);
  });

  it("goes on at the step whose answer was lost, and does no step twice", async () => {
    await open();
    await press("Finish it");
    await choose("waste", { reason: "spoiled" });
    // A pressed button that is off while it is busy drops the focus.
    await act(async () => (document.activeElement as HTMLElement).blur());
    server.nextSent = [null, "saved but lost", fails("BOTTLES_SERVICE_OFF", 403)];
    await press("Finish it");
    expect([alerts(), field("fate").disabled, document.activeElement]).toEqual([[UNKNOWN], true, button("Send again")]);
    // The grant is looked at before the key, so this says nothing of the first try.
    await press("Send again");
    expect(alerts()).toEqual([UNKNOWN]);
    await press("Send again");
    expect([kinds(), keys(), status()]).toEqual([["open", "waste", "waste", "waste", "close"], 3, "Finished."]);
    expect(await rowsOf(server, bottle, "waste")).toHaveLength(1);
  });

  it("says that only a part was saved when a later step saved nothing", async () => {
    await open();
    await press("Finish it");
    await choose("pour");
    server.nextSent = [null, fails("BOTTLES_UNAVAILABLE", 503)];
    await press("Finish it");
    expect([kinds(), form(), alerts(), titles()]).toEqual([["open", "pour"], null, [PART], ["Added to your collection", "Opened"]]);
  });

  it("says that only a part was saved when a later step is refused", async () => {
    await open();
    await press("Finish it");
    await choose("pour");
    server.nextSent = [null, fails("BOTTLES_CHANGED", 409)];
    await press("Finish it");
    expect([form(), alerts(), titles().at(-1), document.activeElement?.getAttribute("role")]).toEqual([null, [PART], "Opened", "alert"]);
    await press("Finish it");
    expect(alerts()).toEqual([]);
  });

  it("still says so after a lost answer and one more try, and not when a later one is refused as a whole", async () => {
    await open();
    await press("Finish it");
    await choose("pour");
    server.nextSent = [null, "lost", fails("BOTTLES_CHANGED", 409), fails("BOTTLES_CHANGED", 409)];
    await press("Finish it");
    await press("Send again");
    expect(alerts()).toEqual([PART]);
    await press("Pour or throw away");
    await choose("pour", { amount: "5" });
    await press("Save");
    expect(alerts()).toEqual([CHANGED]);
  });

  it("still says so when the page could not be read meanwhile", async () => {
    await open();
    await press("Finish it");
    await choose("pour");
    server.nextSent = [null, fails("BOTTLES_CHANGED", 409)];
    server.next = [fails("not_ready", 503)];
    await press("Finish it");
    expect(text()).toContain("This part of Terroir is not ready yet.");
    await comeBack();
    expect(alerts()).toEqual([PART]);
  });

  it("doesn't know, rather than that a part was saved, when it is closed after a lost answer to a later step", async () => {
    await open();
    await press("Finish it");
    await choose("pour");
    server.nextSent = [null, "saved but lost"];
    await press("Finish it");
    await press("Close");
    expect([alerts(), facts()?.includes("Open, 0 of 750 ml left")]).toEqual([[DOUBT], true]);
  });

  /** Sends it, and comes back to the tab before the answer to its last step so far, when nobody can say who is here. */
  async function clearedAt(steps: (Response | null)[]) {
    await open();
    await press("Finish it");
    await choose("waste", { reason: "corked" });
    const last = later();
    server.nextSent = [...steps.slice(0, -1), last.wait.then(() => steps.at(-1)!)];
    await press("Finish it");
    server.nextAccount = ["lost"];
    await comeBack();
    await press("Clear what I typed");
    return last;
  }

  it.each([["", [null], ["open"]], [", or when that one is refused", [null, fails("BOTTLES_CHANGED", 409)], ["open", "waste"]]])("sends no further step once it was cleared, and says what that left%s", async (_, steps, sent) => {
    const last = await clearedAt(steps);
    await last.go();
    await press("Try again");
    expect([kinds(), [status(), ...alerts()].join(""), form()]).toEqual([sent, PART, null]);
    expect(facts()).toContain("Open, 750 of 750 ml left");
  });

  it("offers nothing new until the answer to what was cleared is here", async () => {
    const last = await clearedAt([null]);
    await press("Try again");
    expect([status(), button("Finish it"), button("Open it"), red()]).toEqual([ON_ITS_WAY, undefined, undefined, []]);
    await last.go();
    expect([status(), button("Finish it") !== undefined]).toEqual([PART, true]);
  });

  it("goes on while the page asks again who is here", async () => {
    await open();
    await press("Finish it");
    await choose("pour");
    const [first, account] = [later(), later()];
    server.nextSent = [first.wait];
    await press("Finish it");
    server.nextAccount = [account.wait];
    await comeBack();
    expect(form()?.closest("[hidden]")).not.toBeNull();
    await first.go();
    await account.go();
    expect([kinds(), status(), form()]).toEqual([["open", "pour", "close"], "Finished.", null]);
  });
});

describe("a bottle that changed, or an answer that never came", () => {
  it("says that what was cleared was refused, until something else is begun", async () => {
    await drink(server, bottle, 1);
    await open();
    await press("Pour or throw away");
    await choose("pour", { amount: "150" });
    const post = later();
    server.nextSent = [post.wait.then(() => fails("BOTTLES_CHANGED", 409))];
    await press("Save");
    server.nextAccount = ["lost"];
    await comeBack();
    await press("Clear what I typed");
    await press("Try again");
    await post.go();
    expect(alerts()).toEqual([`What you recorded of the bottle earlier wasn’t saved. ${CHANGED}`]);
    await press("Pour or throw away");
    await choose("pour", { amount: "100" });
    await press("Save");
    expect([form(), status(), alerts()]).toEqual([null, SAVED, []]);
  });

  it("offers nothing for the bottle as it was until a newer one is read", async () => {
    await drink(server, bottle, 2);
    await open();
    await press("Pour or throw away");
    await choose("pour", { amount: "150" });
    await server.run(ana, { kind: "pour", bottleId: bottle, expectedVersion: 2, remainingMl: 749, amountMl: 700 });
    server.next = ["lost"];
    await press("Save");
    expect([alerts()[0], button("Pour or throw away"), button("Finish it"), button("Undo: ")]).toEqual([CHANGED, undefined, undefined, undefined]);
    await press("Try again");
    expect([facts()?.includes("Open, 49 of 750 ml left"), button("Pour or throw away") !== undefined, button("Undo: ") !== undefined]).toEqual([true, true, true]);
  });

  it.each([["REQUEST_TIMEOUT", 408, "This didn’t reach Terroir in time, so it wasn’t saved. Try again."], ["BOTTLES_UNAVAILABLE", 503, "Terroir can’t answer right now, so this wasn’t saved. Try again in a moment."]])("keeps what was typed when a try saved nothing: %s", async (code, state, words) => {
    await opened();
    await press("Pour or throw away");
    await choose("pour", { amount: "150" });
    await act(async () => (document.activeElement as HTMLElement).blur());
    server.nextSent = [fails(code, state)];
    await press("Save");
    expect([alerts(), field("amount").value, field("amount").disabled, document.activeElement]).toEqual([[words], "150", false, button("Save")]);
    await fill({ amount: "100" });
    await press("Save");
    expect([status(), titles().at(-1)]).toEqual([SAVED, "Poured 100 ml"]);
  });

  it("still doesn't know the end of an earlier try when a later one saved nothing", async () => {
    await opened();
    await press("Pour or throw away");
    await choose("pour", { amount: "150" });
    server.nextSent = ["saved but lost", fails("BOTTLES_UNAVAILABLE", 503)];
    await press("Save");
    await press("Send again");
    expect([alerts(), field("amount").disabled]).toEqual([[UNKNOWN], true]);
    await press("Send again");
    expect([keys(), (await rowsOf(server, bottle, "pour")).length]).toEqual([1, 1]);
  });

  it("goes back to the button that opened the form when it is cancelled", async () => {
    await opened();
    await press("Finish it");
    await press("Cancel");
    expect(document.activeElement).toBe(button("Finish it"));
  });

  it("refuses what was meant for the bottle as it was, and shows it as it is", async () => {
    await opened();
    await press("Pour or throw away");
    await choose("pour", { amount: "150" });
    await server.run(ana, { kind: "pour", bottleId: bottle, expectedVersion: 1, remainingMl: 750, amountMl: 700 });
    // Also after a return to the tab: the person typed it for 750 ml.
    await comeBack();
    await press("Save");
    expect([form(), alerts(), titles().at(-1)]).toEqual([null, [CHANGED], "Poured 700 ml"]);
    expect(text()).toContain("Open, 50 of 750 ml left");
    await press("Pour or throw away");
    expect(alerts()).toEqual([]);
    await choose("pour", { amount: "50" });
    await press("Save");
    expect(status()).toBe(SAVED);
  });

  it("knows that it wasn't saved when the ledger refuses the same command after a lost answer", async () => {
    await opened();
    await press("Pour or throw away");
    await choose("pour", { amount: "150" });
    server.nextSent = ["lost", fails("BOTTLES_CHANGED", 409)];
    await press("Save");
    await press("Send again");
    expect([form(), alerts()]).toEqual([null, [CHANGED]]);
  });

  it("says where to look when it is closed without an answer, and says it is no news when it was saved", async () => {
    await opened();
    await press("Pour or throw away");
    await choose("pour", { amount: "150" });
    server.nextSent = ["saved but lost"];
    await press("Save");
    expect(await isKept(document.querySelector('a[href="/pilot/collection"]')!)).toBe(true);
    await press("Close");
    expect([form(), alerts(), titles().at(-1)]).toEqual([null, [DOUBT], "Poured 150 ml"]);
    await press("Pour or throw away");
    await choose("pour", { amount: "100" });
    server.nextSent = ["saved but lost"];
    await press("Save");
    await press("Send again");
    expect([status(), (await rowsOf(server, bottle, "pour")).length]).toEqual(["This was already saved, so it wasn’t written again.", 2]);
  });

  it("reads again when it is closed, because it can be saved after the last look", async () => {
    await opened();
    await press("Pour or throw away");
    await choose("pour", { amount: "150" });
    server.nextSent = ["lost"];
    await press("Save");
    await server.bottles.as(ana).run(server.sent[0]);
    expect(titles().at(-1)).toBe("Opened");
    await press("Close");
    expect([alerts(), titles().at(-1), facts()?.includes("Open, 600 of 750 ml left")]).toEqual([[DOUBT], "Poured 150 ml", true]);
  });
});

describe("what the page says of the bottle", () => {
  it("is what the receipt says while the list is late or can't be read", async () => {
    await opened();
    await press("Pour or throw away");
    await choose("pour", { amount: "150" });
    server.next = ["lost"];
    await press("Save");
    expect([status(), facts()?.includes("Open, 600 of 750 ml left"), alerts()]).toEqual([SAVED, true, ["We couldn’t load this. Check the connection, then try again."]]);
    const list = later();
    server.next = [list.wait];
    await press("Finish it");
    expect(form()?.textContent).toContain("What happened to the last 600 ml");
    await choose("pour");
    await press("Finish it");
    expect([kinds(), status(), facts()?.includes("Finished, 750 ml"), button("Finish it")]).toEqual([["pour", "pour", "close"], "Finished.", true, undefined]);
    await list.go();
    expect(titles().at(-1)).toBe("Finished");
  });

  it("no longer names the slot that an opened bottle left", async () => {
    server.bottles.put(bottle, RACK);
    await open();
    expect(facts()).toContain("Home: Hall rack, Row 2, column 4");
    await press("Open it");
    server.next = ["lost"];
    await press("Open it");
    expect([facts()?.includes("Open, 750 of 750 ml left"), facts()?.includes("Hall rack")]).toEqual([true, false]);
  });

  it("is what the newest receipt says when a pour follows an undo", async () => {
    await drink(server, bottle, 2);
    await open();
    await press("Undo: ");
    server.next = ["lost", "lost"];
    await press("Yes, undo it");
    await press("Pour or throw away");
    await choose("pour", { amount: "150" });
    await press("Save");
    expect([status(), facts()?.includes("Open, 600 of 750 ml left")]).toEqual([SAVED, true]);
  });

  it("offers no second undo until the list has the first", async () => {
    await drink(server, bottle, 2);
    await open();
    await press("Undo: ");
    server.next = ["lost"];
    await press("Yes, undo it");
    expect([status(), facts()?.includes("Open, 750 of 750 ml left"), button("Undo: ")]).toEqual(["Undone. Both lines stay in the history.", true, undefined]);
    await press("Try again");
    expect([titles().at(-1), button("Undo: ")]).toEqual(["Put back 1 ml", undefined]);
  });

  it("follows a newer read, also of a bottle that was changed on another device", async () => {
    await opened();
    await press("Pour or throw away");
    await choose("pour", { amount: "150" });
    await press("Save");
    await server.run(ana, { kind: "pour", bottleId: bottle, expectedVersion: 2, remainingMl: 600, amountMl: 100 });
    await comeBack();
    expect(facts()).toContain("Open, 500 of 750 ml left");
  });
});

describe("a send that nobody knows the end of", () => {
  it("is named when its form was cleared meanwhile, and nothing new can be sent before that", async () => {
    await opened();
    await press("Pour or throw away");
    await choose("pour", { amount: "150" });
    const post = later();
    server.nextSent = [post.wait.then(() => { throw new TypeError("Failed to fetch"); })];
    await press("Save");
    server.nextAccount = ["lost"];
    await comeBack();
    await press("Clear what I typed");
    await press("Try again");
    expect([alerts(), status(), button("Pour or throw away")]).toEqual([[], ON_ITS_WAY, undefined]);
    const reads = server.reads.length;
    await post.go();
    expect([alerts(), button("Pour or throw away"), server.reads.length]).toEqual([[DOUBT], undefined, reads + 1]);
    await press("I have looked");
    expect([alerts(), document.activeElement]).toEqual([[DOUBT], button("Pour or throw away")]);
  });

  it("is still named when the page could not be read meanwhile", async () => {
    await opened();
    await press("Pour or throw away");
    await choose("pour", { amount: "150" });
    server.nextSent = ["saved but lost"];
    server.next = [fails("not_ready", 503)];
    await press("Save");
    await comeBack();
    expect([alerts(), field("amount").value, facts()?.includes("Open, 600 of 750 ml left")]).toEqual([[DOUBT], "", true]);
  });

  it("holds the page, also when nothing was typed", async () => {
    await open();
    await press("Open it");
    const post = later();
    server.nextSent = [post.wait.then(() => { throw new TypeError("Failed to fetch"); })];
    await press("Open it");
    const link = document.querySelector('a[href="/pilot/collection"]')!;
    expect(await isKept(link)).toBe(true);
    await post.go();
    expect([await isKept(link), field("preservation").disabled]).toEqual([true, true]);
    expect(server.sent[0].command).toMatchObject({ kind: "open", preservation: "none" });
  });
});

describe("undoing a pour", () => {
  it("asks if it is the same bottle, puts the wine back, and keeps both lines", async () => {
    await drink(server, bottle, 3);
    await open();
    await press("Undo: Poured 1 ml");
    expect(dialog()).toMatch(/^Undo this\?Poured 1 ml, [^.]+\. Undo it only if you still have this same bottle\. To correct it, record it again afterwards\. The line stays in the history, crossed out\.Keep itYes, undo it$/);
    await press("Yes, undo it");
    expect([dialog(), status(), titles().at(-1), document.activeElement]).toEqual([null, "Undone. Both lines stay in the history.", "Put back 1 ml", lines().at(-1)]);
    expect([lines()[2].dataset.over, document.querySelectorAll('[aria-label^="Undo: "]').length]).toEqual(["true", 1]);
  });

  it("says so when it can't be undone any more", async () => {
    await drink(server, bottle, 2);
    await open();
    await press("Undo: ");
    server.nextSent = [fails("BOTTLES_UNDO_UNAVAILABLE", 409)];
    await press("Yes, undo it");
    expect([dialog(), alerts()]).toEqual([null, [BOTTLES_REFUSALS.BOTTLES_UNDO_UNAVAILABLE.message]]);
  });

  it("knows what an answer says of a try that nobody knows the end of", async () => {
    await drink(server, bottle, 2);
    await open();
    await press("Undo: ");
    server.nextSent = ["lost", fails("BOTTLES_NOT_FOUND", 404), fails("BOTTLES_UNDO_UNAVAILABLE", 409), "lost"];
    await press("Yes, undo it");
    expect(alerts()).toEqual([UNKNOWN]);
    await press("Send again");
    expect(alerts()).toEqual([UNKNOWN]);
    await press("Send again");
    expect([dialog(), alerts()]).toEqual([null, [BOTTLES_REFUSALS.BOTTLES_UNDO_UNAVAILABLE.message]]);
    await press("Undo: ");
    await press("Yes, undo it");
    await press("Close");
    expect([dialog(), status()]).toEqual([null, "We don’t know if that was undone. Look at the line once the list has loaded."]);
  });

  it("holds the page while nobody knows if it was done", async () => {
    await drink(server, bottle, 2);
    await open();
    const isHeld = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    await press("Undo: ");
    expect(isHeld()).toBe(false);
    server.nextSent = ["lost"];
    await press("Yes, undo it");
    expect(isHeld()).toBe(true);
    await press("Send again");
    expect([isHeld(), status()]).toEqual([false, "Undone. Both lines stay in the history."]);
  });

  it("is offered only where the ledger allows it, and never beside a form", async () => {
    await drink(server, bottle, 2);
    await open();
    expect(document.querySelectorAll('[aria-label^="Undo: "]')).toHaveLength(1);
    await press("Pour or throw away");
    expect(button("Undo: ")).toBeUndefined();
    await press("Cancel");
    server.accounts[0].canService = false;
    await comeBack();
    expect(button("Undo: ")).toBeUndefined();
    server.accounts[0].canService = true;
    await comeBack();
    await press("Finish it");
    await choose("pour");
    await press("Finish it");
    expect([status(), button("Undo: ")]).toEqual(["Finished.", undefined]);
  });
});

it("hides the bottle at once when a send says that somebody else is signed in, also when nothing more can be read", async () => {
  await opened();
  await press("Pour or throw away");
  await choose("pour", { amount: "150" });
  server.signedIn = bo;
  server.next = ["lost", "lost", "lost"];
  await press("Save");
  expect([text().includes("Tinto"), text().includes("Opened"), form()]).toEqual([false, false, null]);
});

it("shows nothing of a send to somebody else who signed in meanwhile", async () => {
  await opened();
  await press("Pour or throw away");
  await choose("pour", { amount: "150" });
  const post = later();
  server.nextSent = [post.wait];
  await press("Save");
  server.signedIn = null;
  await comeBack();
  await post.go();
  expect([text().includes("You’re signed out"), alerts(), form()]).toEqual([true, [], null]);
  expect(vi.mocked(fetch).mock.calls.length).toBeLessThan(20);
});

describe("an answer that finds the page another one than at the press", () => {
  /** The form is cleared while the account can't be checked. */
  async function clear() {
    server.nextAccount = ["lost"];
    await comeBack();
    await press("Clear what I typed");
    await press("Try again");
  }
  async function pourSome() {
    await opened();
    await press("Pour or throw away");
    await choose("pour", { amount: "150" });
  }

  it("lets nothing new be sent after a form that was cleared with a lost answer, until the page was read and looked at", async () => {
    await pourSome();
    server.nextSent = ["saved but lost"];
    await press("Save");
    // Read once for the cleared form, and once for the return.
    server.next = ["lost", "lost"];
    await clear();
    const looked = button("I have looked")!;
    looked.focus();
    await click(looked);
    expect([alerts()[0], looked.getAttribute("aria-disabled"), button("Pour or throw away"), button("Undo: ")]).toEqual([DOUBT, "true", undefined, undefined]);
    looked.focus();
    await press("Try again");
    expect([facts()?.includes("Open, 600 of 750 ml left"), button("Pour or throw away"), looked.isConnected]).toEqual([true, undefined, true]);
    await press("I have looked");
    expect(button("Pour or throw away")).toBeDefined();
  });

  it("asks for the later lines first when what was sent can be among them", async () => {
    await drink(server, bottle, BOTTLES_PAGE_LIMIT + 2);
    await open();
    await press("Pour or throw away");
    await choose("pour", { amount: "1" });
    server.nextSent = ["saved but lost"];
    await press("Save");
    await clear();
    expect([text().includes("Show all the later lines first."), button("I have looked")!.getAttribute("aria-disabled")]).toEqual([true, "true"]);
    await press("I have looked");
    expect(button("Pour or throw away")).toBeUndefined();
    await press("Show later lines");
    await press("I have looked");
    expect(button("Pour or throw away")).toBeDefined();
  });

  it("offers nothing after a refusal when a read from before it is drawn only then", async () => {
    await pourSome();
    let [refuse, arrive] = [() => {}, () => {}];
    server.nextSent = [new Promise((done) => { refuse = () => done(fails("BOTTLES_CHANGED", 409)); })];
    await press("Save");
    server.next = [new Promise((done) => { arrive = () => done(null); }), "lost"];
    await comeBack();
    // One turn of `act` draws once, at its end: the read has answered by then, and so has the refusal.
    await act(async () => {
      arrive();
      await new Promise((done) => setTimeout(done, 10));
      refuse();
      await new Promise((done) => setTimeout(done, 10));
    });
    await settle();
    expect([alerts()[0], button("Pour or throw away")]).toEqual([CHANGED, undefined]);
  });

  it("hides the bottle also when the refusal leaves an earlier try open", async () => {
    await pourSome();
    server.nextSent = ["lost", fails("BOTTLES_NOT_FOUND", 404)];
    await press("Save");
    server.next = ["lost"];
    await press("Send again");
    expect([text().includes("Tinto"), lines()]).toEqual([false, []]);
  });

  it("holds the page while something is sent also when the bottle can't be shown any more", async () => {
    await pourSome();
    const post = later();
    server.nextSent = [post.wait];
    await press("Save");
    server.next = [fails("PILOT_NOT_READY", 503), Response.json({ code: "BOTTLES_NOT_FOUND", message: "Gone" }, { status: 404 })];
    await comeBack();
    await comeBack();
    expect(text()).not.toContain("Tinto");
    const link = document.querySelector('a[href="/pilot/collection"]')!;
    expect([await isKept(link), text()]).toEqual([true, expect.stringContaining("This is still being sent.")]);
    await post.go();
    expect(await isKept(link)).toBe(false);
  });

  it("offers nothing for a bottle that changed, also when it was read again while the answer was awaited", async () => {
    await pourSome();
    const post = later();
    server.nextSent = [post.wait.then(() => fails("BOTTLES_CHANGED", 409))];
    await press("Save");
    await comeBack();
    server.next = ["lost"];
    await post.go();
    expect([alerts()[0], button("Pour or throw away"), button("Finish it")]).toEqual([CHANGED, undefined, undefined]);
    await press("Try again");
    expect(button("Pour or throw away")).toBeDefined();
  });

  it.each(["BOTTLES_NOT_FOUND", "SETUP_ACTOR_DISABLED"] as const)("hides the bottle at once after %s, until it can be read", async (code) => {
    await pourSome();
    server.nextSent = [fails(code, BOTTLES_REFUSALS[code].status)];
    server.next = ["lost"];
    await press("Save");
    expect([text().includes("Tinto"), lines(), form(), alerts()[0], document.activeElement?.tagName]).toEqual([false, [], null, BOTTLES_REFUSALS[code].message, "H1"]);
    await press("Try again");
    // Why the pour wasn't saved stays, beside the bottle.
    expect([text().includes("Tinto"), alerts()]).toEqual([true, [BOTTLES_REFUSALS[code].message]]);
  });

  it("holds the page while a cleared form is still being sent", async () => {
    await pourSome();
    const post = later();
    server.nextSent = [post.wait];
    await press("Save");
    await clear();
    const link = document.querySelector('a[href="/pilot/collection"]')!;
    expect([status(), await isKept(link)]).toEqual([ON_ITS_WAY, true]);
    await post.go();
    expect(await isKept(link)).toBe(false);
  });

  it("goes to the words that say it is saved while the line is not read yet, and then to the line", async () => {
    await pourSome();
    const read = later();
    server.next = [read.wait];
    button("Save")!.focus();
    await press("Save");
    expect(document.activeElement?.textContent).toBe(SAVED);
    await read.go();
    expect(document.activeElement).toBe(lines().at(-1));
  });
});

describe("two presses before the first one is drawn", () => {
  const twice = async (words: string) => {
    await act(async () => { for (let i = 0; i < 2; i += 1) button(words)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
    await settle();
  };
  it("finish the bottle once, to the end", async () => {
    await open();
    await press("Finish it");
    await choose("pour");
    await act(async () => { for (let i = 0; i < 2; i += 1) form()!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await settle();
    expect([kinds(), status()]).toEqual([["open", "pour", "close"], "Finished."]);
  });
  it("undo once, and keep the question while nobody knows the end of it", async () => {
    await drink(server, bottle, 2);
    await open();
    await press("Undo: ");
    server.nextSent = ["lost"];
    await twice("Yes, undo it");
    expect([server.sent.length, alerts(), button("Send again") !== undefined]).toEqual([1, [UNKNOWN], true]);
  });
});

it("gives the focus back to the line after its question was away for an account check", async () => {
  await drink(server, bottle, 2);
  await open();
  button("Undo: ")!.focus();
  await press("Undo: ");
  server.nextAccount = ["lost"];
  await comeBack();
  await press("Try again");
  await press("Keep it");
  await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  expect(document.activeElement).toBe(lines().at(-1));
});

it("keeps the question about a line through a failed account check, whatever is pressed meanwhile", async () => {
  await drink(server, bottle, 2);
  await open();
  await press("Undo: ");
  server.nextSent = ["lost"];
  await press("Yes, undo it");
  server.nextAccount = ["lost"];
  await comeBack();
  expect(dialog()).toBeNull();
  await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  await press("Try again");
  expect(button("Send again")).toBeDefined();
  await press("Send again");
  expect([keys(), status()]).toEqual([1, "Undone. Both lines stay in the history."]);
});

it("doesn't say of a new pour that a part of it was saved because that was so before", async () => {
  await open();
  await press("Finish it");
  await choose("pour");
  server.nextSent = [null, fails("BOTTLES_CHANGED", 409)];
  await press("Finish it");
  expect(alerts()).toEqual([PART]);
  await press("Pour or throw away");
  await choose("pour", { amount: "150" });
  server.nextSent = [fails("BOTTLES_UNAVAILABLE", 503)];
  await press("Save");
  server.nextAccount = ["lost"];
  await comeBack();
  await press("Clear what I typed");
  await press("Try again");
  expect([alerts().length, alerts()[0]?.startsWith("What you recorded of the bottle earlier wasn’t saved.")]).toEqual([1, true]);
});
