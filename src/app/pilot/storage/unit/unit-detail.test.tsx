import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORAGE_REFUSALS, type StorageUnit } from "@/domains/pilot/storage/port";
import { requestPilotVisibilityCheck, requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";
import { wordsFor } from "../parting-words";
import { alerts, button, command, field, fill, plainRow, pretendStorage, settle, submit, wrong } from "../storage-test-helpers";
import { UnitDetail } from "./unit-detail";

const page = vi.hoisted(() => ({ query: "", went: [] as string[] }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/pilot/storage/unit", useRouter: () => ({ push: (href: string) => { page.went.push(href); } }), useSearchParams: () => new URLSearchParams(page.query),
}));

let server: Awaited<ReturnType<typeof pretendStorage>>;
let kitchen: string;
let unitId: string;
let bottles: string[];

beforeEach(async () => {
  page.went = [];
  server = await pretendStorage();
  kitchen = await server.world.addPlace(server.cellar, "Test kitchen");
  const wine = { producerName: "Test producer", wineName: "Test wine", vintageKind: "non_vintage" as const, vintageYear: null, volumeMl: 750 };
  bottles = await server.world.addBottles(server.cellar, kitchen, wine, 3);
  const mediaId = await server.world.addPhoto(server.cellar.accountId);
  unitId = await command(server, {
    kind: "create_unit", name: "Test rack", look: "fridge", placeId: kitchen, rows: [{ ...plainRow, missing: [3], height: 16 }],
    photo: { mediaId, description: "The door is open", corners: [{ x: 0, y: 0 }, { x: 9000, y: 0 }, { x: 9000, y: 9000 }, { x: 0, y: 9000 }] },
  });
  await command(server, { kind: "arrange", unitId, expectedVersion: 1, moves: [{ bottleId: bottles[0], from: null, to: { row: 1, column: 2, place: 1 } }] });
});
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});
async function open(id = unitId) {
  page.query = String(new URLSearchParams({ tenantId: server.cellar.tenantId, id }));
  const shown = await mount(<UnitDetail />);
  await settle();
  return shown;
}
const press = async (words: string) => { await click(button(words)); await settle(); };
Element.prototype.scrollIntoView = vi.fn();
const send = async () => { await submit(); await settle(); };
/** Leaving the tab and coming back. */
const comeBack = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
async function stored(): Promise<StorageUnit | null> {
  const read = await server.world.reader(server.cellar.accountId).read({ view: "units", tenantId: server.cellar.tenantId });
  return read.ok ? read.value.units[0] ?? null : null;
}
const list = () => `/pilot/storage?tenantId=${server.cellar.tenantId}`;

it("shows what it is, where it stands, its photo and how full it is", async () => {
  const shown = await open();
  expect(shown.querySelector("h1")!.textContent).toBe("Test rack");
  expect([...shown.querySelectorAll("p")].slice(0, 4).map((one) => one.textContent)).toEqual([
    "Wine fridge in Test kitchen", "1 of 3 slots filled", "1 row", "2 sealed bottles in Test kitchen have no slot yet.",
  ]);
  expect(shown.querySelector("img")!.getAttribute("alt")).toBe("The door is open");
  expect(shown.querySelector("a")!.getAttribute("href")).toBe(list());
});

it("has one heading while the account can't be confirmed, and keeps what is typed", async () => {
  const shown = await open();
  const headings = () => [...shown.querySelectorAll("h1")].filter((one) => !one.closest("[hidden]")).map((one) => one.textContent);
  await press("Change");
  await fill({ Name: "Tall fridge" });
  const name = field("Name");
  server.workspaces = () => { throw new TypeError("Failed to fetch"); };
  await comeBack();
  expect(headings()).toEqual(["Storage unit"]);
  server.workspaces = null;
  await press("Try again");
  expect([headings(), field("Name") === name, name.value]).toEqual([["Test rack"], true, "Tall fridge"]);
});

it("names itself to a visitor, who can't see any unit", async () => {
  server.signedIn = null;
  const shown = await open();
  expect([...shown.querySelectorAll("h1, h2")].map((one) => one.textContent)).toEqual(["Storage unit", "You’re signed out"]);
});

it.each([["a unit that is gone", "STORAGE_NOT_FOUND"], ["an address without one", "STORAGE_REQUEST_INVALID"]] as const)("keeps the way back for %s", async (_, code) => {
  const shown = await open(code === "STORAGE_NOT_FOUND" ? crypto.randomUUID() : "");
  expect(alerts()).toEqual([STORAGE_REFUSALS[code].message]);
  expect([shown.querySelector("h1")!.textContent, shown.querySelector("a")!.textContent]).toEqual(["Storage unit", "All storage"]);
});

describe("changing it", () => {
  it("saves a new name and look, and leaves the rows, the photo and the bottles as they were", async () => {
    const before = (await stored())!;
    const shown = await open();
    await press("Change");
    expect(document.activeElement?.textContent).toBe("Change Test rack");
    expect([field("Name").value, field("What it looks like").value, field("Where it stands").value]).toEqual(["Test rack", "fridge", kitchen]);
    await fill({ Name: "Tall fridge", "What it looks like": "rack" });
    await send();
    expect(await stored()).toEqual({ ...before, unitVersion: 2, name: "Tall fridge", look: "rack" });
    expect(shown.querySelector("h1")!.textContent).toBe("Tall fridge");
    expect(document.activeElement).toBe(button("Change"));
    expect(shown.textContent).toContain("Your changes are saved.");
  });

  it("says that it is saved also when the page can't be read again, and nothing when the person only stops", async () => {
    const shown = await open();
    await press("Change");
    await press("Cancel");
    expect(shown.textContent).not.toContain("Your changes are saved.");
    await press("Change");
    await fill({ Name: "Tall fridge" });
    server.nextRead = ["lost"];
    await send();
    expect(shown.textContent).toContain("Your changes are saved.");
    expect(shown.textContent).toContain("We couldn’t load the slots again. Check the connection.");
  });

  it("has the line for these words on the page before they come, so that a screen reader says them", async () => {
    await open();
    await press("Change");
    const lines = [...document.querySelectorAll('[role="status"]')];
    await send();
    expect(lines.filter((one) => one.isConnected).map((one) => one.textContent)).toContain("Your changes are saved.");
  });

  it("starts another photo without the corners of the last one", async () => {
    const before = (await stored())!.photo!;
    await open();
    await press("Change");
    await press("Remove");
    await click(field("I took it myself"));
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => {
      Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "rack.jpg", { type: "image/jpeg" })] });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    await send();
    const after = (await stored())!.photo!;
    expect([before.corners === null, after.mediaId === before.mediaId, after.corners]).toEqual([false, false, null]);
  });

  it("holds the page while nobody knows whether an unchanged form was saved", async () => {
    await open();
    await press("Change");
    server.next = ["done but lost"];
    await send();
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/discovery")).toBe(false); });
    expect(alerts()).toEqual(["We don’t know if this was saved. Send it again, or press See what is saved, before you leave."]);
    server.workspaces = () => { throw new TypeError("Failed to fetch"); };
    await comeBack();
    expect(button("Clear what I typed")).toBeTruthy();
    server.workspaces = null;
    await press("Try again");
    await press("Send again");
    expect(requestWorkspaceNavigation("/pilot/discovery")).toBe(true);
  });

  it("takes the photo away", async () => {
    await open();
    await press("Change");
    await press("Remove");
    await send();
    expect((await stored())!.photo).toBeNull();
  });

  it("saves nothing over what another phone changed, and shows that when the person stops", async () => {
    const shown = await open();
    await press("Change");
    await fill({ Name: "Mine" });
    const { rows, place, look } = (await stored())!;
    await command(server, {
      kind: "change_unit", unitId, expectedVersion: 1, name: "Theirs", look, placeId: place.placeId, photo: null, takesOut: 0, rows: rows.map((row) => ({ ...row, from: { row: 1, shift: 0 } })),
    });
    await send();
    expect(alerts()).toEqual([STORAGE_REFUSALS.STORAGE_UNIT_STALE.message]);
    expect(field("Name").value).toBe("Mine");
    await act(async () => { requestWorkspaceNavigation("/pilot/discovery"); });
    expect(alerts()).toEqual(["This was changed after you opened it, so it can’t be saved. Press See what is saved before you leave."]);
    await press("See what is saved");
    expect(shown.querySelector("h1")!.textContent).toBe("Theirs");
  });

  it("says why it can't stand elsewhere while a bottle is in it", async () => {
    const cellar = await server.world.addPlace(server.cellar, "Test cellar");
    await open();
    await press("Change");
    await fill({ "Where it stands": cellar });
    await send();
    expect(alerts()).toEqual([STORAGE_REFUSALS.STORAGE_PLACE_IN_USE.message]);
  });

  it("lets a person leave who has changed nothing", async () => {
    await open();
    await press("Change");
    expect(requestWorkspaceNavigation("/pilot/discovery")).toBe(true);
    await fill({ Name: "Mine" });
    await act(async () => { requestWorkspaceNavigation("/pilot/discovery"); });
    expect(alerts()).toEqual(["This isn’t saved yet. Save it, or cancel, before you leave."]);
  });
});

describe("changing its rows", () => {
  const opening = async (named: string) => { await click(document.querySelector(`button[data-opening="${named}"]`)!); };
  const step = async (words: string) => { await click(document.querySelector(`button[aria-label="${words}"]`)!); };
  const said = () => [...document.querySelectorAll('[role="status"]')].map((one) => one.textContent).filter(Boolean);
  const rowsNow = async () => (await stored())!.rows.map(({ columns, holds, pile, missing }) => ({ columns, holds, pile, missing }));
  /** Where the first bottle is, as a search says it. */
  async function slot() {
    const found = await server.world.reader(server.cellar.accountId).read({ view: "find", tenantId: server.cellar.tenantId, text: "test" });
    return found.ok ? found.value.rows.find(({ bottle }) => bottle.bottleId === bottles[0])!.spot : null;
  }

  it("saves gaps, another row and a wider row, and the bottle stays in its opening", async () => {
    await open();
    await press("Change");
    await opening("1/3");
    expect(said()).toEqual(["Row 1, column 3 is an opening again."]);
    await opening("1/4");
    await step("Add one opening on the left of row 1");
    await press("Add a row below");
    expect(document.querySelector("fieldset fieldset legend")!.textContent).toBe("Row 2: 4 openings");
    await fill({ "In each opening of row 2": "pile", "Most bottles in one pile": "20" });
    expect(button("Save")).toBeDefined();
    await send();
    expect(alerts()).toEqual([]);
    expect(await rowsNow()).toEqual([{ columns: 5, holds: 1, pile: false, missing: [5] }, { columns: 5, holds: 20, pile: true, missing: [5] }]);
    expect(await slot()).toMatchObject({ unitId, row: 1, column: 3 });
  });

  it("says how many bottles lose their slot before it saves", async () => {
    await open();
    await press("Change");
    await opening("1/2");
    expect(said()).toEqual(["Row 1, column 2 has no opening now.", "1 bottle loses its slot and stays in Test kitchen."]);
    expect(document.body.textContent).toContain("1 row with 2 slots now. 1 bottle loses its slot.");
    server.sent = [];
    await press("Save and take out 1 bottle");
    expect(server.sent).toMatchObject([{ command: { kind: "change_unit", takesOut: 1 } }]);
    expect(await stored()).toMatchObject({ unitVersion: 2, filled: 0 });
    expect(await slot()).toBeNull();
  });

  it("shows which openings have a bottle, wherever the rows go", async () => {
    await open();
    await press("Change");
    const words = (named: string) => document.querySelector(`button[data-opening="${named}"]`)!.getAttribute("aria-label");
    expect([words("1/1"), words("1/2"), words("1/3")]).toEqual(["Row 1, column 1: an opening. Remove it", "Row 1, column 2: an opening with 1 bottle. Remove it", "Row 1, column 3: no opening. Put it back"]);
    await step("Add one opening on the left of row 1");
    expect(words("1/3")).toBe("Row 1, column 3: an opening with 1 bottle. Remove it");
  });

  it("has something new to say after each press", async () => {
    await open();
    await press("Change");
    await opening("1/0");
    expect(said()).toEqual(["Row 1 is chosen. Its settings are under the picture."]);
    await step("Add one opening on the right of row 1");
    expect(said()).toEqual(["Row 1 has 4 openings now. The new one is on the right."]);
    await step("Add one opening on the right of row 1");
    expect(said()).toEqual(["Row 1 has 5 openings now. The new one is on the right."]);
    await step("Take one opening off the right of every row");
    expect(said()).toEqual(["Every row is one place shorter on the right. Row 1 is 5 across now, with 4 openings."]);
    for (const rows of [2, 3]) {
      await press("Add a row above");
      expect(said()).toEqual([`A new row is above. The old row 1 is row 2 now, of ${rows}.`]);
    }
  });

  it("doesn't call an empty place at the end of a row an opening", async () => {
    const other = await command(server, { kind: "create_unit", name: "Test shelf", look: "rack", placeId: kitchen, rows: [{ ...plainRow, columns: 6, missing: [4, 5, 6] }], photo: null });
    await open(other);
    await press("Change");
    await step("Take one opening off the right of row 1");
    expect(said()).toEqual(["The empty place on the right of row 1 is gone. It is 5 across now, with 3 openings."]);
    await step("Take one opening off the right of every row");
    expect(said()).toEqual(["Every row is one place shorter on the right. Row 1 is 4 across now, with 3 openings."]);
  });

  it("chooses the new row, also when the chosen one was just removed", async () => {
    await open();
    await press("Change");
    await press("Add a row below");
    await press("Remove row 2");
    await press("Add a row above");
    expect(document.querySelector("fieldset fieldset legend")!.textContent).toMatch(/^Row 1:/);
  });

  it("gives a pile its own size back after another choice", async () => {
    const bin = await command(server, { kind: "create_unit", name: "Test bin", look: "diamond", placeId: kitchen, rows: [{ ...plainRow, holds: 30, pile: true }], photo: null });
    await open(bin);
    await press("Change");
    await fill({ "In each opening of row 1": "3" });
    await fill({ "In each opening of row 1": "pile" });
    expect(field("Most bottles in one pile").value).toBe("30");
  });

  it("keeps the button under the finger when the picture above it grows, and only for a button below it", async () => {
    await open();
    await press("Change");
    const scrolled = vi.spyOn(window, "scrollBy").mockImplementation(() => undefined);
    const settings = document.querySelector("fieldset fieldset")!;
    const stands = vi.spyOn(settings, "getBoundingClientRect");
    for (const top of [300, 340]) stands.mockReturnValueOnce({ top } as DOMRect);
    await step("Add one opening on the right of row 1");
    expect(scrolled.mock.calls).toEqual([[0, 40]]);
    for (const top of [300, 340]) stands.mockReturnValueOnce({ top } as DOMRect);
    await opening("1/1");
    expect(scrolled).toHaveBeenCalledTimes(1);
    // After one that changes nothing the person can scroll, and then press in the picture.
    for (const top of [300, 900]) stands.mockReturnValueOnce({ top } as DOMRect);
    await press("Remove row 1");
    await opening("1/2");
    expect(scrolled).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it("asks again when another bottle would lose its slot by now, with the new number", async () => {
    await open();
    await press("Change");
    await step("Take one opening off the left of row 1");
    await command(server, { kind: "arrange", unitId, expectedVersion: 1, moves: [{ bottleId: bottles[1], from: null, to: { row: 1, column: 1, place: 1 } }] });
    await send();
    expect(alerts()).toEqual([STORAGE_REFUSALS.STORAGE_COUNT_CHANGED.message]);
    expect(await stored()).toMatchObject({ filled: 2 });
    await press("Save and take out 1 bottle");
    expect(document.activeElement?.textContent).toMatch(/^1 bottle loses its slot and stays in Test kitchen\. That has changed/);
    await press("Save and take out 1 bottle");
    expect(await stored()).toMatchObject({ unitVersion: 2, filled: 1 });
  });

  it("never takes out a bottle that came in meanwhile before it has said so", async () => {
    await open();
    await press("Change");
    await opening("1/2");
    await opening("1/1");
    const moves = [{ bottleId: bottles[1], from: null, to: { row: 1, column: 1, place: 1 } }];
    await command(server, { kind: "arrange", unitId, expectedVersion: 1, moves });
    await comeBack();
    server.sent = [];
    // The enter key in the name sends the form too, far from the button and its words.
    await send();
    expect(server.sent).toEqual([]);
    expect(document.activeElement?.textContent).toBe("2 bottles lose their slots and stay in Test kitchen. That has changed since you changed the rows. Press the button again to save it like this.");
    await send();
    expect(server.sent).toMatchObject([{ command: { takesOut: 2 } }]);
    expect(await stored()).toMatchObject({ unitVersion: 2, filled: 0 });
  });

  it("stops saying that a bottle loses its slot when another phone has moved it", async () => {
    await open();
    await press("Change");
    await opening("1/2");
    const from = { unitId, row: 1, column: 2, place: 1 };
    await command(server, { kind: "arrange", unitId, expectedVersion: 1, moves: [{ bottleId: bottles[0], from, to: { row: 1, column: 1, place: 1 } }] });
    await comeBack();
    expect(button("Save")).toBeDefined();
    expect(document.body.textContent).not.toContain("loses its slot");
  });

  it("asks again when another bottle stands where one was to go, and not when the same one moved", async () => {
    await open();
    await press("Change");
    await opening("1/2");
    await opening("1/1");
    const at = (column: number) => ({ row: 1, column, place: 1 });
    const first = { bottleId: bottles[0], from: { unitId, ...at(2) }, to: at(1) };
    await command(server, { kind: "arrange", unitId, expectedVersion: 1, moves: [first] });
    await comeBack();
    server.sent = [];
    await command(server, { kind: "arrange", unitId, expectedVersion: 1, moves: [{ ...first, from: { unitId, ...at(1) }, to: null }, { bottleId: bottles[1], from: null, to: at(1) }] });
    await comeBack();
    server.sent = [];
    await send();
    expect([server.sent, document.activeElement?.textContent]).toEqual([[], "1 bottle loses its slot and stays in Test kitchen. That has changed since you changed the rows. Press the button again to save it like this."]);
    await send();
    expect(server.sent).toMatchObject([{ command: { takesOut: 1 } }]);
  });

  it("asks again when more bottles came into a pile that is to go, or when one came back", async () => {
    const pile = await command(server, { kind: "create_unit", name: "Test bin", look: "diamond", placeId: kitchen, rows: [{ ...plainRow, columns: 2, holds: 12, pile: true }], photo: null });
    const to = { row: 1, column: 1, place: null };
    const put = (bottleId: string, isIn: boolean) => command(server, { kind: "arrange", unitId: pile, expectedVersion: 1, moves: [{ bottleId, from: isIn ? null : { unitId: pile, ...to }, to: isIn ? to : null }] });
    await put(bottles[1], true);
    await open(pile);
    await press("Change");
    await opening("1/1");
    await put(bottles[2], true);
    await comeBack();
    server.sent = [];
    await send();
    expect([server.sent, document.activeElement?.textContent?.startsWith("2 bottles lose")]).toEqual([[], true]);
    for (const isIn of [false, true]) {
      await put(bottles[2], isIn);
      await comeBack();
    }
    server.sent = [];
    await send();
    expect(server.sent).toEqual([]);
  });

  it("asks again when a bottle that is to lose its slot was moved to another opening that goes too", async () => {
    await open();
    await press("Change");
    await opening("1/1");
    await opening("1/2");
    const slot = (column: number) => ({ row: 1, column, place: 1 });
    await command(server, { kind: "arrange", unitId, expectedVersion: 1, moves: [{ bottleId: bottles[0], from: { unitId, ...slot(2) }, to: slot(1) }] });
    await comeBack();
    server.sent = [];
    await send();
    expect([server.sent, document.activeElement?.textContent?.includes("Press the button again")]).toEqual([[], true]);
    await send();
    expect(server.sent).toHaveLength(1);
  });

  it("says that the next press saves only while that is so", async () => {
    const pile = await command(server, { kind: "create_unit", name: "Test bin", look: "diamond", placeId: kitchen, rows: [{ ...plainRow, columns: 2, holds: 12, pile: true }], photo: null });
    const to = { row: 1, column: 1, place: null };
    const put = (bottleId: string) => command(server, { kind: "arrange", unitId: pile, expectedVersion: 1, moves: [{ bottleId, from: null, to }] });
    const again = () => document.body.textContent!.includes("Press the button again to save it like this.");
    await open(pile);
    await press("Change");
    await opening("1/1");
    await put(bottles[1]);
    await comeBack();
    await send();
    expect(again()).toBe(true);
    await put(bottles[2]);
    await comeBack();
    expect(again()).toBe(false);
    await send();
    expect(again()).toBe(true);
    const read = await server.world.reader(server.cellar.accountId).read({ view: "unit", tenantId: server.cellar.tenantId, id: pile });
    if (!read.ok) throw new Error(read.refusal);
    const { rows, place, look } = read.value.unit;
    await command(server, { kind: "change_unit", unitId: pile, expectedVersion: 1, name: "Theirs", look, placeId: place.placeId, photo: null, takesOut: 0, rows: rows.map((one) => ({ ...one, from: { row: 1, shift: 0 } })) });
    await comeBack();
    expect([again(), alerts()]).toEqual([false, [STORAGE_REFUSALS.STORAGE_UNIT_STALE.message]]);
  });

  it("says that the unit is another one by now as soon as it was read, and still what these rows would take out", async () => {
    await open();
    await press("Change");
    await opening("1/2");
    const { rows, place, look } = (await stored())!;
    await command(server, { kind: "change_unit", unitId, expectedVersion: 1, name: "Theirs", look, placeId: place.placeId, photo: null, takesOut: 0, rows: rows.map((one) => ({ ...one, from: { row: 1, shift: 0 } })) });
    await comeBack();
    server.sent = [];
    expect(alerts()).toEqual([STORAGE_REFUSALS.STORAGE_UNIT_STALE.message]);
    expect(document.body.textContent).toContain("1 bottle loses its slot");
    await send();
    expect([server.sent, document.activeElement?.textContent]).toEqual([[], STORAGE_REFUSALS.STORAGE_UNIT_STALE.message]);
    await press("See what is saved");
    expect(document.querySelector("h1")!.textContent).toBe("Theirs");
  });

  it("holds the page while only the size of a pile is half typed", async () => {
    const pile = await command(server, { kind: "create_unit", name: "Test bin", look: "diamond", placeId: kitchen, rows: [{ ...plainRow, columns: 1, holds: 12, pile: true }], photo: null });
    await open(pile);
    await press("Change");
    await fill({ "Most bottles in one pile": "" });
    await act(async () => { requestWorkspaceNavigation("/pilot/discovery"); });
    expect(alerts()).toEqual(["This isn’t saved yet. Save it, or cancel, before you leave."]);
  });

  it("names the row before the focus comes to its settings", async () => {
    await open();
    await press("Change");
    await press("Add a row below");
    const settings = document.querySelector("fieldset fieldset")!;
    const heard: (string | null)[] = [];
    settings.addEventListener("focus", () => heard.push(settings.querySelector("legend")!.textContent));
    await opening("1/0");
    expect(heard).toEqual(["Row 1: 3 openings"]);
  });

  it("goes to the settings of the row that is chosen, and never leaves a pile half typed", async () => {
    await open();
    await press("Change");
    await press("Add a row below");
    await opening("1/0");
    const settings = document.querySelector("fieldset fieldset")!;
    expect([document.activeElement === settings, settings.querySelector("legend")!.textContent]).toEqual([true, "Row 1: 3 openings"]);
    await fill({ "In each opening of row 1": "pile", "Most bottles in one pile": "20" });
    await fill({ "Most bottles in one pile": "1" });
    for (const leave of [() => opening("2/0"), () => press("Add a row above"), () => press("Add a row below")]) {
      await leave();
      expect([said(), document.activeElement, field("Most bottles in one pile").value]).toEqual([["Finish the pile of row 1 first."], field("Most bottles in one pile"), "1"]);
    }
    await fill({ "Most bottles in one pile": "20" });
    await opening("2/0");
    expect(settings.querySelector("legend")!.textContent).toBe("Row 2: 3 openings");
  });

  it.each([
    ["the pile is too small for them", "STORAGE_PILE_TOO_SMALL"], ["it would stand in another place", "STORAGE_PLACE_IN_USE"],
  ] as const)("shows the bottles that another phone put in when %s", async (_, code) => {
    const other = await server.world.addPlace(server.cellar, "Test cellar room");
    const bin = await command(server, { kind: "create_unit", name: "Test bin", look: "diamond", placeId: kitchen, rows: [{ ...plainRow, columns: 1, holds: 12, pile: true }], photo: null });
    const more = await server.world.addBottles(server.cellar, kitchen, { producerName: "Test producer", wineName: "Other wine", vintageKind: "non_vintage", vintageYear: null, volumeMl: 750 }, 3);
    await open(bin);
    await press("Change");
    await fill(code === "STORAGE_PLACE_IN_USE" ? { "Where it stands": other } : { "Most bottles in one pile": "2" });
    await command(server, { kind: "arrange", unitId: bin, expectedVersion: 1, moves: more.map((bottleId) => ({ bottleId, from: null, to: { row: 1, column: 1, place: null } })) });
    await send();
    expect(alerts()).toEqual([STORAGE_REFUSALS[code].message]);
    expect(document.querySelector('button[data-opening="1/1"]')!.getAttribute("aria-label")).toContain("with 3 bottles");
  });

  it("sends no rows that a unit can't have, and says which pile is too full", async () => {
    const pile = await command(server, { kind: "create_unit", name: "Test bin", look: "diamond", placeId: kitchen, rows: [{ ...plainRow, columns: 1, holds: 12, pile: true }], photo: null });
    const to = { row: 1, column: 1, place: null };
    const more = await server.world.addBottles(server.cellar, kitchen, { producerName: "Test producer", wineName: "Other wine", vintageKind: "non_vintage", vintageYear: null, volumeMl: 750 }, 3);
    await command(server, { kind: "arrange", unitId: pile, expectedVersion: 1, moves: more.map((bottleId) => ({ bottleId, from: null, to })) });
    server.sent = [];
    await open(pile);
    await press("Change");
    await fill({ "Most bottles in one pile": "2" });
    await send();
    expect(alerts()).toEqual(["Row 1, column 1 has more bottles in it than it would hold. Take some out first."]);
    expect(document.activeElement?.textContent).toBe(alerts()[0]);
    await fill({ "Most bottles in one pile": "100" });
    expect(alerts()).toEqual([]);
    for (let i = 0; i < 12; i += 1) await step("Add one opening on the right of row 1");
    await send();
    expect(alerts()).toEqual(["That makes 1,300 slots. A rack can have up to 1,200 here. Use fewer rows or openings."]);
    expect(server.sent).toEqual([]);
  });

  it("saves no pile while its size is half typed, and an edit beside it leaves the focus where it is", async () => {
    await open();
    await press("Change");
    await fill({ "In each opening of row 1": "pile" });
    for (const typing of ["1", "15", "150"]) await fill({ "Most bottles in one pile": typing });
    const more = document.querySelector<HTMLButtonElement>('button[aria-label="Add one opening on the right of row 1"]')!;
    more.focus();
    await click(more);
    expect(document.activeElement).toBe(more);
    server.sent = [];
    await send();
    expect([server.sent, document.activeElement]).toEqual([[], field("Most bottles in one pile")]);
    expect(wrong("Most bottles in one pile")).toBe("Use a whole number from 2 to 100. Until then it stays 12.");
    await fill({ "Most bottles in one pile": "20" });
    await send();
    expect(await rowsNow()).toEqual([{ columns: 5, holds: 20, pile: true, missing: [3] }]);
  });

  it("shows how much each opening holds and how many slots that makes", async () => {
    const shown = await open();
    await press("Change");
    expect(shown.textContent).toContain("1 row with 3 slots now.");
    await fill({ "In each opening of row 1": "2" });
    expect(said()).toEqual(["Row 1 holds 2 bottles in each opening. That makes 6 slots."]);
    const marks = () => ["1/1", "1/2"].map((named) => document.querySelector(`button[data-opening="${named}"]`)!).map((one) => [one.textContent, one.getAttribute("aria-label")]);
    expect(marks()).toEqual([["0/2", "Row 1, column 1: an opening for 2. Remove it"], ["1/2", "Row 1, column 2: an opening for 2 with 1 bottle. Remove it"]]);
    await fill({ "In each opening of row 1": "pile" });
    expect(marks().map(([text]) => text)).toEqual(["0", "1"]);
    expect(shown.textContent).toContain("1 row with 36 slots now.");
  });

  it("keeps the last opening of a row and says why", async () => {
    await open();
    await press("Change");
    for (const one of ["1/1", "1/4", "1/2"]) await opening(one);
    expect(said()).toEqual(["A row needs at least one opening. Remove the row instead."]);
    await press("Remove row 1");
    expect(said()).toEqual(["At least one row has to stay."]);
  });
});

describe("until what is saved is on the page", () => {
  const why = () => document.querySelector("[data-why]");
  /** Another phone changes the rack while the form is open. */
  async function changedMeanwhile() {
    await open();
    await press("Change");
    const { rows, place, look } = (await stored())!;
    await command(server, {
      kind: "change_unit", unitId, expectedVersion: 1, name: "Theirs", look, placeId: place.placeId, photo: null, takesOut: 0, rows: rows.map((row) => ({ ...row, from: { row: 1, shift: 0 } })),
    });
  }
  /** There is no connection when the person wants to see that. */
  async function lostAfterRefusal() {
    await changedMeanwhile();
    await send();
    server.nextRead = ["lost"];
    await press("See what is saved");
  }

  it("says that it is loading, and its buttons look as if they can't be used", async () => {
    await open();
    await press("Change");
    server.next = ["lost"];
    await send();
    server.nextRead = [new Promise(() => {})];
    await press("See what is saved");
    expect([...document.querySelectorAll('[role="status"]')].map((one) => one.textContent)).toContain("Loading what is saved…");
    expect([button("Change"), button("Delete")].map((one) => [one.getAttribute("aria-disabled"), one.className.includes("aria-disabled:border-rule")])).toEqual([["true", true], ["true", true]]);
  });

  it.each([["Change", "Cancel"], ["Delete", "Keep it"]])("can be used at once after %s and %s, because nothing was sent", async (part, stop) => {
    await open();
    await press(part);
    server.reads = [];
    server.nextRead = ["lost"];
    await press(stop);
    expect([server.reads, button("Change").getAttribute("aria-disabled"), button("Delete").getAttribute("aria-disabled")]).toEqual([[], null, null]);
    await press(part);
    expect(button(stop)).toBeDefined();
  });

  it.each([["Change", "Cancel"], ["Delete", "Keep it"]])("opens no slot that comes under the finger when %s was open and %s is pressed twice", async (part, stop) => {
    await open();
    await press(part);
    const tap = (target: Element, detail: number) => act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail })); });
    const start = performance.now() + 10_000;
    const now = vi.spyOn(performance, "now").mockReturnValue(start);
    await tap(button(stop), 1);
    const sheets = [];
    for (const [later, detail] of [[300, 2], [500, 1]]) {
      now.mockReturnValue(start + later);
      await tap(document.querySelector('[data-opening="1/1"]')!, detail);
      sheets[sheets.length] = document.querySelector("dialog") !== null;
    }
    now.mockRestore();
    expect(sheets).toEqual([false, true]);
  });

  it("goes to the reason when it couldn't be read, and once more when the person wants to change something", async () => {
    await lostAfterRefusal();
    expect(why()!.textContent).toBe("We couldn’t load the slots again. Check the connection.");
    expect(document.activeElement).toBe(why());
    for (const part of ["Change", "Delete"]) {
      await act(async () => button(part).focus());
      await press(part);
      expect([document.activeElement, document.querySelector("form")]).toEqual([why(), null]);
    }
    await press("Try again");
    await press("Change");
    expect(field("Name").value).toBe("Theirs");
  });

  it("stays at the words that it is saved when only the page couldn't be read", async () => {
    await open();
    await press("Change");
    server.nextRead = ["lost"];
    await send();
    expect(document.activeElement).toBe(button("Change"));
    await press("Change");
    expect(document.activeElement).toBe(why());
  });

  it("says why a link is turned away when another phone changed it before anything was sent", async () => {
    await changedMeanwhile();
    await fill({ Name: "Mine" });
    await comeBack();
    await act(async () => { requestWorkspaceNavigation("/pilot/discovery"); });
    expect(alerts()).toEqual(["This was changed after you opened it, so it can’t be saved. Press See what is saved before you leave."]);
  });

  it("says that it is gone when another phone deleted it while the form was open", async () => {
    const shown = await open();
    await press("Change");
    await fill({ Name: "Mine" });
    await command(server, { kind: "delete_unit", unitId, expectedVersion: 1, takesOut: 1 });
    await send();
    expect(alerts()).toEqual([STORAGE_REFUSALS.STORAGE_NOT_FOUND.message]);
    await act(async () => { requestWorkspaceNavigation("/pilot/discovery"); });
    expect(alerts()).toEqual(["This, or the place you chose for it, is gone. Choose another place and save, or press Cancel, before you leave."]);
    await press("Cancel");
    expect([alerts(), document.querySelector("form"), shown.querySelector("h1")!.textContent]).toEqual([[STORAGE_REFUSALS.STORAGE_NOT_FOUND.message], null, "Storage unit"]);
    expect(document.activeElement).toBe(why());
  });

  it("keeps what is typed when it finds out by itself that another phone deleted it", async () => {
    await open();
    await press("Change");
    await fill({ Name: "Mine" });
    const name = field("Name");
    await command(server, { kind: "delete_unit", unitId, expectedVersion: 1, takesOut: 1 });
    await comeBack();
    const kept = () => [field("Name") === name, name.value];
    expect([alerts(), kept()]).toEqual([[STORAGE_REFUSALS.STORAGE_NOT_FOUND.message], [true, "Mine"]]);
    // Also while it looks again, and when that brings no answer.
    let answer = () => {};
    server.nextRead = [new Promise((done) => { answer = () => done("lost"); })];
    await press("Try again");
    expect([alerts(), kept()]).toEqual([[], [true, "Mine"]]);
    await act(async () => answer());
    await settle();
    expect([alerts(), kept()]).toEqual([["We couldn’t load this. Check the connection, then try again."], [true, "Mine"]]);
    await press("Try again");
    expect([alerts(), kept()]).toEqual([[STORAGE_REFUSALS.STORAGE_NOT_FOUND.message], [true, "Mine"]]);
    await act(async () => button("Cancel").focus());
    await press("Cancel");
    expect([alerts(), document.querySelector("form"), document.activeElement === why()]).toEqual([[STORAGE_REFUSALS.STORAGE_NOT_FOUND.message], null, true]);
  });
});

it("never shows the unit again after a refusal that isn't about the unit, also while it asks again", async () => {
  const shown = await open();
  await press("Change");
  await fill({ Name: "Mine" });
  const no = () => Response.json({ code: "PEOPLE_NOT_JOINED", message: "From the server." }, { status: 403 });
  // One for the places in the form, and one for the unit.
  server.nextRead = [no(), no(), "lost"];
  await comeBack();
  expect([alerts(), document.querySelector("form")]).toEqual([["From the server."], null]);
  await press("Try again");
  expect([document.querySelector("form"), shown.textContent?.includes("Test rack")]).toEqual([null, false]);
});

it("keeps the way back while the server isn't ready", async () => {
  server.nextRead = [Response.json({ code: "not_ready", message: "x" }, { status: 503 })];
  const shown = await open();
  expect([shown.textContent?.includes("not ready yet"), shown.querySelector("a")?.getAttribute("href")]).toEqual([true, list()]);
});

describe("deleting it", () => {
  it("says why the page is held, also when the server isn't ready while the delete is on its way", async () => {
    const shown = await open();
    await press("Delete");
    let answer = () => {};
    server.next = [new Promise((done) => { answer = () => done("done but lost"); })];
    await click(button("Delete it"));
    server.nextRead = [Response.json({ code: "not_ready", message: "x" }, { status: 503 })];
    await comeBack();
    expect(shown.textContent).toContain("not ready yet");
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/discovery")).toBe(false); });
    expect(alerts()).toEqual(["This is still being deleted. Wait for the answer before you leave."]);
    await act(async () => answer());
  });

  it("says what happens to the bottles first, and then deletes the map alone", async () => {
    const shown = await open();
    await press("Delete");
    expect(document.activeElement?.textContent).toBe("Delete Test rack?");
    expect(shown.textContent).toContain("1 bottle loses its slot and stays in Test kitchen. Its photo goes too. You can’t undo this.");
    expect(await stored()).not.toBeNull();
    await press("Delete it");
    expect(await stored()).toBeNull();
    expect(page.went).toEqual([list()]);
    const found = await server.world.reader(server.cellar.accountId).read({ view: "find", tenantId: server.cellar.tenantId, text: "test" });
    expect(found.ok && found.value.rows.map(({ spot }) => spot)).toEqual([null, null, null]);
  });

  it("deletes nothing when more bottles are in it by now, and says the new number after another look", async () => {
    const shown = await open();
    await press("Delete");
    await command(server, { kind: "arrange", unitId, expectedVersion: 1, moves: [{ bottleId: bottles[1], from: null, to: { row: 1, column: 1, place: 1 } }] });
    await press("Delete it");
    expect(alerts()).toEqual([STORAGE_REFUSALS.STORAGE_COUNT_CHANGED.message]);
    expect(await stored()).not.toBeNull();
    await press("See what is saved");
    expect(document.activeElement).toBe(button("Delete"));
    await press("Delete");
    expect(shown.textContent).toContain("2 bottles lose their slots and stay in Test kitchen.");
  });

  it("asks for another look when the page itself has read of more bottles since", async () => {
    const shown = await open();
    await press("Delete");
    await command(server, { kind: "arrange", unitId, expectedVersion: 1, moves: [{ bottleId: bottles[1], from: null, to: { row: 1, column: 1, place: 1 } }] });
    await comeBack();
    expect(shown.textContent).toContain("2 of 3 slots filled");
    expect(shown.textContent).toContain("1 bottle loses its slot");
    await press("Delete it");
    expect([alerts(), await stored() === null]).toEqual([[STORAGE_REFUSALS.STORAGE_COUNT_CHANGED.message], false]);
  });

  it("keeps it when the person thinks again", async () => {
    await open();
    await press("Delete");
    await press("Keep it");
    expect(server.sent).toEqual([]);
    expect(document.activeElement).toBe(button("Delete"));
  });

  it("goes to the list when it is deleted while the page was held, and doesn't call it missing", async () => {
    await open();
    await press("Delete");
    let answer = () => {};
    const taken = (await stored())!;
    server.next = [new Promise((done) => { answer = () => done(null); })];
    await click(button("Delete it"));
    // The server is done, and only its answer is slow.
    const [request] = server.sent;
    await server.world.reader(server.cellar.accountId).run(request);
    await comeBack();
    expect([await stored(), alerts(), taken.name]).toEqual([null, [], "Test rack"]);
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/discovery")).toBe(false); });
    expect(alerts()).toEqual(["This is still being deleted. Wait for the answer before you leave."]);
    await act(async () => answer());
    await settle();
    expect([page.went, alerts()]).toEqual([[list()], []]);
  });

  it("goes to the way on when the page found it gone first, and the answer was lost after that", async () => {
    await open();
    await press("Delete");
    let answer = () => {};
    server.next = [new Promise((done) => { answer = () => done("done but lost"); })];
    await click(button("Delete it"));
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/discovery")).toBe(false); });
    expect(alerts()).toEqual(["This is still being deleted. Wait for the answer before you leave."]);
    const [request] = server.sent;
    await server.world.reader(server.cellar.accountId).run(request);
    await comeBack();
    await act(async () => (document.activeElement as HTMLElement | null)?.blur());
    await act(async () => answer());
    await settle();
    expect([document.activeElement?.getAttribute("role"), button("Send again")]).toEqual(["alert", expect.anything()]);
  });

  it("says after it what the person agreed to, whatever the page has read since", async () => {
    await command(server, { kind: "arrange", unitId, expectedVersion: 1, moves: [{ bottleId: bottles[0], from: { unitId, row: 1, column: 2, place: 1 }, to: null }] });
    const slot = { row: 1, column: 1, place: 1 };
    const move = (into: boolean) => command(server, { kind: "arrange", unitId, expectedVersion: 1, moves: [{ bottleId: bottles[1], from: into ? null : { unitId, ...slot }, to: into ? slot : null }] });
    await open();
    await press("Delete");
    await move(true);
    await comeBack();
    await move(false);
    await press("Delete it");
    expect([page.went, wordsFor(server.cellar)]).toEqual([[list()], "Test rack is deleted."]);
  });

  it("can be sent again after the person left the tab, when only the answer was lost", async () => {
    const shown = await open();
    await press("Delete");
    server.next = ["done but lost"];
    await press("Delete it");
    await comeBack();
    expect([alerts()[0], shown.textContent]).toEqual([expect.stringContaining("we don’t know if this was saved"), expect.stringContaining("All storage")]);
    await press("Send again");
    expect([page.went, wordsFor(server.cellar)]).toEqual([[list()], "Test rack is deleted. Its bottles stay in Test kitchen."]);
  });

  it("deletes once when no answer came and it is sent again", async () => {
    await open();
    await press("Delete");
    server.next = ["done but lost"];
    await press("Delete it");
    expect(alerts()[0]).toContain("we don’t know if this was saved");
    await press("Send again");
    expect(new Set(server.sent.map(({ operationKey }) => operationKey)).size).toBe(1);
    expect(page.went).toEqual([list()]);
  });
});
