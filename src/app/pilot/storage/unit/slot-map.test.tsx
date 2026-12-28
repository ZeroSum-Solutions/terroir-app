import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORAGE_REFUSALS } from "@/domains/pilot/storage/port";
import { cleanup, click, mount } from "@/test/render";
import { alerts, button, field, fill, plainRow, settle } from "../storage-test-helpers";
import { at, comeBack, inSheet, opening, press, pressNamed, pressSlot, RED, sheet, status, testRack, WHITE } from "./slot-map-test-helpers";
import { UnitDetail } from "./unit-detail";

const page = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/storage/unit", useRouter: () => ({}), useSearchParams: () => new URLSearchParams(page.query) }));

let rack: Awaited<ReturnType<typeof testRack>>;
beforeEach(async () => {
  rack = await testRack();
  page.query = rack.query;
});
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});
/** The line of one wine in the sheet. */
const lineOf = (words: string) => [...sheet()!.querySelectorAll("li")].find((one) => one.querySelector("p")!.textContent === words);
async function open() {
  const shown = await mount(<UnitDetail />);
  await settle();
  return shown;
}

describe("what is in the slots", () => {
  it("says it in words on each opening, and shows it", async () => {
    const { red, white, put } = rack;
    await put(red[0], at(1, 2));
    await put(white[0], at(2, 1, 2));
    await put(red[1], at(3, 1, null));
    await put(white[1], at(3, 1, null));
    await open();
    expect(["1/1", "1/2", "2/1", "3/1"].map((one) => [opening(one).getAttribute("aria-label"), opening(one).textContent, opening(one).dataset.look])).toEqual([
      ["Row 1, column 1: empty", "", "empty"], [`Row 1, column 2: ${RED}`, "", "full"],
      [`Row 2, column 1: 1 of 2 bottles. ${WHITE}`, "1/2", "part"], [`Row 3, column 1: 2 of 3 bottles. ${RED}; ${WHITE}`, "2", "part"],
    ]);
  });
});

describe("putting bottles in", () => {
  it("puts one in the opening that was pressed", async () => {
    await open();
    await pressSlot("1/3");
    expect(document.activeElement?.textContent).toBe("Row 1, column 3");
    expect(inSheet()).toEqual([RED, "3 without a slot", WHITE, "2 without a slot"]);
    expect(status()).toContain("5 bottles of 2 wines without a slot in Test kitchen.");
    await pressNamed(`Put 1 here: ${WHITE}`);
    expect((await rack.saved()).map(([, slot]) => slot)).toEqual([at(1, 3)]);
    expect(rack.white).toContain((await rack.saved())[0][0]);
    expect(sheet()).toBeNull();
    expect(status()).toEqual([`${WHITE} is now in Row 1, column 3.`]);
    expect(opening("1/3").dataset.look).toBe("full");
    expect(document.activeElement).toBe(opening("1/3"));
  });

  it("puts more in the next free slots, and can undo that", async () => {
    await rack.put(rack.white[0], at(1, 4));
    await open();
    await pressSlot("1/3");
    await fill({ "How many": "3" });
    await pressNamed(`Put 3 here: ${RED}`);
    expect((await rack.saved()).filter(([id]) => rack.red.includes(id)).map(([, slot]) => slot)).toEqual([at(1, 3), at(2, 1, 1), at(2, 1, 2)]);
    expect(status()).toEqual([`3 bottles of ${RED} have a slot now, from Row 1, column 3 to Row 2, column 1.`]);
    await press("Undo");
    expect(await rack.saved()).toEqual([[rack.white[0], at(1, 4)]]);
    expect(status()).toEqual(["It is as it was before."]);
    expect(document.activeElement).toBe(opening("1/3"));
  });

  it("names one opening when they all go in the same pile", async () => {
    await open();
    await pressSlot("3/1");
    await fill({ "How many": "3" });
    await pressNamed(`Put 3 here: ${RED}`);
    expect(status()).toEqual([`3 bottles of ${RED} are now in Row 3, column 1.`]);
  });

  it("asks for a number that fits, and never puts in more than there are", async () => {
    await open();
    await pressSlot("2/1");
    await fill({ "How many": "8" });
    expect(document.getElementById(field("How many").getAttribute("aria-describedby")!)!.textContent).toBe("Use a whole number from 1 to 7.");
    expect(status()).toContain("Use a whole number from 1 to 7.");
    expect(button("Put 1 here").disabled).toBe(true);
    await fill({ "How many": "7" });
    expect(button("Put 2 here").getAttribute("aria-label")).toBe(`Put 2 here: ${WHITE}`);
  });

  it("searches the bottles without a slot", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
      await mount(<UnitDetail />);
      await wait(50);
      await click(opening("1/1"));
      await wait(50);
      await fill({ "Search the bottles without a slot in Test kitchen": "whi" });
      await wait(300);
      expect(inSheet()).toEqual([WHITE, "2 without a slot"]);
      expect(status()).toContain("2 matching bottles of 1 wine without a slot in Test kitchen.");
      await fill({ "Search the bottles without a slot in Test kitchen": "nothing like it" });
      await wait(300);
      expect(sheet()!.textContent).toContain("No bottle without a slot in Test kitchen matches that.");
    } finally { vi.useRealTimers(); }
  });

  it("shows more than one page", async () => {
    await rack.server.world.addBottles(rack.server.cellar, rack.kitchen, rack.wine("Amber"), 60);
    await open();
    await pressSlot("1/1");
    expect(inSheet()).toContain("50 or more without a slot");
    expect(status()).toContain("The first 50 bottles without a slot in Test kitchen.");
    button("Show more").focus();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    await press("Show more");
    // The new wines are at the end of the list, where the person is.
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
    focus.mockRestore();
    expect(inSheet()).toEqual(["Test producer, Amber 2019", "60 without a slot", RED, "3 without a slot", WHITE, "2 without a slot"]);
    expect(status()).toContain("65 bottles of 3 wines without a slot in Test kitchen.");
    expect(document.activeElement).toBe(lineOf(RED));
  });

  it("goes to the first new wine also when there is more to show, and to the last one when a page only adds to it", async () => {
    await rack.server.world.addBottles(rack.server.cellar, rack.kitchen, rack.wine("Amber"), 50);
    await rack.server.world.addBottles(rack.server.cellar, rack.kitchen, rack.wine("Blue"), 110);
    await open();
    await pressSlot("1/1");
    button("Show more").focus();
    await press("Show more");
    expect(document.activeElement).toBe(lineOf("Test producer, Blue 2019"));
    button("Show more").focus();
    await press("Show more");
    expect(document.activeElement).toBe(lineOf("Test producer, Blue 2019"));
    button("Show more").focus();
    await press("Show more");
    expect(document.activeElement).toBe(lineOf(RED));
  });

  it("shows no bottle any more once the answer for the next page is a clear no, and starts again at the first page", async () => {
    await rack.server.world.addBottles(rack.server.cellar, rack.kitchen, rack.wine("Amber"), 60);
    await open();
    await pressSlot("1/1");
    rack.server.nextRead = [Response.json({ code: "STORAGE_NOT_FOUND", message: "Gone" }, { status: 404 })];
    button("Show more").focus();
    await press("Show more");
    expect([inSheet(), document.activeElement?.getAttribute("role")]).toEqual([[], "alert"]);
    await press("Try again");
    expect(inSheet()).toEqual(["Test producer, Amber 2019", "50 or more without a slot"]);
    expect(rack.server.reads.at(-1)).not.toHaveProperty("after");
  });

  it("says that a pile takes them all", async () => {
    await open();
    await pressSlot("3/1");
    await fill({ "How many": "3" });
    expect(status()).toContain("They all go in Row 3, column 1.");
  });

  it("says how many go in a pile when the rest goes on to the next opening", async () => {
    await rack.change([...rack.rows.map((row, index) => ({ ...row, from: index + 1 })), { ...plainRow, from: null }]);
    await open();
    await pressSlot("3/1");
    await fill({ "How many": "4" });
    expect(status()).toContain("They go in this order: 3 in Row 3, column 1; 1 in Row 4, column 1.");
  });

  it("counts a bottle once that comes on both pages, because its year was corrected between them", async () => {
    await rack.server.world.addBottles(rack.server.cellar, rack.kitchen, rack.wine("Amber"), 48);
    await open();
    await pressSlot("1/1");
    const read = await rack.server.world.reader(rack.server.cellar.accountId).read({ view: "loose", tenantId: rack.server.cellar.tenantId, id: rack.unitId });
    if (!read.ok) throw new Error(read.refusal);
    const { rows } = read.value;
    expect(rows.at(-1)!.bottle.wineName).toBe("Red");
    const body = { rows: [{ ...rows.at(-1)!, bottle: { ...rows.at(-1)!.bottle, vintageYear: 2020 } }], next: null };
    rack.server.nextRead = [Response.json({ version: 1, ...rack.server.cellar, view: "loose", body })];
    await press("Show more");
    expect(inSheet()).toEqual(["Test producer, Amber 2019", "48 without a slot", "Test producer, Red 2020", "2 without a slot"]);
  });

  it("says when there is no bottle to put there", async () => {
    for (const [index, bottleId] of [...rack.red, ...rack.white].entries()) await rack.put(bottleId, index < 3 ? at(3, 1, null) : at(1, index - 2));
    const shown = await open();
    expect(shown.textContent).toContain("No sealed bottle in Test kitchen is waiting for a slot.");
    await pressSlot("1/4");
    // Where the answer was awaited, so that a screen reader says it.
    expect(status()).toContain("There is no bottle to put here. Add one, or record that you moved one to Test kitchen, in your collection.");
    expect(sheet()!.querySelectorAll("input, select")).toHaveLength(0);
  });
});

describe("moving and taking out", () => {
  it("moves a bottle to the next press, and marks where it is until then", async () => {
    await rack.put(rack.red[0], at(1, 1));
    const shown = await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    expect(sheet()).toBeNull();
    expect(status()).toEqual([`Moving ${RED}. Press where it goes.`]);
    expect(shown.textContent).toContain("In a slot for one bottle, two bottles change places.");
    expect(opening("1/1").dataset.lit).toBe("true");
    await pressSlot("1/4");
    expect(await rack.saved()).toEqual([[rack.red[0], at(1, 4)]]);
    expect(status()).toEqual([`${RED} is now in Row 1, column 4.`]);
    await press("Undo");
    expect(await rack.saved()).toEqual([[rack.red[0], at(1, 1)]]);
    expect(document.activeElement).toBe(opening("1/1"));
  });

  it("puts nothing in the slot under the button when Move is pressed twice", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    rack.server.sent = [];
    const tap = (target: Element, detail: number) => act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail })); });
    const start = performance.now() + 10_000;
    const now = vi.spyOn(performance, "now").mockReturnValue(start);
    await tap(document.querySelector(`button[aria-label="Move ${RED}"]`)!, 1);
    now.mockReturnValue(start + 300);
    await tap(opening("1/3"), 2);
    expect([sheet(), rack.server.sent]).toEqual([null, []]);
    now.mockReturnValue(start + 500);
    await tap(opening("1/3"), 1);
    now.mockRestore();
    await settle();
    expect(await rack.saved()).toEqual([[rack.red[0], at(1, 3)]]);
  });

  it("opens nothing beside the slots either when Close is pressed twice, for a moment and only for a finger", async () => {
    page.query = rack.query;
    const shown = await mount(<><UnitDetail /><a href="#collection">Collection</a></>);
    await settle();
    await pressSlot("1/1");
    const link = [...shown.querySelectorAll("a")].find((one) => one.textContent === "Collection")!;
    /** Whether a press goes through. */
    const tap = async (target: Element, detail: number) => {
      const event = new MouseEvent("click", { bubbles: true, cancelable: true, detail });
      await act(async () => { target.dispatchEvent(event); });
      return !event.defaultPrevented;
    };
    // Later than in the test before, whose guard can still be there.
    const start = performance.now() + 20_000;
    const now = vi.spyOn(performance, "now").mockReturnValue(start);
    await tap(button("Close"), 1);
    now.mockReturnValue(start + 300);
    expect([sheet(), await tap(link, 2), await tap(link, 0)]).toEqual([null, false, true]);
    now.mockReturnValue(start + 500);
    expect(await tap(link, 1)).toBe(true);
    now.mockRestore();
  });

  it("keeps the words short when two wines would read the same in them", async () => {
    const [first, second] = ["Upper Hill", "Lower Hill"].map((hill) => `${hill} Cabernet Sauvignon Reserve`);
    const [one] = await rack.server.world.addBottles(rack.server.cellar, rack.kitchen, { ...rack.wine(first), producerName: "Example Family Vineyards" }, 1);
    const [two] = await rack.server.world.addBottles(rack.server.cellar, rack.kitchen, { ...rack.wine(second), producerName: "Example Family Vineyards" }, 1);
    await rack.put(one, at(1, 1));
    await rack.put(two, at(1, 2));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move Example Family Vineyards, ${first} 2019`);
    await pressSlot("1/2");
    expect(status()).toEqual(["The two bottles changed places."]);
  });

  it("lets two bottles change places", async () => {
    await rack.put(rack.red[0], at(3, 1, null));
    await rack.put(rack.white[0], at(1, 1));
    await open();
    await pressSlot("3/1");
    await pressNamed(`Move one: ${RED}`);
    await pressSlot("1/1");
    expect(new Map(await rack.saved())).toEqual(new Map([[rack.red[0], at(1, 1)], [rack.white[0], at(3, 1, null)]]));
    expect(status()).toEqual([`${RED} is now in Row 1, column 1, and ${WHITE} in Row 3, column 1.`]);
  });

  it("puts nothing in a pile that is full, and goes on moving", async () => {
    for (const bottleId of rack.red) await rack.put(bottleId, at(3, 1, null));
    await rack.put(rack.white[0], at(1, 1));
    await open();
    rack.server.sent = [];
    await pressSlot("1/1");
    await pressNamed(`Move ${WHITE}`);
    await pressSlot("3/1");
    expect(status()).toEqual(["Row 3, column 1 is full. Choose another one, or take a bottle out of it first."]);
    await press("Don’t move it");
    expect(rack.server.sent).toEqual([]);
    expect(status()).toEqual([]);
    expect(document.activeElement).toBe(opening("1/1"));
  });

  it("doesn't say that a pile is full any more once another phone took a bottle out of it", async () => {
    for (const bottleId of rack.red) await rack.put(bottleId, at(3, 1, null));
    await rack.put(rack.white[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${WHITE}`);
    await pressSlot("3/1");
    const [[, slot]] = (await rack.saved()).filter(([id]) => id === rack.red[0]);
    await rack.put(rack.red[0], null, slot);
    await comeBack();
    expect(status()).toEqual([`Moving ${WHITE}. Press where it goes.`]);
  });

  it("stops moving when the same opening is pressed again", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    rack.server.sent = [];
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    await pressSlot("1/1");
    expect([status(), sheet(), rack.server.sent]).toEqual([[], null, []]);
  });

  it("takes one out of a pile", async () => {
    for (const bottleId of [rack.red[0], rack.red[1], rack.white[0]]) await rack.put(bottleId, at(3, 1, null));
    await open();
    await pressSlot("3/1");
    expect(inSheet()).toEqual([RED, "2 bottles", WHITE, "1 bottle"]);
    await pressNamed(`Take one out of the slot: ${RED}`);
    expect(await rack.saved()).toHaveLength(2);
    expect(status()).toEqual([`${RED} is out of its slot.`]);
  });
});

describe("bottles one behind the other", () => {
  it("says which one is in front", async () => {
    await rack.put(rack.red[0], at(2, 1, 1));
    await rack.put(rack.white[0], at(2, 1, 2));
    await open();
    await pressSlot("2/1");
    expect(inSheet()).toEqual([RED, "Front", WHITE, "Back"]);
  });

  it("puts the first one where the person says, and the next one in the slot that is left", async () => {
    await open();
    await pressSlot("2/1");
    await fill({ "Which slot": "2" });
    await pressNamed(`Put 1 here: ${RED}`);
    expect((await rack.saved()).map(([, slot]) => slot)).toEqual([at(2, 1, 2)]);
    expect(status()).toEqual([`${RED} is now in Row 2, column 1, back.`]);
    await pressSlot("2/1");
    expect(() => field("Which slot")).toThrow();
    expect(sheet()!.textContent).toContain("It goes in Row 2, column 1, front.");
    await pressNamed(`Put 1 here: ${WHITE}`);
    expect((await rack.saved()).map(([, slot]) => slot)).toContainEqual(at(2, 1, 1));
  });

  it("says which slot is left when it is the last one of the rack", async () => {
    const green = await rack.server.world.addBottles(rack.server.cellar, rack.kitchen, rack.wine("Green"), 5);
    for (const [index, bottleId] of green.entries()) await rack.put(bottleId, index < 2 ? at(2, 2, index + 1) : at(3, 1, null));
    await rack.put(rack.red[0], at(2, 1, 2));
    await open();
    await pressSlot("2/1");
    expect(sheet()!.querySelectorAll("select, input:not([type=search])")).toHaveLength(0);
    expect(sheet()!.textContent).toContain("It goes in Row 2, column 1, front.");
  });

  it("says where each one goes before two are put in from the back, and puts them there in one change", async () => {
    await open();
    await pressSlot("2/1");
    await fill({ "Which slot": "2", "How many": "2" });
    expect(status()).toContain("They go in this order: Row 2, column 1, back; Row 2, column 1, front.");
    const before = rack.server.sent.length;
    await pressNamed(`Put 2 here: ${RED}`);
    expect(rack.server.sent.slice(before)).toMatchObject([{ command: { moves: [{ to: { row: 2, column: 1, place: 2 } }, { to: { row: 2, column: 1, place: 1 } }] } }]);
    expect((await rack.saved()).map(([, slot]) => slot)).toEqual(expect.arrayContaining([at(2, 1, 1), at(2, 1, 2)]));
  });

  it("asks where a bottle goes that is being moved there, also within the same opening", async () => {
    await rack.put(rack.red[0], at(2, 1, 1));
    await open();
    await pressSlot("2/1");
    await pressNamed(`Move ${RED}, front`);
    await pressSlot("2/1");
    expect(sheet()!.textContent).toContain(`Moving ${RED} from Row 2, column 1, front. Where does it go?`);
    expect(inSheet()).toEqual(["Front", RED, "It is here now.", "Back", "Empty"]);
    await pressNamed("Put it here: Back");
    expect(await rack.saved()).toEqual([[rack.red[0], at(2, 1, 2)]]);
  });

  it("lets the one in front and the one at the back change places", async () => {
    await rack.put(rack.red[0], at(2, 1, 1));
    await rack.put(rack.white[0], at(2, 1, 2));
    await open();
    await pressSlot("2/1");
    await pressNamed(`Move ${WHITE}, back`);
    await pressSlot("2/1");
    await pressNamed("Change places: Front");
    expect(new Map(await rack.saved())).toEqual(new Map([[rack.red[0], at(2, 1, 2)], [rack.white[0], at(2, 1, 1)]]));
    expect(sheet()).toBeNull();
  });

  it("goes on moving when the person closes the sheet without choosing", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    await pressSlot("2/2");
    await press("Close");
    expect(status()).toEqual([`Moving ${RED}. Press where it goes.`]);
  });
});

describe("when it isn't saved", () => {
  it("says that another phone was first, and then shows what is saved", async () => {
    await open();
    await pressSlot("1/1");
    await rack.put(rack.white[0], at(1, 1));
    await pressNamed(`Put 1 here: ${RED}`);
    expect(alerts()).toEqual([STORAGE_REFUSALS.STORAGE_SLOT_TAKEN.message]);
    expect(document.activeElement?.textContent).toBe(STORAGE_REFUSALS.STORAGE_SLOT_TAKEN.message);
    await press("See what is saved");
    expect([sheet(), alerts()]).toEqual([null, []]);
    expect(opening("1/1").getAttribute("aria-label")).toBe(`Row 1, column 1: ${WHITE}`);
    expect(document.activeElement).toBe(opening("1/1"));
  });

  it("sends exactly the same again when no answer came, and it happens once", async () => {
    await open();
    await pressSlot("1/1");
    rack.server.sent = [];
    rack.server.next = ["done but lost"];
    await pressNamed(`Put 1 here: ${RED}`);
    expect(alerts()[0]).toContain("we don’t know if this was saved");
    await press("Send again");
    expect(new Set(rack.server.sent.map((one) => JSON.stringify(one))).size).toBe(1);
    expect(rack.server.sent).toHaveLength(2);
    expect(await rack.saved()).toHaveLength(1);
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(opening("1/1"));
  });

  it("keeps what went wrong with a move beside the slots, in place of the words about moving", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    await rack.put(rack.red[0], at(1, 4), at(1, 1));
    await pressSlot("1/2");
    expect(alerts()).toEqual([STORAGE_REFUSALS.STORAGE_BOTTLE_MOVED.message]);
    expect(status()).toEqual([]);
    // Until the person has answered it, the button leads there.
    await act(async () => button("Change").focus());
    await press("Change");
    expect([document.activeElement, document.querySelector("form")]).toEqual([document.querySelector('[role="alert"]'), null]);
    await press("See what is saved");
    expect(status()).toEqual([]);
    expect(opening("1/4").dataset.look).toBe("full");
  });
});
