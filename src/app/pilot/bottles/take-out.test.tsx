import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BOTTLES_REFUSALS, OUT_REASONS } from "@/domains/pilot/bottles/port";
import { mount } from "@/test/render";

import { BottleHistory } from "./bottle-history";
import { actorOf, alerts, ana, button, comeBack, dialog, fails, field, fill, later, leave, lines, press, pretendBottles, RACK, rowsOf, settle, status, text, TINTO } from "./bottles-test-helpers";

const TAKE = "Take it out";
const UNKNOWN = "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice.";
const GONE = "Sealed, 750 ml. No longer in your collection.";
let server: ReturnType<typeof pretendBottles>;
let bottle: string;

beforeEach(() => {
  server = pretendBottles();
  [bottle] = server.bottles.add(actorOf(ana), TINTO);
});
afterEach(leave);

const open = async () => { await mount(<BottleHistory bottleId={bottle} />); await settle(); };
const begin = async (values: Record<string, string> = { reason: "sold" }) => { await open(); await press(TAKE); await fill(values); };
const form = () => document.querySelector("form");
const facts = () => document.querySelector("header")?.textContent;
const red = () => [...document.querySelectorAll('[data-tone="primary"]')].map((one) => one.textContent);
const titles = () => lines().map((line) => line.querySelector("h3")?.textContent);
const keys = () => new Set(server.sent.map(({ operationKey }) => operationKey)).size;
const outs = () => rowsOf(server, bottle, "take_out");
const note = () => document.getElementById(document.querySelector('form [type="submit"]')?.getAttribute("aria-describedby") ?? "")?.textContent;

describe("taking a bottle out", () => {
  it("asks why and nothing else, and says what happens to its slot", async () => {
    server.bottles.put(bottle, RACK);
    await open();
    expect(red()).toEqual(["Open it"]);
    await press(TAKE);
    expect([document.activeElement?.textContent, red()]).toEqual(["Take it out of your collection", [TAKE]]);
    expect([...document.querySelectorAll("form label")].map((label) => [label.firstChild?.textContent, label.querySelector<HTMLInputElement>("[name]")?.name])).toEqual([
      ["Why it leaves", "reason"], ["Your note, if you like. Needed for “Another reason”.", "note"],
    ]);
    expect([...field("reason").querySelectorAll("option")].map((one) => [one.value, one.textContent])).toEqual([["", "Choose"], ...Object.entries(OUT_REASONS)]);
    expect(note()).toBe("It is recorded with the time now, and its history stays. Your lists no longer show it. You can put it back from this page, so keep the address of this page if you aren’t sure. It leaves its slot (Hall rack, Row 2, column 4), which isn’t kept for it.");
    await press(TAKE);
    expect([server.sent, document.activeElement, alerts()]).toEqual([[], field("reason"), ["Nothing was sent. Check the fields marked above."]]);
    await fill({ reason: "other" });
    await press(TAKE);
    expect([server.sent, document.activeElement, document.getElementById(field("note").getAttribute("aria-describedby") ?? "")?.textContent]).toEqual([[], field("note"), "Say why."]);
    await press("Cancel");
    expect([form(), document.activeElement]).toEqual([null, button(TAKE)]);
  });

  it("says that it is gone, with why, goes on at the new line, and offers only to put it back", async () => {
    server.bottles.put(bottle, RACK);
    await begin({ reason: "given_away", note: "To a cousin" });
    await press(TAKE);
    expect([form(), status(), titles().at(-1)]).toEqual([null, "Taken out of your collection.", "Left Hall rack"]);
    expect(document.activeElement?.textContent).toContain("Taken out of your collectionReason: Given awayYour note: To a cousin");
    expect([facts()?.includes(GONE), facts()?.includes("Hall rack")]).toEqual([true, false]);
    expect(["Open it", "Finish it", TAKE].map(button)).toEqual([undefined, undefined, undefined]);
    expect(button("Put it back: Taken out of your collection")?.textContent).toBe("Put it back");
  });

  it("doesn't need the right to open and pour, and isn't there for an open bottle", async () => {
    server.accounts[0].canService = false;
    await open();
    expect([red(), button("Open it"), text().includes(BOTTLES_REFUSALS.BOTTLES_SERVICE_OFF.message)]).toEqual([[], undefined, true]);
    await press(TAKE);
    await fill({ reason: "sold" });
    await press(TAKE);
    expect(facts()).toContain(GONE);
    await leave();
    server = pretendBottles();
    [bottle] = server.bottles.add(actorOf(ana), TINTO);
    await server.run(ana, { kind: "open", bottleId: bottle, expectedVersion: 0, preservation: "none" });
    await open();
    expect([button("Pour or throw away") !== undefined, button(TAKE)]).toEqual([true, undefined]);
  });

  it("says that it is gone also when the list can't be read after it", async () => {
    server.bottles.put(bottle, RACK);
    await begin();
    server.next = ["lost"];
    await press(TAKE);
    expect([facts()?.includes(GONE), facts()?.includes("Hall rack"), button(TAKE), button("Open it"), status()]).toEqual([true, false, undefined, undefined, "Taken out of your collection."]);
  });

  it("is refused for a bottle that was opened or taken out meanwhile", async () => {
    for (const command of [{ kind: "open", preservation: "none" }, { kind: "take_out", reason: "lost", note: null }] as const) {
      [bottle] = server.bottles.add(actorOf(ana), TINTO);
      await begin();
      await server.run(ana, { ...command, bottleId: bottle, expectedVersion: 0 });
      await press(TAKE);
      expect([form(), alerts(), button(TAKE), (await outs()).length]).toEqual([null, [BOTTLES_REFUSALS.BOTTLES_CHANGED.message], undefined, command.kind === "open" ? 0 : 1]);
      await leave();
      server = pretendBottles();
    }
  });

  it("is done once after a lost answer", async () => {
    await begin();
    server.nextSent = ["saved but lost", fails("BOTTLES_UNCONFIRMED", 502)];
    await press(TAKE);
    expect([alerts(), field("reason").disabled]).toEqual([[UNKNOWN], true]);
    await press("Send again");
    expect(alerts()).toEqual([UNKNOWN]);
    await press("Send again");
    expect([form(), status(), keys(), (await outs()).length]).toEqual([null, "This was already saved, so it wasn’t written again.", 1, 1]);
  });
});

describe("putting it back", () => {
  beforeEach(async () => { await server.run(ana, { kind: "take_out", bottleId: bottle, expectedVersion: 0, reason: "mistake", note: null }); });

  it("asks if it is the same sealed bottle, and crosses out the line", async () => {
    server.accounts[0].canService = false;
    await open();
    await press("Put it back: ");
    expect(dialog()).toContain("Put it back?");
    expect(dialog()).toMatch(/Taken out of your collection, [^.]*\. Put it back only if you have this same bottle, still sealed\. It goes back to Home, but into no slot\. The line stays in the history, crossed out\./);
    await press("Leave it out");
    expect([dialog(), server.sent, document.activeElement]).toEqual([null, [], lines()[1]]);
    button("Put it back: ")!.focus();
    await press("Put it back: ");
    await press("Yes, put it back");
    expect([status(), titles().slice(1), document.activeElement]).toEqual(["Put back in your collection. Both lines stay in the history.", ["Taken out of your collection", "Put back in your collection"], lines()[2]]);
    expect([lines()[1].dataset.over, lines()[1].textContent?.includes("This was undone later."), facts()?.includes(GONE), button("Put it back")]).toEqual(["true", true, false, undefined]);
    expect(button(TAKE)).toBeDefined();
  });

  it("says that it is back also when the list can't be read after it, and doesn't offer the old line again", async () => {
    await open();
    await press("Put it back: ");
    server.next = ["lost"];
    await press("Yes, put it back");
    expect([facts()?.includes(GONE), button(TAKE) !== undefined, button("Put it back")]).toEqual([false, true, undefined]);
  });

  it("doesn't say that it is there when it was taken out again since", async () => {
    await open();
    await press("Put it back: ");
    server.nextSent = ["saved but lost"];
    await press("Yes, put it back");
    expect(alerts()).toContain(UNKNOWN);
    await server.run(ana, { kind: "take_out", bottleId: bottle, expectedVersion: 2, reason: "lost", note: null });
    await press("Send again");
    expect([dialog(), status(), facts()?.includes(GONE), titles().at(-1)]).toEqual([null, "Put back in your collection. Both lines stay in the history.", true, "Taken out of your collection"]);
  });

  it("isn't offered beside a form or for a bottle that is gone in another way, and waits for a read", async () => {
    await open();
    const list = later();
    server.next = [list.wait];
    await press("Put it back: ");
    await press("Yes, put it back");
    expect([facts()?.includes(GONE), button("Put it back")]).toEqual([false, undefined]);
    await list.go();
    server.bottles.retire(bottle);
    await comeBack();
    expect([facts()?.includes(GONE), button("Put it back"), button(TAKE)]).toEqual([true, undefined, undefined]);
  });
});
