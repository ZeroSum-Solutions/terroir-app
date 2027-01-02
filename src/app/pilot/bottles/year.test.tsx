import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BOTTLES_REFUSALS } from "@/domains/pilot/bottles/port";
import { mount } from "@/test/render";

import { BottleHistory } from "./bottle-history";
import { actorOf, alerts, ana, button, comeBack, fails, field, fill, leave, lines, press, pretendBottles, rowsOf, settle, status, text, TINTO } from "./bottles-test-helpers";

const CORRECT = "Correct the vintage";
const MARKET = (which: string) => `The history keeps what it was. If you have listed ${which} in Market, look at that listing afterwards: it can change too, and offers that wait for your answer are then closed.`;
let server: ReturnType<typeof pretendBottles>;
let bottle: string, twin: string;

beforeEach(() => {
  server = pretendBottles();
  [bottle, twin] = server.bottles.add(actorOf(ana), { ...TINTO, count: 2 });
});
afterEach(leave);

const open = async (id = bottle) => { await mount(<BottleHistory bottleId={id} />); await settle(); };
const begin = async (values: Record<string, string> = { vintageYear: "2015" }) => { await open(); await press(CORRECT); await fill(values); };
const form = () => document.querySelector("form");
const vintage = () => document.querySelector("header p")?.textContent;
const keys = () => new Set(server.sent.map(({ operationKey }) => operationKey)).size;
const note = () => document.getElementById(document.querySelector('form [type="submit"]')?.getAttribute("aria-describedby") ?? "")?.textContent;
const problemOf = (name: string) => document.getElementById(field(name).getAttribute("aria-describedby") ?? "")?.textContent;
const years = (id = bottle) => rowsOf(server, id, "year");

describe("correcting the vintage", () => {
  it("starts from what it is now, and says how far it reaches before anything is sent", async () => {
    await open();
    await press(CORRECT);
    expect(document.activeElement?.textContent).toBe(CORRECT);
    expect([...document.querySelectorAll("form label")].map((label) => [label.firstChild?.textContent, label.querySelector<HTMLInputElement>("[name]")?.value])).toEqual([["The vintage", "year"], ["Year", "2016"]]);
    expect([...field("vintageKind").querySelectorAll("option")].map((one) => one.textContent)).toEqual(["Choose", "A year", "No vintage (NV)", "Not known"]);
    expect(note()).toBe(`This goes for all 2 bottles that you added as this wine, also those that are finished or have left. ${MARKET("one of them")}`);
    await press("Save");
    expect([server.sent, document.activeElement, problemOf("vintageYear"), alerts()]).toEqual([[], field("vintageYear"), "This is what it was when you began. Change it, or cancel.", ["Nothing was sent. Check the fields marked above."]]);
    // The year goes with its problem.
    await fill({ vintageKind: "non_vintage" });
    expect([field("vintageYear"), alerts()]).toEqual([null, []]);
    await press("Cancel");
    expect([form(), document.activeElement, server.sent]).toEqual([null, button(CORRECT), []]);
  });

  it("is saved for every bottle of the wine, and the page goes on at the new line with the new vintage", async () => {
    await begin();
    await press("Save");
    expect(server.sent.map(({ command }) => command)).toEqual([{ kind: "correct_year", bottleId: bottle, vintageKind: "year", vintageYear: 2015, seen: { vintageKind: "year", vintageYear: 2016 } }]);
    expect([form(), status(), vintage()]).toEqual([null, "Vintage corrected: 2015, for 2 bottles.", "Casa Verde, 2015"]);
    expect([document.activeElement, document.activeElement?.textContent]).toEqual([lines().at(-1), expect.stringContaining("Vintage corrected: 2015Before: 2016.")]);
    expect((await years(twin)).map(({ after }) => after.vintageYear)).toEqual([2015]);
    // The next one begins with the corrected year.
    await press(CORRECT);
    expect(field("vintageYear").value).toBe("2015");
    await fill({ vintageKind: "unknown" });
    await press("Save");
    expect([status(), vintage(), (await years()).length]).toEqual(["Vintage corrected: not known, for 2 bottles.", "Casa Verde, Vintage unknown", 2]);
    await press(CORRECT);
    expect([field("vintageKind").value, field("vintageYear")]).toEqual(["", null]);
  });

  it("is there for a bottle that is open, finished or gone, without the right to open and pour", async () => {
    [bottle] = server.bottles.add(actorOf(ana), { ...TINTO, wine: { ...TINTO.wine, wineName: "Blanco" } });
    await server.run(ana, { kind: "open", bottleId: bottle, expectedVersion: 0, preservation: "none" });
    server.accounts[0].canService = false;
    await begin({ vintageYear: "2014" });
    expect(note()).toBe(`This is the only bottle that you added as this wine. ${MARKET("it")}`);
    await press("Save");
    expect([status(), vintage()]).toEqual(["Vintage corrected: 2014.", "Casa Verde, 2014"]);
    server.bottles.retire(bottle);
    await comeBack();
    expect(button(CORRECT)?.dataset.tone).toBe("secondary");
    await press(CORRECT);
    await fill({ vintageKind: "non_vintage" });
    await press("Save");
    expect([status(), vintage(), text().includes("No longer in your collection.")]).toEqual(["Vintage corrected: no vintage.", "Casa Verde, NV", true]);
  });

  it("is refused when another year stands by now, and works once that one was seen", async () => {
    await begin();
    await server.run(ana, { kind: "correct_year", bottleId: twin, vintageKind: "year", vintageYear: 2012, seen: { vintageKind: "year", vintageYear: 2016 } });
    await press("Save");
    expect([form(), alerts(), vintage(), (await years()).length]).toEqual([null, [BOTTLES_REFUSALS.BOTTLES_CHANGED.message], "Casa Verde, 2012", 1]);
    await press(CORRECT);
    await fill({ vintageYear: "2015" });
    await press("Save");
    expect([alerts(), vintage(), (await years()).length]).toEqual([[], "Casa Verde, 2015", 2]);
  });

  it("shows the saved vintage also when the page can't be read after it, and begins the next one with it", async () => {
    await begin();
    server.next = ["lost"];
    await press("Save");
    expect([status(), vintage(), button("Try again") !== undefined]).toEqual(["Vintage corrected: 2015, for 2 bottles.", "Casa Verde, 2015", true]);
    await press(CORRECT);
    expect(field("vintageYear").value).toBe("2015");
    await press("Cancel");
    // What a later read says stands, also when it is another year.
    await server.run(ana, { kind: "correct_year", bottleId: twin, vintageKind: "year", vintageYear: 2011, seen: { vintageKind: "year", vintageYear: 2015 } });
    await press("Try again");
    expect(vintage()).toBe("Casa Verde, 2011");
  });

  it("is done once after a lost answer, and an old answer doesn't hide what stands now", async () => {
    await begin();
    server.nextSent = ["saved but lost"];
    await press("Save");
    expect([field("vintageYear").disabled, button("Send again") !== undefined]).toEqual([true, true]);
    await server.run(ana, { kind: "correct_year", bottleId: twin, vintageKind: "year", vintageYear: 2013, seen: { vintageKind: "year", vintageYear: 2015 } });
    await comeBack();
    server.next = ["lost"];
    await press("Send again");
    expect([form(), status(), keys(), (await years()).length, vintage()]).toEqual([null, "This was already saved, so it wasn’t written again.", 1, 2, "Casa Verde, 2013"]);
  });

  it("doesn't lay a late answer over the newer year that the page has read by then", async () => {
    await begin();
    let arrive: (answer: Response) => void = () => {};
    server.nextSent = [new Promise((done) => { arrive = done; })];
    await press("Save");
    const saved = await server.bottles.as(ana).run(server.sent[0]);
    await server.run(ana, { kind: "correct_year", bottleId: twin, vintageKind: "year", vintageYear: 2013, seen: { vintageKind: "year", vintageYear: 2015 } });
    await comeBack();
    expect([form() !== null, vintage()]).toEqual([true, "Casa Verde, 2013"]);
    server.next = ["lost"];
    arrive(Response.json(saved.ok && saved.value));
    await settle();
    expect([form(), status(), vintage()]).toEqual([null, "Vintage corrected: 2015, for 2 bottles.", "Casa Verde, 2013"]);
    await press(CORRECT);
    expect(field("vintageYear").value).toBe("2013");
  });

  it("knows after a refusal of the date that an earlier try wasn't saved either", async () => {
    await begin();
    server.nextSent = ["lost", fails("BOTTLES_DATE_AHEAD", 422)];
    await press("Save");
    await press("Send again");
    expect([form(), alerts()]).toEqual([null, [BOTTLES_REFUSALS.BOTTLES_DATE_AHEAD.message]]);
  });
});
