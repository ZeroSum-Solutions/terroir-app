import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BOTTLES_REFUSALS, OUT_REASONS } from "@/domains/pilot/bottles/port";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { mount } from "@/test/render";

import { BottleHistory } from "./bottle-history";
import { actorOf, alerts, ana, button, CELLAR, comeBack, dialog, fails, field, fill, later, leave, lines, press, pretendBottles, RACK, rowsOf, settle, status, TINTO, VALID } from "./bottles-test-helpers";

const TAKE = "Take it out of your collection";
const UNKNOWN = "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice.";
const CHANGED = BOTTLES_REFUSALS.BOTTLES_CHANGED.message;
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
const titles = () => lines().map((line) => line.querySelector("h3")?.textContent);
const keys = () => new Set(server.sent.map(({ operationKey }) => operationKey)).size;
const outs = () => rowsOf(server, bottle, "take_out");
const GONE = "Sealed, 750 ml. No longer in your collection.";

describe("taking a bottle out", () => {
  it("asks why and nothing else, and stands alone", async () => {
    server.bottles.put(bottle, RACK);
    await open();
    await press(TAKE);
    expect([document.activeElement?.textContent, document.activeElement?.id]).toEqual([TAKE, form()?.getAttribute("aria-labelledby")]);
    expect([...document.querySelectorAll("form label")].map((label) => [label.firstChild?.textContent, label.querySelector<HTMLInputElement>("[name]")?.name])).toEqual([
      ["Why it leaves", "reason"], ["Your note, if you like. Needed for “Another reason”.", "note"],
    ]);
    expect([...field("reason").querySelectorAll("option")].map((one) => [one.value, one.textContent])).toEqual([["", "Choose"], ...Object.entries(OUT_REASONS)]);
    expect(document.getElementById(button("Take it out")?.getAttribute("aria-describedby") ?? "")?.textContent)
      .toBe("It leaves its slot: Hall rack, Row 2, column 4. It is recorded with the time now, and its history stays. If it was a mistake, you can put it back from this page. Its slot isn’t kept for it.");
    expect([button("Open it"), button("Add what you know"), button("Correct the vintage"), document.querySelectorAll('[data-tone="primary"]').length]).toEqual([undefined, undefined, undefined, 1]);
    await press("Take it out");
    expect([server.sent, document.activeElement, alerts()]).toEqual([[], field("reason"), ["Nothing was sent. Check the fields marked above."]]);
    await press("Cancel");
    expect([form(), document.activeElement]).toEqual([null, button(TAKE)]);
  });

  it("says that it is gone, with why, and goes on at the new line", async () => {
    server.bottles.put(bottle, RACK);
    await begin({ reason: "given_away", note: "To a cousin" });
    await press("Take it out");
    expect([form(), status(), titles().at(-1)]).toEqual([null, "Taken out of your collection.", "Left Hall rack"]);
    expect(document.activeElement?.textContent).toContain("Taken out of your collectionReason: Given awayYour note: To a cousin");
    expect(facts()).toContain(GONE);
    // Nothing can be done with the bottle but putting it back.
    expect(["Open it", "Finish it", TAKE].map(button)).toEqual([undefined, undefined, undefined]);
    expect(button("Put it back: Taken out of your collection")).toBeDefined();
  });

  it("doesn't need the right to open and pour, and isn't there for an open bottle", async () => {
    server.accounts[0].canService = false;
    await begin();
    await press("Take it out");
    expect(facts()).toContain(GONE);
    await leave();
    server = pretendBottles();
    [bottle] = server.bottles.add(actorOf(ana), TINTO);
    await server.run(ana, { kind: "open", bottleId: bottle, expectedVersion: 0, preservation: "none" });
    await open();
    expect([button("Pour or throw away"), button(TAKE)]).toEqual([expect.anything(), undefined]);
  });

  it("says that it is gone also when the list can't be read after it", async () => {
    server.bottles.put(bottle, RACK);
    await begin();
    server.next = ["lost"];
    await press("Take it out");
    expect(facts()).toBe(`TintoCasa Verde, 2016Correct the vintage${GONE}Only you can see this.`);
    expect([button(TAKE), button("Open it"), status()]).toEqual([undefined, undefined, "Taken out of your collection."]);
  });
});

describe("when it doesn't go through", () => {
  it("keeps what was typed when the bottle changed, and goes by the newer one after that", async () => {
    await begin({ reason: "other", note: "Swapped it" });
    server.bottles.move(bottle, CELLAR);
    await comeBack();
    await press("Take it out");
    expect([alerts(), field("note").value]).toEqual([[CHANGED], "Swapped it"]);
    await press("Take it out");
    expect([form(), await outs()]).toEqual([null, [expect.objectContaining({ reason: "other", note: "Swapped it" })]]);
  });

  it("says nothing of an older refusal when it is begun again", async () => {
    await begin();
    server.nextSent = [fails("BOTTLES_CHANGED", 409)];
    await press("Take it out");
    await press("Cancel");
    await press(TAKE);
    expect([form() !== null, alerts()]).toEqual([true, []]);
  });

  const STAYS = {
    open: ["It isn’t sealed any more. Only a sealed bottle can be taken out.", { kind: "open", preservation: "none" }],
    out: ["It is no longer in your collection, so it can’t be taken out.", { kind: "take_out", reason: "lost", note: null }],
  } as const;
  it.each(["open", "out"] as const)("ends when the bottle can't leave any more (%s)", async (how) => {
    const [words, command] = STAYS[how];
    await begin();
    await server.run(ana, { ...command, bottleId: bottle, expectedVersion: 0 });
    button("Take it out")?.focus();
    await press("Take it out");
    expect([alerts(), document.activeElement?.textContent, button("Take it out"), button("Cancel")]).toEqual([[CHANGED, words], words, undefined, undefined]);
    // What was typed is of no use now, so nobody is asked about it.
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
    await press("Close");
    expect([form(), alerts(), button(TAKE), server.sent.length]).toEqual([null, [], undefined, 1]);
  });

  it("ends also when a return to the tab finds that out", async () => {
    await begin();
    await server.run(ana, { ...STAYS.out[1], bottleId: bottle, expectedVersion: 0 });
    await comeBack();
    expect([alerts(), button("Take it out"), document.querySelector("form")?.textContent?.includes("you can put it back")]).toEqual([[STAYS.out[0]], undefined, false]);
  });

  it("doesn't take its own taking out for somebody else's while the answer is on its way", async () => {
    await begin();
    const post = later();
    let answer: unknown;
    server.nextSent = [post.wait.then(() => Response.json(answer))];
    await press("Take it out");
    const saved = await server.bottles.as(ana).run(server.sent[0]);
    if (saved.ok) answer = saved.value;
    await comeBack();
    expect([facts()?.includes(GONE), alerts(), button("Take it out")?.disabled]).toEqual([true, [], true]);
    await post.go();
    expect([form(), alerts(), status()]).toEqual([null, [], "Taken out of your collection."]);
  });

  it("is done once after a lost answer, and does not believe every refusal then", async () => {
    await begin();
    server.nextSent = ["saved but lost"];
    await press("Take it out");
    expect([alerts(), field("reason").disabled, facts()?.includes(GONE)]).toEqual([[UNKNOWN], true, true]);
    server.nextSent = [fails("BOTTLES_SERVICE_OFF", 403)];
    await press("Send again");
    expect(alerts()).toEqual([UNKNOWN]);
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false);
    await press("Send again");
    expect([form(), status(), keys(), (await outs()).length]).toEqual([null, "This was already saved, so it wasn’t written again.", 1, 1]);
  });

  it.each([["BOTTLES_CHANGED", 409], ["BOTTLES_NOT_FOUND", 404]] as const)("believes %s after a lost answer, because the key was searched first", async (code, state) => {
    await begin();
    server.nextSent = ["lost", fails(code, state)];
    await press("Take it out");
    await press("Send again");
    expect([alerts(), field("reason").disabled]).toEqual([[BOTTLES_REFUSALS[code].message], false]);
  });

  it("says that it doesn't know when the form is closed", async () => {
    await begin();
    server.nextSent = ["lost"];
    await press("Take it out");
    await press("Close");
    expect([form(), status(), document.activeElement]).toEqual([null, "We don’t know if it was taken out. Look at the bottle and its history once they have loaded.", button(TAKE)]);
  });
});

it("leaves a note alone that was begun before the answer came", async () => {
  await begin();
  const post = later();
  server.nextSent = [post.wait];
  await press("Take it out");
  server.nextAccount = ["lost"];
  await comeBack();
  await press("Clear what I typed");
  await press("Try again");
  await press("Add what you know");
  await fill(VALID);
  await post.go();
  expect([status(), field("year").value, facts()?.includes(GONE)]).toEqual(["Taken out of your collection.", VALID.year, true]);
});

describe("putting it back", () => {
  beforeEach(async () => { await server.run(ana, { kind: "take_out", bottleId: bottle, expectedVersion: 0, reason: "mistake", note: null }); });

  it("asks if it is the same sealed bottle, and crosses out the line", async () => {
    server.accounts[0].canService = false;
    await open();
    await press("Put it back: ");
    expect(dialog()).toContain("Put it back?");
    expect(dialog()).toMatch(/Taken out of your collection, May 2[^.]*\. Put it back only if you have this same bottle, still sealed\. It goes back to Home, but into no slot\. The line stays in the history, crossed out\./);
    await press("Leave it out");
    expect([dialog(), server.sent, document.activeElement]).toEqual([null, [], lines()[1]]);
    await press("Put it back: ");
    await press("Yes, put it back");
    expect([status(), titles().slice(1), document.activeElement]).toEqual(["Put back in your collection. Both lines stay in the history.", ["Taken out of your collection", "Put back in your collection"], lines()[2]]);
    expect([lines()[1].dataset.over, lines()[1].textContent?.includes("This was undone later."), facts()?.includes(GONE), button("Put it back")]).toEqual(["true", true, false, undefined]);
    expect(button(TAKE)).toBeDefined();
  });

  it("says that it is back also when the list can't be read after it", async () => {
    await open();
    await press("Put it back: ");
    server.next = ["lost"];
    await press("Yes, put it back");
    // The list is behind, so its line isn't offered again.
    expect([facts()?.includes(GONE), button(TAKE) !== undefined, button("Put it back")]).toEqual([false, true, undefined]);
  });

  it("says that it doesn't know when the question is closed after a lost answer", async () => {
    await open();
    await press("Put it back: ");
    server.nextSent = ["saved but lost"];
    server.next = ["lost"];
    await press("Yes, put it back");
    expect(alerts()).toContain(UNKNOWN);
    await press("Close");
    expect([status(), facts()?.includes(GONE)]).toEqual(["We don’t know if it was put back. Look at the bottle once the list has loaded.", false]);
  });

  it("doesn't say that it is there when it was taken out again since", async () => {
    await open();
    await press("Put it back: ");
    server.nextSent = ["saved but lost"];
    await press("Yes, put it back");
    await server.run(ana, { kind: "take_out", bottleId: bottle, expectedVersion: 2, reason: "lost", note: null });
    await press("Send again");
    expect([dialog(), status(), facts()?.includes(GONE), titles().at(-1)]).toEqual([null, "Put back in your collection. Both lines stay in the history.", true, "Taken out of your collection"]);
  });

  it("isn't offered for a bottle that is gone in another way", async () => {
    await server.run(ana, { kind: "put_back", bottleId: bottle, expectedVersion: 1, undoesKey: (await outs())[0].operationKey, sameBottleHere: true });
    server.bottles.retire(bottle);
    await open();
    expect([facts()?.includes(GONE), button("Put it back"), button(TAKE)]).toEqual([true, undefined, undefined]);
  });
});
