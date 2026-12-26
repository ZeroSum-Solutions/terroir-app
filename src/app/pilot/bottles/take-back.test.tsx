import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mount } from "@/test/render";

import { BottleHistory } from "./bottle-history";
import { actorOf, alerts, ana, button, comeBack, dialog, fails, fill, GIFT, later, leave, lines, press, pretendBottles, rowsOf, settle, status, TINTO, VALID } from "./bottles-test-helpers";

const QUESTION = "Take this back?Received as a gift, May 2019. It stays in the history, crossed out, with the date. You can write a new line later.";
let server: ReturnType<typeof pretendBottles>;
let bottle: string;

beforeEach(async () => {
  server = pretendBottles();
  [bottle] = server.bottles.add(actorOf(ana), TINTO);
  await server.run(ana, { kind: "add_claim", bottleId: bottle, claim: GIFT });
  await mount(<BottleHistory bottleId={bottle} />);
  await settle();
  await act(async () => button("Take back: ")!.focus());
});
afterEach(leave);

const claims = () => rowsOf(server, bottle, "claim");
const isOver = () => lines()[0].dataset.over === "true";

describe("taking a line back", () => {
  it("asks first, and leaves it in the history", async () => {
    await press("Take back: ");
    expect(dialog()).toBe(`${QUESTION}Keep itTake it back`);
    await press("Keep it");
    expect([server.sent, dialog(), status(), document.activeElement]).toEqual([[], null, "", button("Take back: ")]);
    await press("Take back: ");
    const post = later();
    server.nextSent = [post.wait];
    await press("Take it back");
    expect(button("Take it back")?.disabled).toBe(true);
    await post.go();
    expect(await claims()).toMatchObject([{ said: GIFT, takenBackAt: expect.any(String) }]);
    expect([isOver(), dialog(), status(), button("Change"), button("Take back")]).toEqual([true, null, "You took it back. It stays in the history.", undefined, undefined]);
    expect(document.activeElement).toBe(lines()[0]);
  });

  it("closes after a refusal, and brings the reason into view", async () => {
    const [{ entryId }] = await claims();
    await server.run(ana, { kind: "correct_claim", bottleId: bottle, entryId, claim: { ...GIFT, words: "Phone" } });
    const seen = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    await press("Take back: ");
    await press("Take it back");
    expect([alerts(), status(), dialog()]).toEqual([["This note changed after you opened this page. Look at it again. Nothing was saved."], "", null]);
    expect([document.activeElement?.getAttribute("role"), seen.mock.contexts[0]]).toEqual(["alert", document.activeElement]);
    expect(lines()[0].textContent).toContain("Phone");
    await press("Take back: ");
    expect(alerts()).toEqual([]);
    await press("Take it back");
    expect([alerts(), isOver()]).toEqual([[], true]);
  });

  it("takes back only the words that the question was about, also after a return to the tab", async () => {
    const [{ entryId }] = await claims();
    await press("Take back: ");
    await server.run(ana, { kind: "correct_claim", bottleId: bottle, entryId, claim: { ...GIFT, words: "Phone" } });
    await comeBack();
    await press("Take it back");
    expect([alerts().length, isOver(), lines()[0].textContent?.includes("Phone")]).toEqual([1, false, true]);
  });

  it("stays open when nobody knows if it was done, and sends the same request again", async () => {
    server.nextSent = ["saved but lost", fails("oops", 429)];
    await press("Take back: ");
    await press("Take it back");
    expect(dialog()).toContain("we don’t know if this was saved");
    expect([document.activeElement?.getAttribute("role"), alerts().length]).toEqual(["alert", 1]);
    // A refusal that comes before the key is looked at says nothing about the first try.
    await press("Send again");
    expect([dialog()?.includes("we don’t know if this was saved"), alerts().length]).toEqual([true, 1]);
    await press("Send again");
    expect([dialog(), alerts(), status()]).toEqual([null, [], "You took it back. It stays in the history."]);
    expect([server.sent.length, new Set(server.sent.map(({ operationKey }) => operationKey)).size]).toEqual([3, 1]);
  });

  it("says where to look when the question is closed without an answer", async () => {
    server.nextSent = ["saved but lost"];
    await press("Take back: ");
    await press("Take it back");
    await press("Close");
    expect([dialog(), alerts(), status(), isOver()]).toEqual([null, [], "We don’t know if that was taken back. Look at the line once the list has loaded.", true]);
    await act(async () => { await new Promise((done) => setTimeout(done)); });
    expect(document.activeElement).toBe(lines()[0]);
  });

  it("names a line without a date too", async () => {
    await press("Add what you know");
    await fill({ ...VALID, year: "", month: "" });
    await press("Save");
    await press("Take back: Bought");
    expect(dialog()).toContain("Take this back?Bought, date not known. It stays in the history");
  });

  it("writes the same words again as a new line after they were taken back", async () => {
    const add = async () => { await press("Add what you know"); await fill(VALID); await press("Save"); };
    await add();
    await press("Take back: Bought");
    await press("Take it back");
    await add();
    expect((await claims()).filter(({ said }) => said.kind === "bought").map(({ takenBackAt }) => takenBackAt !== null)).toEqual([true, false]);
  });

  it("never leaves the words of one question beside those of the next", async () => {
    server.nextSent = [fails("BOTTLES_CLAIMS_FULL", 409)];
    await press("Take back: ");
    await press("Take it back");
    expect(alerts()).toHaveLength(1);
    await press("Add what you know");
    expect(alerts()).toEqual([]);
    await fill(VALID);
    await press("Save");
    expect([alerts(), status()]).toEqual([[], "What you said was saved."]);
    server.nextSent = [fails("BOTTLES_CLAIMS_FULL", 409)];
    await press("Change: ");
    await press("Save");
    expect([alerts().length, status()]).toEqual([1, ""]);
  });
});
