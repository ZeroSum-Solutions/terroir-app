import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BOTTLES_REFUSALS, type BottleVintage } from "@/domains/pilot/bottles/port";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { mount } from "@/test/render";

import { BottleHistory } from "./bottle-history";
import { actorOf, alerts, ana, button, comeBack, fails, field, fill, GIFT, later, leave, lines, press, pretendBottles, rowsOf, settle, status, TINTO, VALID } from "./bottles-test-helpers";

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
    // A field that is gone needs no checking.
    await press("Correct the vintage");
    await fill({ vintageKind: "year" });
    await press("Save");
    expect(alerts()).toEqual(["Nothing was sent. Check the fields marked above."]);
    await fill({ vintageKind: "unknown" });
    expect(alerts()).toEqual([]);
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

  it("counts the bottles as the receipt does", async () => {
    await begin();
    server.bottles.add(actorOf(ana), TINTO);
    await press("Save");
    expect(status()).toBe("Vintage corrected: 2015, for 3 bottles.");
  });

  it("is on screen, and is where the next one starts, also when the list can't be read after it", async () => {
    await begin();
    server.next = ["lost"];
    await press("Save");
    expect([wine(), alerts()]).toEqual(["Casa Verde, 2015", ["We couldn’t load this. Check the connection, then try again."]]);
    await press("Correct the vintage");
    expect(field("vintageYear").value).toBe("2015");
    await fill({ vintageYear: "2013" });
    server.next = ["lost"];
    await press("Save");
    expect(wine()).toBe("Casa Verde, 2013");
    await correct({ vintageKind: "year", vintageYear: 2013 }, 2012);
    await press("Try again");
    expect(wine()).toBe("Casa Verde, 2012");
  });

  it.each([["", "Casa Verde, 2015"], [", nor over a newer one", "Casa Verde, 2013"]])("is on screen also when the page was read before its answer came%s", async (isNewer, shown) => {
    await begin();
    const post = later();
    let answer: unknown;
    server.nextSent = [post.wait.then(() => (isNewer ? Response.json(answer) : null))];
    await press("Save");
    if (isNewer) {
      const saved = await server.bottles.as(ana).run(server.sent[0]);
      if (saved.ok) answer = saved.value;
      await correct({ vintageKind: "year", vintageYear: 2015 }, 2013);
    }
    await comeBack();
    server.next = ["lost"];
    await post.go();
    expect([form(), wine(), status()]).toEqual([null, shown, "Vintage corrected: 2015, for 2 bottles."]);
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

  it("says that there is a newer one when the older is chosen again, and then takes it", async () => {
    await begin({});
    await correct(FIRST, 2014);
    await comeBack();
    await press("Save");
    expect([wine(), document.getElementById(field("vintageYear").getAttribute("aria-describedby") ?? "")?.textContent, server.sent]).toEqual(["Casa Verde, 2014", BOTTLES_REFUSALS.BOTTLES_CHANGED.message, []]);
    await press("Save");
    expect([form(), wine()]).toEqual([null, "Casa Verde, 2016"]);
  });

  it("no longer says what was wrong with the fields once it is refused", async () => {
    await begin({ vintageYear: "15" });
    await press("Save");
    await fill({ vintageYear: "2015" });
    await correct(FIRST, 2014);
    await press("Save");
    expect(alerts()).toEqual([BOTTLES_REFUSALS.BOTTLES_CHANGED.message]);
    // The form has said it, so it isn't news once it is closed.
    await press("Cancel");
    expect(alerts()).toEqual([]);
  });

  it("does not take the answer to an older try for news", async () => {
    await begin();
    server.nextSent = ["saved but lost"];
    await press("Save");
    await correct({ vintageKind: "year", vintageYear: 2015 }, 2014);
    await comeBack();
    server.next = ["lost"];
    await press("Send again");
    expect([status(), wine()]).toEqual(["This was already saved, so it wasn’t written again.", "Casa Verde, 2014"]);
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

  const REFUSALS = [
    ["Correct the vintage", { vintageYear: "2015" }, "BOTTLES_CHANGED", "Your earlier correction of the vintage wasn’t saved.", "Save"], ["Add what you know", VALID, "BOTTLES_CLAIMS_FULL", "What you said earlier wasn’t saved.", "Save"],
    ["Take it out of your collection", { reason: "sold" }, "BOTTLES_CHANGED", "Your earlier request to take it out wasn’t saved.", "Take it out"],
  ] as const;
  it.each(REFUSALS)("still says that it was refused when the form was cleared before that (%s)", async (name, values, code, what, send) => {
    await open();
    await press(name);
    await fill(values);
    const post = later();
    server.nextSent = [post.wait.then(() => fails(code, 409))];
    await press(send);
    server.nextAccount = ["lost"];
    await comeBack();
    await press("Clear what I typed");
    await press("Try again");
    expect([form(), alerts()]).toEqual([null, []]);
    await post.go();
    expect([form(), alerts()]).toEqual([null, [`${what} ${BOTTLES_REFUSALS[code].message}`]]);
    await press(name);
    expect(alerts()).toEqual([]);
  });

  it.each(REFUSALS)("says it also when the refusal came while the page was hidden (%s)", async (name, values, code, what, send) => {
    await open();
    await press(name);
    await fill(values);
    const post = later();
    server.nextSent = [post.wait.then(() => fails(code, 409))];
    await press(send);
    server.nextAccount = ["lost"];
    await comeBack();
    await post.go();
    await press("Clear what I typed");
    await press("Try again");
    expect([form(), alerts()]).toEqual([null, [`${what} ${BOTTLES_REFUSALS[code].message}`]]);
  });

  it("says of an older form that it was refused while a newer one is open, and after that", async () => {
    const [[name, values, code, what], [newer]] = REFUSALS;
    await open();
    await press(name);
    await fill(values);
    const post = later();
    server.nextSent = [post.wait.then(() => fails(code, 409))];
    await press("Save");
    server.nextAccount = ["lost"];
    await comeBack();
    await press("Clear what I typed");
    await press("Try again");
    await press(newer);
    await post.go();
    expect([form() !== null, alerts()]).toEqual([true, [`${what} ${BOTTLES_REFUSALS[code].message}`]]);
    await press("Cancel");
    expect([form(), alerts()]).toEqual([null, [`${what} ${BOTTLES_REFUSALS[code].message}`]]);
  });

  it("isn't said by the form of another line, nor lost when that one is closed", async () => {
    for (const year of ["2018", "2019"]) await server.run(ana, { kind: "add_claim", bottleId: bottle, claim: { ...GIFT, when: year } });
    await open();
    await press("Change: Received as a gift, 2018");
    await fill({ words: "From my cousin" });
    const post = later();
    server.nextSent = [post.wait.then(() => fails("BOTTLES_CLAIM_CHANGED", 409))];
    await press("Save");
    server.nextAccount = ["lost"];
    await comeBack();
    await press("Clear what I typed");
    await press("Try again");
    await press("Change: Received as a gift, 2019");
    await post.go();
    const refused = [`What you said earlier wasn’t saved. ${BOTTLES_REFUSALS.BOTTLES_CLAIM_CHANGED.message}`];
    expect([alerts(), form()?.querySelector('[role="alert"]')]).toEqual([refused, null]);
    // Its own refusal it says itself.
    await fill({ words: "From my aunt" });
    server.nextSent = [fails("BOTTLES_CLAIMS_FULL", 409)];
    await press("Save");
    expect([alerts().length, form()?.querySelector('[role="alert"]')?.textContent]).toEqual([2, BOTTLES_REFUSALS.BOTTLES_CLAIMS_FULL.message]);
    await press("Cancel");
    expect([form(), alerts()]).toEqual([null, refused]);
    await press("Change: Received as a gift, 2019");
    expect(alerts()).toEqual([]);
  });

  it("stays open with what was typed when the answer to an older form comes, and so does that one", async () => {
    const forms = [["Correct the vintage", { vintageYear: "2015" }, "Vintage corrected: 2015, for 2 bottles."], ["Add what you know", VALID, "What you said was saved."]] as const;
    await open();
    for (const [older, newer] of [[forms[0], forms[1]], [forms[1], forms[0]]]) {
      await press(older[0]);
      await fill(older[1]);
      const post = later();
      server.nextSent = [post.wait];
      await press("Save");
      server.nextAccount = ["lost"];
      await comeBack();
      await press("Clear what I typed");
      await press("Try again");
      await press(newer[0]);
      await fill(newer[1]);
      const now = document.activeElement;
      await post.go();
      const [[name, value]] = Object.entries(newer[1]);
      expect([status(), field(name).value, document.activeElement]).toEqual([older[2], value, now]);
      await press("Cancel");
    }
  });
});
