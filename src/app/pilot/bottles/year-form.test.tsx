import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BOTTLES_REFUSALS, type BottleVintage } from "@/domains/pilot/bottles/port";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { mount } from "@/test/render";

import { BottleHistory } from "./bottle-history";
import { actorOf, alerts, ana, button, comeBack, fails, field, fill, later, leave, lines, press, pretendBottles, rowsOf, settle, status, TINTO } from "./bottles-test-helpers";

const DOUBT = "We don’t know if the vintage was corrected. Look at it once this page has loaded again.";
const UNKNOWN = "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice.";
const FIRST = { vintageKind: "year", vintageYear: 2016 } as const;
let server: ReturnType<typeof pretendBottles>;
let bottle: string, other: string;

beforeEach(() => {
  server = pretendBottles();
  [bottle, other] = server.bottles.add(actorOf(ana), { ...TINTO, count: 2 });
});
afterEach(leave);

const open = async (id = bottle) => { await mount(<BottleHistory bottleId={id} />); await settle(); };
const begin = async (values: Record<string, string> = { vintageYear: "2015" }) => { await open(); await press("Correct the vintage"); await fill(values); };
const form = () => document.querySelector("form");
const wine = () => document.querySelector("h1 + p")?.textContent;
const keys = () => new Set(server.sent.map(({ operationKey }) => operationKey)).size;
const years = (id = bottle) => rowsOf(server, id, "year");
const correct = (seen: BottleVintage, vintageYear: number) => server.run(ana, { kind: "correct_year", bottleId: other, vintageKind: "year", vintageYear, seen });

describe("correcting the vintage", () => {
  it("starts from what it says now, says how many bottles it is for, and stands alone", async () => {
    await open();
    await press("Correct the vintage");
    expect(document.activeElement?.textContent).toBe("Correct the vintage");
    expect(document.getElementById(form()?.getAttribute("aria-labelledby") ?? "")).toBe(document.activeElement);
    expect([field("vintageKind").value, field("vintageYear").value]).toEqual(["year", "2016"]);
    expect([...field("vintageKind").querySelectorAll("option")].map((one) => [one.value, one.textContent])).toEqual([["", "Choose"], ["year", "A year"], ["non_vintage", "No year (NV)"], ["unknown", "Not known"]]);
    const note = document.getElementById(button("Save")?.getAttribute("aria-describedby") ?? "");
    expect(note?.textContent).toBe("This goes for all 2 bottles that you added as this wine, also those that are finished or gone. What it says now stays in the history.");
    // One thing at a time, and one red button.
    expect([button("Correct the vintage"), button("Add what you know"), document.querySelectorAll('[data-tone="primary"]').length]).toEqual([undefined, undefined, 1]);
    await press("Cancel");
    expect([form(), document.activeElement, server.sent]).toEqual([null, button("Correct the vintage"), []]);
  });

  it("asks for a year only when there is one, and fills in nothing when nobody knew it", async () => {
    [bottle] = server.bottles.add(actorOf(ana), { ...TINTO, wine: { ...TINTO.wine, vintageKind: "unknown", vintageYear: null } });
    await open();
    await press("Correct the vintage");
    expect(form()?.textContent).toContain("This is the only bottle that you added as this wine.");
    expect([field("vintageKind").value, field("vintageYear")]).toEqual(["", null]);
    await press("Save");
    expect([alerts(), document.activeElement, field("vintageKind").getAttribute("aria-invalid"), server.sent]).toEqual([["Nothing was sent. Check the fields marked above."], field("vintageKind"), "true", []]);
    expect(document.getElementById(field("vintageKind").getAttribute("aria-describedby") ?? "")?.textContent).toBe("Choose one.");
    await fill({ vintageKind: "year" });
    expect([field("vintageYear").value, field("vintageYear").getAttribute("inputmode")]).toEqual(["", "numeric"]);
    await press("Save");
    expect([document.activeElement, field("vintageKind").getAttribute("aria-invalid"), field("vintageYear").getAttribute("aria-invalid")]).toEqual([field("vintageYear"), null, "true"]);
    await fill({ vintageKind: "non_vintage" });
    await press("Save");
    expect([wine(), status()]).toEqual(["Casa Verde, NV", "Vintage corrected: no vintage."]);
  });

  it("goes for every bottle of the wine, and goes on at the new line", async () => {
    await begin();
    await press("Save");
    expect([form(), wine(), status()]).toEqual([null, "Casa Verde, 2015", "Vintage corrected: 2015, for 2 bottles."]);
    expect(document.activeElement).toBe(lines()[1]);
    expect(lines()[1].textContent).toContain("Vintage corrected: 2015Before: 2016.");
    expect(await years(other)).toEqual(await years());
    expect(await years()).toMatchObject([{ before: FIRST, after: { vintageKind: "year", vintageYear: 2015 } }]);
  });

  it("is still possible on a bottle that is gone", async () => {
    server.bottles.retire(bottle);
    await begin();
    await press("Save");
    expect(wine()).toBe("Casa Verde, 2015");
  });
});

describe("when it doesn't go through", () => {
  it("says when another one was first, keeps what was typed, and replaces the newer vintage only after that", async () => {
    await begin();
    await correct(FIRST, 2014);
    // Also when the page shows the newer one already: the person began with the older.
    await comeBack();
    (document.activeElement as HTMLElement).blur();
    await press("Save");
    expect([alerts(), field("vintageYear").value, wine()]).toEqual([[BOTTLES_REFUSALS.BOTTLES_CHANGED.message], "2015", "Casa Verde, 2014"]);
    expect(document.activeElement).toBe(button("Save"));
    await press("Save");
    expect([wine(), (await years()).map(({ before }) => before.vintageYear)]).toEqual(["Casa Verde, 2015", [2016, 2014]]);
  });

  it("sends the same request again after a lost answer, once", async () => {
    await begin();
    server.nextSent = ["saved but lost"];
    await press("Save");
    expect([alerts(), field("vintageYear").disabled, button("Save"), wine()]).toEqual([[UNKNOWN], true, undefined, "Casa Verde, 2015"]);
    await press("Send again");
    expect([form(), status(), keys(), (await years()).length]).toEqual([null, "This was already saved, so it wasn’t written again.", 1, 1]);
  });

  it("believes a refusal that comes after the search for the key, and no other", async () => {
    await begin();
    server.nextSent = ["lost"];
    await press("Save");
    server.nextSent = [fails("SETUP_ACTOR_DISABLED", 403)];
    await press("Send again");
    expect(alerts()).toEqual([UNKNOWN]);
    await correct(FIRST, 2014);
    await press("Send again");
    expect([alerts(), field("vintageYear").disabled]).toEqual([[BOTTLES_REFUSALS.BOTTLES_CHANGED.message], false]);
  });

  it("says that it doesn't know when the form is closed, and reads the page again", async () => {
    await begin();
    server.nextSent = ["saved but lost"];
    server.next = ["lost"];
    await press("Save");
    expect(wine()).toBe("Casa Verde, 2016");
    await press("Close");
    expect([form(), status(), wine(), document.activeElement]).toEqual([null, DOUBT, "Casa Verde, 2015", button("Correct the vintage")]);
    await press("Add what you know");
    expect(status()).toBe("");
  });

  it("keeps the person here while something is typed or on its way", async () => {
    await begin();
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false);
    const post = later();
    server.nextSent = [post.wait];
    await press("Save");
    expect([button("Save")?.disabled, button("Cancel")?.disabled, field("vintageYear").disabled]).toEqual([true, true, true]);
    await post.go();
    expect([form(), requestWorkspaceNavigation("/pilot/collection")]).toEqual([null, true]);
  });

  it("can be cleared while nobody knows who is here, and the answer still comes", async () => {
    await begin();
    const post = later();
    server.nextSent = [post.wait.then(() => { throw new TypeError("Failed to fetch"); })];
    await press("Save");
    server.nextAccount = ["lost"];
    await comeBack();
    await press("Clear what I typed");
    await press("Try again");
    await press("Correct the vintage");
    await post.go();
    // The form is a new one, so there is nothing to send again in it.
    expect([alerts(), field("vintageYear").value, field("vintageYear").disabled]).toEqual([[DOUBT], "2016", false]);
  });
});
