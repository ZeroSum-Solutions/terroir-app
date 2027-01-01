import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type StorageUnit } from "@/domains/pilot/storage/port";
import { cleanup, click, mount } from "@/test/render";
import { FindBottle } from "./find-bottle";
import { alerts, button, command, fill, plainRow, pretendStorage, settle, submit } from "./storage-test-helpers";
import { comeBack } from "./unit/slot-map-test-helpers";
import { UnitDetail } from "./unit/unit-detail";

const page = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/storage", useRouter: () => ({}), useSearchParams: () => new URLSearchParams(page.query) }));

let server: Awaited<ReturnType<typeof pretendStorage>>;
let kitchen: string;
let rack: string;
let red: string[];
let units: StorageUnit[];
const wine = (wineName: string, volumeMl = 750) => ({ producerName: "Château Test", wineName, vintageKind: "year" as const, vintageYear: 2015, volumeMl });
async function allUnits() {
  const read = await server.world.reader(server.cellar.accountId).read({ view: "units", tenantId: server.cellar.tenantId });
  return read.ok ? read.value.units : [];
}
const at = (row: number, column: number, place: number | null = 1) => ({ row, column, place });
const put = (unitId: string, ...slots: [string, ReturnType<typeof at>][]) => command(server, { kind: "arrange", unitId, expectedVersion: 1, moves: slots.map(([bottleId, to]) => ({ bottleId, from: null, to })) });
Element.prototype.scrollIntoView = vi.fn();

beforeEach(async () => {
  server = await pretendStorage();
  kitchen = await server.world.addPlace(server.cellar, "Test kitchen");
  red = await server.world.addBottles(server.cellar, kitchen, wine("Red"), 6);
  rack = await command(server, { kind: "create_unit", name: "Test rack", look: "rack", placeId: kitchen, photo: null, rows: [plainRow, { ...plainRow, columns: 2, holds: 4, pile: true }] });
  units = await allUnits();
});
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  window.history.replaceState(null, "");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function search(text: string) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const shown = await mount(<FindBottle cellar={{ ...server.cellar, check: 1 }} units={units} />);
  await fill({ "Find a bottle": text });
  await wait();
  return shown;
}
const wait = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(300); }); };
const lines = (shown: Element) => [...shown.querySelectorAll("p, li li")].map((one) => one.textContent).filter(Boolean);

describe("searching", () => {
  it("says each slot in words, a pile once, and what has no slot", async () => {
    await put(rack, [red[0], at(1, 3)], [red[1], at(1, 1)], [red[2], at(2, 2, null)], [red[3], at(2, 2, null)]);
    const shown = await search("chateau 2015");
    expect(lines(shown)).toEqual([
      "6 bottles found.", "Château Test, Red 2015", "Test rack: Row 1, column 1", "Test rack: Row 1, column 3", "Test rack: Row 2, column 2 (2 bottles)", "2 bottles in Test kitchen without a slot",
    ]);
    // The picture beside them shows where these are in the rack, all at once.
    expect([...shown.querySelectorAll<HTMLElement>("[aria-hidden] [data-lit]")].map(({ dataset }) => dataset.lit)).toEqual(["1/1", "1/3", "2/2"]);
    const link = new URL(shown.querySelector("a")!.href, "http://test");
    expect([link.pathname, Object.fromEntries(link.searchParams)]).toEqual(["/pilot/storage/unit", { tenantId: server.cellar.tenantId, id: rack, bottle: red[1] }]);
    // Each slot leads to its own bottle, and a pile to one of those in it.
    const led = [...shown.querySelectorAll("a")].map(({ href }) => new URL(href, "http://test").searchParams.get("bottle"));
    expect([led.slice(0, 2), led.length, [red[2], red[3]].includes(led[2]!)]).toEqual([[red[1], red[0]], 3, true]);
  });

  it("shows each rack with its own lights", async () => {
    const other = await command(server, { kind: "create_unit", name: "Wide rack", look: "rack", placeId: kitchen, photo: null, rows: [{ ...plainRow, columns: 6 }, plainRow, plainRow] });
    await put(rack, [red[0], at(1, 3)]);
    await put(other, [red[1], at(3, 1)], [red[2], at(1, 6)]);
    units = await allUnits();
    const shown = await search("red");
    const racks = [...shown.querySelectorAll("li > div")].map((one) => [one.querySelector("a")!.textContent, one.querySelectorAll("[style*='--columns']").length, [...one.querySelectorAll<HTMLElement>("[data-lit]")].map(({ dataset }) => dataset.lit)]);
    expect(racks).toEqual([["Test rack: Row 1, column 3", 2, ["1/3"]], ["Wide rack: Row 1, column 6", 3, ["1/6", "3/1"]]]);
  });

  it("lights only the slots of the wine beside it, in the right one of two racks with one name", async () => {
    const attic = await server.world.addPlace(server.cellar, "Test attic");
    const twin = await command(server, { kind: "create_unit", name: "Test rack", look: "rack", placeId: attic, photo: null, rows: [plainRow, plainRow, plainRow] });
    const [blue] = await server.world.addBottles(server.cellar, kitchen, wine("Blue"), 1);
    const [green] = await server.world.addBottles(server.cellar, attic, wine("Green"), 1);
    await put(rack, [red[0], at(1, 3)], [blue, at(1, 1)]);
    await put(twin, [green, at(3, 4)]);
    units = await allUnits();
    const shown = await search("test");
    const racks = [...shown.querySelectorAll("li > div")].map((one) => [one.querySelectorAll("[style*='--columns']").length, [...one.querySelectorAll<HTMLElement>("[data-lit]")].map(({ dataset }) => dataset.lit)]);
    expect(racks).toEqual([[2, ["1/1"]], [3, ["3/4"]], [2, ["1/3"]]]);
  });

  it("tells the front of an opening from its back, and lights it once", async () => {
    const deep = await command(server, { kind: "create_unit", name: "Deep rack", look: "rack", placeId: kitchen, photo: null, rows: [{ ...plainRow, holds: 2 }] });
    units = await allUnits();
    const [low, high] = [red[0], red[1]].sort();
    await put(deep, [low, at(1, 4, 2)], [high, at(1, 4, 1)]);
    const shown = await search("red");
    expect([...shown.querySelectorAll("a")].map(({ textContent }) => textContent)).toEqual(["Deep rack: Row 1, column 4, front", "Deep rack: Row 1, column 4, back"]);
    expect(shown.querySelectorAll("[data-lit]").length).toBe(1);
  });

  it("names a slot of a rack that was added after the list was read", async () => {
    await put(rack, [red[0], at(1, 3)]);
    units = [];
    const shown = await search("red");
    expect(lines(shown)).toContain("Test rack: Row 1, column 3");
    expect(shown.querySelector("[data-lit]")).toBeNull();
  });

  it("asks nothing before something is typed, and once after the last letter", async () => {
    const shown = await search("  ");
    expect([server.reads, lines(shown)]).toEqual([[], []]);
    for (const text of ["r", "re", "red"]) await fill({ "Find a bottle": text });
    await wait();
    expect(server.reads.map((one) => "text" in one && one.text)).toEqual(["red"]);
    await fill({ "Find a bottle": "" });
    expect(lines(shown)).toEqual([]);
  });

  it("says when nothing matches", async () => {
    expect(lines(await search("white"))).toEqual(["No sealed bottle in this cellar matches that."]);
  });

  it("shows more than one page, and asks again for a page that did not come", async () => {
    await server.world.addBottles(server.cellar, kitchen, wine("Amber"), 60);
    const shown = await search("test");
    expect(lines(shown)).toEqual(["50 or more bottles found.", "Château Test, Amber 2015", "50 or more bottles in Test kitchen without a slot"]);
    server.nextRead = ["lost"];
    await click(button("Show more"));
    await wait();
    expect([alerts().length, lines(shown)[0]]).toEqual([1, "50 or more bottles found."]);
    await click(button("Try again"));
    await wait();
    expect(alerts()).toEqual([]);
    // The button is gone after the last page, and the first new wine has the focus.
    expect([document.activeElement?.tagName, document.activeElement?.querySelector("p")?.textContent]).toEqual(["LI", "Château Test, Red 2015"]);
    expect(lines(shown)).toEqual(["66 bottles found.", "Château Test, Amber 2015", "60 bottles in Test kitchen without a slot", "Château Test, Red 2015", "6 bottles in Test kitchen without a slot"]);
  });
});

describe("a search that goes on", () => {
  it("starts at the first page when the same words are typed again", async () => {
    await server.world.addBottles(server.cellar, kitchen, wine("Amber"), 60);
    const shown = await search("test");
    await click(button("Show more"));
    await wait();
    for (const text of ["test z", "test"]) { await fill({ "Find a bottle": text }); await wait(); }
    expect(lines(shown)[0]).toBe("50 or more bottles found.");
  });

  it("asks again when the account is confirmed again, and shows no old place until then", async () => {
    function Checked() {
      const [check, setCheck] = useState(1);
      return <><button type="button" onClick={() => setCheck((last) => last + 1)}>Come back</button><FindBottle cellar={{ ...server.cellar, check }} units={units} /></>;
    }
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const shown = await mount(<Checked />);
    await fill({ "Find a bottle": "red" });
    await wait();
    await put(rack, [red[0], at(1, 3)]);
    await click(button("Come back"));
    await wait();
    await act(async () => shown.querySelector("a")!.focus());
    await command(server, { kind: "arrange", unitId: rack, expectedVersion: 1, moves: [{ bottleId: red[0], from: { unitId: rack, ...at(1, 3) }, to: at(1, 1) }] });
    let arrive = () => {};
    server.nextRead = [new Promise((done) => { arrive = () => done(null); }), "lost"];
    await click(button("Come back"));
    expect([lines(shown), document.activeElement?.textContent]).toEqual([["Checking where the bottles are…"], "Checking where the bottles are…"]);
    await act(async () => arrive());
    await wait();
    expect(lines(shown)).toContain("Test rack: Row 1, column 1");
    await click(button("Come back"));
    await wait();
    expect(lines(shown)).toEqual(["We couldn’t load this. Check the connection, then try again."]);
    await click(button("Try again"));
    await wait();
    expect(lines(shown)).toContain("Test rack: Row 1, column 1");
  });

  it("shows nothing of the last search once something else is typed, also when its answer comes late", async () => {
    const shown = await search("red");
    await fill({ "Find a bottle": "white" });
    expect(lines(shown)).toEqual(["Looking…"]);
    let arrive = () => {};
    server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    await fill({ "Find a bottle": "test" });
    await wait();
    await fill({ "Find a bottle": "white" });
    await act(async () => arrive());
    expect(lines(shown)).toEqual(["Looking…"]);
    await wait();
    expect(lines(shown)).toEqual(["No sealed bottle in this cellar matches that."]);
  });

  it("is emptied with one press, and the person can type on", async () => {
    const shown = await search("red");
    await click(button("Clear"));
    expect([shown.querySelector("input")!.value, lines(shown), document.activeElement === shown.querySelector("input")]).toEqual(["", [], true]);
    expect(() => button("Clear")).toThrow();
  });

  it("says that nothing came, and not that nothing matches", async () => {
    server.nextRead = ["lost"];
    const shown = await search("red");
    expect(lines(shown)).toEqual(["We couldn’t load this. Check the connection, then try again."]);
  });

  it("is there again when the person comes back to the page, and never for somebody else", async () => {
    await search("red");
    await cleanup();
    const again = await mount(<FindBottle cellar={{ ...server.cellar, check: 1 }} units={units} />);
    await wait();
    expect(lines(again)[0]).toBe("6 bottles found.");
    expect(window.location.search).toBe("");
    await cleanup();
    const other = await mount(<FindBottle cellar={{ ...server.cellar, accountId: crypto.randomUUID(), check: 1 }} units={units} />);
    expect(other.querySelector("input")!.value).toBe("");
  });

  it("asks who is here once when the session has ended, and does not go round in circles", async () => {
    const asked = vi.fn();
    window.addEventListener("terroir:session-changed", asked);
    server.signedIn = null;
    await search("red");
    expect(asked).toHaveBeenCalledTimes(1);
    await click(button("Try again"));
    await wait();
    expect(asked).toHaveBeenCalledTimes(1);
    window.removeEventListener("terroir:session-changed", asked);
  });

  it("finds what was copied from a table, with a tab between the words", async () => {
    const shown = await search("Château Test\tRed");
    expect([alerts(), lines(shown)[0]]).toEqual([[], "6 bottles found."]);
  });

  it("gives no exact number for a wine that the next page can have more of, in any size", async () => {
    await server.world.addBottles(server.cellar, kitchen, wine("Amber"), 40);
    await server.world.addBottles(server.cellar, kitchen, wine("Amber", 1500), 40);
    const shown = await search("amber");
    const loose = lines(shown).filter((line) => line?.includes("without a slot"));
    expect(loose).toHaveLength(2);
    for (const line of loose) expect(line).toMatch(/^\d+ or more bottles in/);
    await click(button("Show more"));
    await wait();
    expect(lines(shown).filter((line) => line?.includes("without a slot"))).toEqual(["40 bottles in Test kitchen without a slot", "40 bottles in Test kitchen without a slot"]);
  });

  it("says which rack it is when two have the same name, also when only one has the wine", async () => {
    const attic = await server.world.addPlace(server.cellar, "Test attic");
    const twin = await command(server, { kind: "create_unit", name: "Test rack", look: "rack", placeId: attic, photo: null, rows: [plainRow] });
    const [up] = await server.world.addBottles(server.cellar, attic, wine("Blue"), 1);
    await put(rack, [red[0], at(1, 3)]);
    await put(twin, [up, at(1, 3)]);
    units = await allUnits();
    expect(lines(await search("blue"))).toContain("Test rack in Test attic: Row 1, column 3");
    await cleanup();
    expect(lines(await search("test"))).toEqual(expect.arrayContaining(["Test rack in Test attic: Row 1, column 3", "Test rack in Test kitchen: Row 1, column 3"]));
  });

  it("shows no old rows of the same words when the person looked for something else in between", async () => {
    await put(rack, [red[0], at(1, 3)]);
    const shown = await search("red");
    await command(server, { kind: "arrange", unitId: rack, expectedVersion: 1, moves: [{ bottleId: red[0], from: { unitId: rack, ...at(1, 3) }, to: at(1, 1) }] });
    let arrive = () => {};
    server.nextRead = [new Promise(() => {}), new Promise((done) => { arrive = () => done(null); })];
    for (const text of ["white", "red"]) { await fill({ "Find a bottle": text }); await wait(); }
    expect(lines(shown)).toEqual(["Checking where the bottles are…"]);
    await act(async () => arrive());
    await wait();
    expect(lines(shown)).toContain("Test rack: Row 1, column 1");
  });

  it.each(["Show more", "Try again"])("keeps the focus near when %s goes because the account is checked again", async (name) => {
    await server.world.addBottles(server.cellar, kitchen, wine("Amber"), 60);
    let again = () => {};
    function Checked() {
      const [check, setCheck] = useState(1);
      again = () => setCheck((last) => last + 1);
      return <FindBottle cellar={{ ...server.cellar, check }} units={units} />;
    }
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await mount(<Checked />);
    await fill({ "Find a bottle": "test" });
    await wait();
    if (name === "Try again") {
      server.nextRead = ["lost"];
      await click(button("Show more"));
      await wait();
    }
    await act(async () => button(name).focus());
    expect(document.activeElement).toBe(button(name));
    server.nextRead = [new Promise(() => {})];
    await act(async () => again());
    expect(document.activeElement?.textContent).toMatch(/^Checking where the bottles are…$/);
  });

  it("keeps the focus near when Try again starts a check that failed over", async () => {
    let again = () => {};
    function Checked() {
      const [check, setCheck] = useState(1);
      again = () => setCheck((last) => last + 1);
      return <FindBottle cellar={{ ...server.cellar, check }} units={units} />;
    }
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await mount(<Checked />);
    await fill({ "Find a bottle": "red" });
    await wait();
    server.nextRead = ["lost"];
    await act(async () => again());
    await wait();
    await act(async () => button("Try again").focus());
    await click(button("Try again"));
    await wait();
    expect(document.activeElement?.textContent).toMatch(/^6 bottles found\.$/);
  });

  it("puts the focus on the reason when Try again fails too after a check that failed", async () => {
    let again = () => {};
    function Checked() {
      const [check, setCheck] = useState(1);
      again = () => setCheck((last) => last + 1);
      return <FindBottle cellar={{ ...server.cellar, check }} units={units} />;
    }
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await mount(<Checked />);
    await fill({ "Find a bottle": "red" });
    await wait();
    server.nextRead = ["lost", "lost"];
    await act(async () => again());
    await wait();
    await act(async () => button("Try again").focus());
    await click(button("Try again"));
    await wait();
    expect(document.activeElement?.getAttribute("role")).toBe("alert");
  });

  it("still says which rack it is when one of them was renamed between two pages", async () => {
    const attic = await server.world.addPlace(server.cellar, "Test attic");
    const twin = await command(server, { kind: "create_unit", name: "Test rack", look: "rack", placeId: attic, photo: null, rows: [plainRow] });
    const [down] = await server.world.addBottles(server.cellar, kitchen, wine("Amber"), 1);
    const [up] = await server.world.addBottles(server.cellar, attic, wine("Amber"), 1);
    await server.world.addBottles(server.cellar, kitchen, wine("Green"), 55);
    const [last] = await server.world.addBottles(server.cellar, attic, wine("White"), 1);
    await put(rack, [down, at(1, 3)]);
    await put(twin, [up, at(1, 3)], [last, at(1, 4)]);
    units = await allUnits();
    const shown = await search("test");
    const { rows, look, place, unitVersion } = units.find(({ unitId }) => unitId === twin)!;
    await command(server, { kind: "change_unit", unitId: twin, expectedVersion: unitVersion, name: "New rack", look, placeId: place.placeId, photo: null, rows: rows.map((row, from) => ({ ...row, from: { row: from + 1, shift: 0 } })), takesOut: 0 });
    await click(button("Show more"));
    await wait();
    expect(lines(shown)).toEqual(expect.arrayContaining(["Test rack in Test attic: Row 1, column 3", "Test rack in Test kitchen: Row 1, column 3", "New rack: Row 1, column 4"]));
  });

  it("says which rack it is also when the one with the same name was added after the list was read", async () => {
    const attic = await server.world.addPlace(server.cellar, "Test attic");
    const twin = await command(server, { kind: "create_unit", name: "Test rack", look: "rack", placeId: attic, photo: null, rows: [plainRow] });
    const [up] = await server.world.addBottles(server.cellar, attic, wine("Blue"), 1);
    await put(twin, [up, at(1, 3)]);
    expect(lines(await search("blue"))).toContain("Test rack in Test attic: Row 1, column 3");
  });
});

describe("the page of the rack that it leads to", () => {
  async function open(bottle: string) {
    page.query = String(new URLSearchParams({ tenantId: server.cellar.tenantId, id: rack, bottle }));
    const shown = await mount(<UnitDetail />);
    await settle();
    return shown;
  }
  const lit = () => [...document.querySelectorAll<HTMLElement>("[data-lit]")].map((one) => one.dataset.opening);

  it("lights the slot, goes there and says which one it is", async () => {
    await put(rack, [red[0], at(1, 3)], [red[1], at(1, 1)]);
    const shown = await open(red[0]);
    expect(lit()).toEqual(["1/3"]);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Row 1, column 3: Château Test, Red 2015. The bottle you looked for is here");
    expect(shown.textContent).toContain("Château Test, Red 2015 is in Row 1, column 3. That slot is lit.");
  });

  /** What is hidden takes no focus in a browser. */
  function asInBrowser() {
    const focus = HTMLElement.prototype.focus;
    return vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, options) { if (!this.closest("[hidden]")) focus.call(this, options); });
  }
  it.each([["the slot", true], ["the words that it isn't here", false]])("goes to %s also when the rack came while the page was held", async (_, here) => {
    if (here) await put(rack, [red[0], at(1, 3)]);
    const spy = asInBrowser();
    let arrive = () => {};
    server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    const shown = await open(red[0]);
    server.workspaces = () => { throw new TypeError("Failed to fetch"); };
    await comeBack();
    await act(async () => arrive());
    await settle();
    expect([shown.querySelector("#slots-title")!.closest("[hidden]") !== null, document.activeElement]).toEqual([true, document.body]);
    server.workspaces = null;
    await comeBack();
    expect(document.activeElement?.textContent).toBe(here ? "" : "The bottle you looked for has no slot here. Look for it again");
    expect(document.activeElement?.getAttribute("data-opening")).toBe(here ? "1/3" : null);
    spy.mockRestore();
  });

  it.each([
    ["the slot", true, "read"], ["the words that it isn't here", false, "read"], ["the slot", true, "account"], ["the words that it isn't here", false, "account"],
  ] as const)("goes to %s also after Try again (here: %s, lost: the %s)", async (_, here, lost) => {
    if (here) await put(rack, [red[0], at(1, 3)]);
    const spy = asInBrowser();
    let arrive = () => {};
    server.nextRead = [lost === "read" ? "lost" : new Promise((done) => { arrive = () => done(null); })];
    await open(red[0]);
    if (lost === "account") {
      // The rack arrives while nobody can say whose it is.
      server.workspaces = () => { throw new TypeError("Failed to fetch"); };
      await comeBack();
      await act(async () => arrive());
      await settle();
      server.workspaces = null;
    }
    await click(button("Try again"));
    await settle();
    expect(document.activeElement?.textContent).toBe(here ? "" : "The bottle you looked for has no slot here. Look for it again");
    expect(document.activeElement?.getAttribute("data-opening")).toBe(here ? "1/3" : null);
    spy.mockRestore();
  });

  it("lights the bottle's new slot, and leaves someone alone who is busy beside the slots", async () => {
    await put(rack, [red[0], at(1, 3)]);
    await open(red[0]);
    button("Change").focus();
    await command(server, { kind: "arrange", unitId: rack, expectedVersion: 1, moves: [{ bottleId: red[0], from: { unitId: rack, ...at(1, 3) }, to: at(1, 1) }] });
    await comeBack();
    expect([lit(), document.activeElement]).toEqual([["1/1"], button("Change")]);
  });

  it("lights nothing while the slots are read again, nor when that fails", async () => {
    await put(rack, [red[0], at(1, 3)]);
    const shown = await open(red[0]);
    let arrive = () => {};
    server.nextRead = [new Promise((done) => { arrive = () => done("lost"); })];
    await comeBack();
    const nothing = () => { expect(lit()).toEqual([]); expect(shown.textContent).not.toContain("Row 1, column 3."); expect(shown.textContent).not.toContain("has no slot here"); };
    nothing();
    expect(shown.textContent).toContain("Where the bottle is now shows once the slots are loaded again.");
    await act(async () => arrive());
    await settle();
    expect(shown.textContent).toContain("We couldn’t load this. Check the connection, then try again.");
    nothing();
    await click(button("Try again"));
    await settle();
    expect(lit()).toEqual(["1/3"]);
  });

  it("leaves the focus on another slot that the person went to, when the bottle was moved", async () => {
    await put(rack, [red[0], at(1, 3)]);
    await open(red[0]);
    await act(async () => document.querySelector<HTMLElement>('[data-opening="1/4"]')!.focus());
    await command(server, { kind: "arrange", unitId: rack, expectedVersion: 1, moves: [{ bottleId: red[0], from: { unitId: rack, ...at(1, 3) }, to: at(1, 1) }] });
    await comeBack();
    expect([lit(), document.activeElement?.getAttribute("data-opening")]).toEqual([["1/1"], "1/4"]);
  });

  it("follows the bottle to another slot, and says when it has none any more", async () => {
    await put(rack, [red[0], at(1, 3)]);
    await open(red[0]);
    const move = (from: ReturnType<typeof at>, to: ReturnType<typeof at> | null) => command(server, { kind: "arrange", unitId: rack, expectedVersion: 1, moves: [{ bottleId: red[0], from: { unitId: rack, ...from }, to }] });
    await move(at(1, 3), at(1, 1));
    await comeBack();
    expect([lit(), document.activeElement?.getAttribute("data-opening")]).toEqual([["1/1"], "1/1"]);
    await move(at(1, 1), null);
    await comeBack();
    expect(document.activeElement?.textContent).toContain("The bottle you looked for has no slot here.");
  });

  it("puts the light out when the person changes the rack, and leaves the focus on the button", async () => {
    await put(rack, [red[0], at(1, 3)]);
    await open(red[0]);
    await click(button("Change"));
    await settle();
    await click(button("Add a row above"));
    await submit();
    await settle();
    expect([lit(), document.activeElement?.textContent]).toEqual([[], "Change"]);
  });

  it("puts the light out once a slot is pressed", async () => {
    await put(rack, [red[0], at(1, 3)]);
    const shown = await open(red[0]);
    await click(document.querySelector('[data-opening="1/1"]')!);
    await settle();
    expect(lit()).toEqual([]);
    expect(shown.textContent).not.toContain("That slot is lit.");
  });

  it("says when the bottle isn't in it any more, and leads back to the search", async () => {
    const shown = await open(red[0]);
    expect(lit()).toEqual([]);
    expect([document.activeElement?.tagName, document.activeElement?.textContent]).toEqual(["P", "The bottle you looked for has no slot here. Look for it again"]);
    expect([...shown.querySelectorAll("a")].find((one) => one.textContent === "Look for it again")!.getAttribute("href")).toBe(`/pilot/storage?tenantId=${server.cellar.tenantId}`);
  });

  it("keeps the focus on the words when their link goes because the slots are read again", async () => {
    const shown = await open(red[0]);
    const linked = [...shown.querySelectorAll("a")].find((one) => one.textContent === "Look for it again")!;
    await act(async () => linked.focus());
    server.nextRead = [new Promise(() => {})];
    await comeBack();
    expect([linked.isConnected, document.activeElement?.textContent]).toEqual([false, "Where the bottle is now shows once the slots are loaded again."]);
  });
});
