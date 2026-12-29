import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORAGE_REFUSALS } from "@/domains/pilot/storage/port";
import { cleanup, click, mount } from "@/test/render";
import { alerts, button, plainRow, settle } from "../storage-test-helpers";
import { at, comeBack, inSheet, press, quiet, RED, sheet, status, testRack, WHITE } from "./slot-map-test-helpers";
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
const named = (words: string) => [...document.querySelectorAll("button")].some((one) => one.textContent === words);
/** The search starts a moment after the sheet is drawn. */
const worked = async () => { for (let i = 0; i < 40 && !status().some((one) => /Nothing is saved until|No bottle in/.test(one!)); i += 1) await quiet(); };
async function open() {
  await mount(<UnitDetail />);
  await settle();
}
async function ask() {
  await press("Suggest places");
  await worked();
}
/** Which wine each saved bottle is. */
const savedWines = async () => (await rack.saved()).map(([id]) => (rack.red.includes(id) ? "red" : "white")).sort();

describe("suggested places", () => {
  it("shows where every bottle would go, and saves nothing until the person confirms", async () => {
    await open();
    await ask();
    expect(sheet()?.querySelector("h2")?.textContent).toBe("Suggested places");
    expect(status()).toContain("Nothing is saved until you confirm.");
    const shown = inSheet();
    expect([shown[0], shown[2]]).toEqual([RED, WHITE]);
    expect(rack.server.sent).toEqual([]);
    expect(await rack.saved()).toEqual([]);

    await press("Put 5 bottles there");
    expect(rack.server.sent.map(({ command }) => command.kind)).toEqual(["arrange"]);
    expect(sheet()).toBeNull();
    expect(await savedWines()).toEqual(["red", "red", "red", "white", "white"]);
    // What was saved is what was shown.
    const rows = (await rack.saved()).map(([id, { row, column, place }]) => [id, place === null || row !== 2 ? `Row ${row}, column ${column}` : `Row ${row}, column ${column}, ${place === 1 ? "front" : "back"}`] as const);
    expect(rows.every(([id, spot]) => shown[rack.red.includes(id) ? 1 : 3]!.includes(spot))).toBe(true);
    expect(status()).toEqual(["5 bottles have a slot now."]);
  });

  it("can be undone in one step", async () => {
    await open();
    await ask();
    await press("Put 5 bottles there");
    await press("Undo");
    expect(await rack.saved()).toEqual([]);
    expect(status()).toEqual(["It is as it was before."]);
  });

  it("saves nothing when it is closed", async () => {
    await open();
    await ask();
    await press("Close");
    expect(sheet()).toBeNull();
    expect(rack.server.sent).toEqual([]);
    expect(named("Suggest places")).toBe(true);
  });

  it("says how many bottles have no room", async () => {
    await rack.change([{ ...plainRow, columns: 2, from: 1 }]);
    await open();
    await ask();
    expect(sheet()!.textContent).toContain("3 bottles stay without a slot, because there is no more room.");
    await press("Put 2 bottles there");
    expect(await rack.saved()).toHaveLength(2);
    // The unit is full now.
    expect(named("Suggest places")).toBe(false);
  });

  it("reads more pages, up to what one change takes", async () => {
    await rack.server.world.addBottles(rack.server.cellar, rack.kitchen, rack.wine("Amber"), 120);
    await rack.change([{ ...plainRow, columns: 2, holds: 100, pile: true, from: 3 }]);
    await open();
    await ask();
    expect(rack.server.reads.filter(({ view }) => view === "loose")).toHaveLength(2);
    expect(sheet()!.textContent).toContain("25 bottles stay without a slot, because one suggestion has up to 100 bottles.");
    // The hundred that were read first are all of one wine, and one pile has room for them.
    expect(inSheet()).toEqual(["Test producer, Amber 2019", expect.stringMatching(/^100 in Row 1, column [12]$/)]);
    await press("Put 100 bottles there");
    expect(await rack.saved()).toHaveLength(100);
  });

  it("isn’t offered without a loose bottle", async () => {
    for (const [index, id] of [...rack.red, ...rack.white].entries()) await rack.put(id, index < 4 ? at(1, index + 1) : at(2, 1));
    await open();
    expect(named("Suggest places")).toBe(false);
  });
});

describe("when something changes meanwhile", () => {
  it("counts the bottles that are there now, not those from when the slots were read", async () => {
    await rack.change([{ ...plainRow, columns: 2, from: 1 }]);
    await open();
    await rack.server.world.addBottles(rack.server.cellar, rack.kitchen, rack.wine("Amber"), 3);
    await ask();
    expect(sheet()!.textContent).toContain("6 bottles stay without a slot, because there is no more room.");
  });

  it("keeps the Undo of the change before when the next suggestion is closed", async () => {
    await rack.server.world.addBottles(rack.server.cellar, rack.kitchen, rack.wine("Amber"), 100);
    await rack.change([{ ...plainRow, columns: 2, holds: 100, pile: true, from: 1 }]);
    await open();
    await ask();
    await press("Put 100 bottles there");
    await ask();
    await press("Close");
    await press("Undo");
    expect(await rack.saved()).toEqual([]);
  });

  it("gives the focus to a slot when the button that opened it is gone", async () => {
    await rack.change([{ ...plainRow, columns: 1, from: 1 }]);
    await open();
    await ask();
    await rack.put(rack.red[0], at(1, 1));
    await comeBack();
    await press("Close");
    expect(named("Suggest places")).toBe(false);
    expect(document.activeElement?.getAttribute("data-opening")).toBe("1/1");
  });

  it("works it out again when the person comes back to other slots", async () => {
    await open();
    await ask();
    await rack.put(rack.red[0], at(1, 1));
    await comeBack();
    await worked();
    expect(status()).toContain("Something was changed meanwhile, so this is a new suggestion. Nothing is saved until you confirm.");
    await press("Put 4 bottles there");
    expect(await savedWines()).toEqual(["red", "red", "red", "white", "white"]);
  });

  it("keeps the refusal in view when another phone was first, and saves none of it", async () => {
    await open();
    await ask();
    await rack.put(rack.red[0], at(1, 1));
    await press("Put 5 bottles there");
    expect(alerts()).toEqual([STORAGE_REFUSALS.STORAGE_BOTTLE_MOVED.message]);
    expect(sheet()).not.toBeNull();
    expect(button("Put 5 bottles there").closest("fieldset")!.disabled).toBe(true);
    await press("See what is saved");
    expect(sheet()).toBeNull();
    expect(await rack.saved()).toEqual([[rack.red[0], at(1, 1)]]);
    await ask();
    expect(named("Put 4 bottles there")).toBe(true);
  });

  it("sends the same again after no answer, and saves it once", async () => {
    await open();
    await ask();
    rack.server.next = ["done but lost"];
    await press("Put 5 bottles there");
    expect(alerts()).toHaveLength(1);
    await press("Send again");
    expect(new Set(rack.server.sent.map(({ operationKey }) => operationKey)).size).toBe(1);
    expect(sheet()).toBeNull();
    expect(await rack.saved()).toHaveLength(5);
  });

  it("says why when the bottles can’t be loaded, and tries again", async () => {
    await open();
    rack.server.nextRead = ["lost"];
    await press("Suggest places");
    expect(alerts()).toEqual(["We couldn’t load this. Check the connection, then try again."]);
    await press("Try again");
    await worked();
    expect(named("Put 5 bottles there")).toBe(true);
  });

  it("ignores the second half of a double tap on “Try again”, when the suggestion has just taken its place", async () => {
    await open();
    rack.server.nextRead = ["lost"];
    await press("Suggest places");
    // The sheet has a guard of its own for the first moment.
    await act(async () => { await new Promise((done) => setTimeout(done, 450)); });
    await click(button("Try again"));
    for (let i = 0; i < 100 && !named("Put 5 bottles there"); i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
    await act(async () => { button("Put 5 bottles there").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 })); });
    expect(rack.server.sent).toEqual([]);
    // A keyboard press has no such second half.
    await click(button("Put 5 bottles there"));
    await settle();
    expect(rack.server.sent).toHaveLength(1);
  });
});
