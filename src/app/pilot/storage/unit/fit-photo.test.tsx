import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { STORAGE_REFUSALS, type Corners } from "@/domains/pilot/storage/port";
import { requestPilotVisibilityCheck, requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";
import { START } from "../photo-fit";
import { alerts, button, command, plainRow, pretendStorage, settle } from "../storage-test-helpers";
import { UnitDetail } from "./unit-detail";

const page = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/storage/unit", useRouter: () => ({}), useSearchParams: () => new URLSearchParams(page.query) }));

const FIT = "Fit the slots to the photo";
/** With these the picture is wider than high: from -3800 to 10800 across, and from -800 to 10800 down. */
const WIDE: Corners = [{ x: -3000, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 8000 }, { x: -3000, y: 8000 }];
const FITTED: Corners = [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 8000 }, { x: 0, y: 8000 }];
let server: Awaited<ReturnType<typeof pretendStorage>>;
let [unitId, mediaId, kitchen] = ["", "", ""];
let bottles: string[];
let shown: HTMLElement;

/** A rack with two rows of two. The upper left opening has one of two bottles, the lower right one is full. */
beforeEach(async () => {
  server = await pretendStorage();
  kitchen = await server.world.addPlace(server.cellar, "Test kitchen");
  bottles = await server.world.addBottles(server.cellar, kitchen, { producerName: "Test producer", wineName: "Test wine", vintageKind: "non_vintage", vintageYear: null, volumeMl: 750 }, 2);
  mediaId = await server.world.addPhoto(server.cellar.accountId);
  // The picture is 1160 pixels wide and high, so that a pixel is ten of a corner's numbers when no corner lies outside the photo.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ x: 100, y: 200, width: 1160, height: 1160 }));
});
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
Element.prototype.scrollIntoView = vi.fn();
const rows = [{ ...plainRow, columns: 2, holds: 2 }, { ...plainRow, columns: 2, missing: [1], height: 20 }];
async function open(corners: Corners | null, bottle?: string) {
  unitId = await command(server, { kind: "create_unit", name: "Test rack", look: "fridge", placeId: kitchen, rows, photo: { mediaId, description: "The door is open", corners } });
  await command(server, { kind: "arrange", unitId, expectedVersion: 1, moves: [{ bottleId: bottles[0], from: null, to: { row: 1, column: 1, place: 1 } }, { bottleId: bottles[1], from: null, to: { row: 2, column: 2, place: 1 } }] });
  page.query = String(new URLSearchParams({ tenantId: server.cellar.tenantId, id: unitId, ...(bottle ? { bottle } : {}) }));
  shown = await mount(<UnitDetail />);
  await settle();
}
const press = async (words: string) => { await click(button(words)); await settle(); };
/** Opens the part that fits the slots, and waits until the press that opened it can't be the first of two. */
async function fit(corners: Corners | null = null) {
  await open(corners);
  await press(FIT);
  const start = performance.now() + 1_000;
  vi.spyOn(performance, "now").mockImplementation(() => start);
}
const named = (words: string) => document.querySelector<HTMLElement>(`button[aria-label="${words}"]`)!;
const corner = (which: number) => document.querySelector<HTMLElement>(`[data-corner="${which}"]`)!;
const chosen = () => document.querySelector('[data-corner][aria-pressed="true"]')?.getAttribute("aria-label");
const says = () => [...document.querySelectorAll('[role="status"]')].map((one) => one.textContent).filter(Boolean);
const point = (type: string, target: Element, clientX: number, clientY: number, more = {}) => act(async () => { target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientX, clientY, ...more })); });
async function drag(which: number, [fromX, fromY]: [number, number], ...to: [number, number][]) {
  await point("pointerdown", corner(which), fromX, fromY);
  for (const [x, y] of to) await point("pointermove", corner(which), x, y);
  await point("pointerup", corner(which), ...to.at(-1)!);
}
const tap = (target: Element, clientX: number, clientY: number, detail = 1) => act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX, clientY, detail })); });
const picture = () => shown.querySelector("img")!.parentElement!;
const key = (which: number, name: string, more = {}) => act(async () => { corner(which).dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...more })); });
async function saved(): Promise<Corners | null | undefined> {
  await press("Save");
  const { command: last } = server.sent.at(-1)!;
  return last.kind === "change_unit" ? last.photo?.corners : undefined;
}
/** Another phone changes the unit, with or without its photo. */
const elsewhere = (photo: { mediaId: string; description: string; corners: Corners | null } | null) => command(server, { kind: "change_unit", unitId, expectedVersion: 1, name: "Theirs", look: "rack", placeId: kitchen, photo, takesOut: 0, rows: rows.map((row, index) => ({ ...row, from: { row: index + 1, shift: 0 } })) });
const lose = () => act(async () => { shown.querySelector("img")!.dispatchEvent(new Event("error")); });
const place = (which: number) => [corner(which).style.left, corner(which).style.top];
/** An answer that comes when the test says so, or never comes. */
function later() {
  let arrive = () => {};
  const answer = new Promise<"done but lost">((resolve) => { arrive = () => resolve("done but lost"); });
  return { answer, arrive };
}
const moved = (which: number, x: number, y: number) => START.map((one, index) => (index === which ? { x, y } : one));

it("shows the slots with their bottles on the photo, and lights the one that was looked for", async () => {
  await open(FITTED, bottles[1]);
  const spots = [...shown.querySelectorAll<HTMLElement>("[data-spot]")];
  expect(spots.map(({ dataset, style }) => [dataset.spot, dataset.look, dataset.lit, style.left, style.top])).toEqual([
    ["1/1", "part", undefined, "20%", "13.333333333333334%"], ["1/2", "empty", undefined, "60%", "13.333333333333334%"], ["2/2", "full", "true", "60%", "53.333333333333336%"],
  ]);
  // The slots above say it in words, and the photo keeps its own.
  expect(spots[0].closest("[aria-hidden]")).not.toBeNull();
  expect(shown.querySelector("img")!.getAttribute("alt")).toBe("The door is open");
  await click(shown.querySelector('[data-opening="1/1"]')!);
  expect(shown.querySelector("[data-lit]")).toBeNull();
});

it("lights no slot on the photo while the page can't say where the bottle is now", async () => {
  await open(FITTED, bottles[1]);
  await command(server, { kind: "arrange", unitId, expectedVersion: 1, moves: [{ bottleId: bottles[1], from: { unitId, row: 2, column: 2, place: 1 }, to: { row: 1, column: 2, place: 1 } }] });
  const lit = () => [...shown.querySelectorAll<HTMLElement>("[data-lit]")].map(({ dataset }) => dataset.opening ?? dataset.spot);
  expect(lit()).toEqual(["2/2", "2/2"]);
  server.nextRead = ["lost"];
  await act(async () => requestPilotVisibilityCheck());
  await settle();
  expect(lit()).toEqual([]);
  await press("Try again");
  expect(lit()).toEqual(["1/2", "1/2"]);
});

it("lights no other slot of the same row", async () => {
  await open(FITTED, bottles[0]);
  expect([...shown.querySelectorAll<HTMLElement>("[data-spot][data-lit]")].map(({ dataset }) => dataset.spot)).toEqual(["1/1"]);
});

it("shows only the photo until somebody has fitted the slots", async () => {
  await open(null);
  expect([shown.querySelectorAll("img").length, shown.querySelector("[data-spot]")]).toEqual([1, null]);
});

it("shows no slots without the photo under them", async () => {
  await open(FITTED);
  await act(async () => { shown.querySelector("img")!.dispatchEvent(new Event("error")); });
  await act(async () => { shown.querySelector("img")!.dispatchEvent(new Event("error")); });
  expect([shown.textContent!.includes("This photo can’t be shown right now. The door is open"), shown.querySelector("[data-spot]")]).toEqual([true, null]);
});

it("saves the corners that were dragged, and nothing else about the unit changes", async () => {
  await fit();
  expect(document.activeElement?.textContent).toBe(FIT);
  // There is nothing to take off yet.
  expect(() => button("Take the slots off the photo")).toThrow();
  // The finger can be anywhere on the corner: it moves by as much as the finger does.
  await drag(2, [1090, 1175], [1000, 1100], [990, 1075]);
  expect([chosen(), says()]).toEqual(["Bottom right corner", ["Bottom right corner: 80.0% across and 80.0% down."]]);
  expect(await saved()).toEqual(moved(2, 8000, 8000));
  expect(server.sent.at(-1)!.command).toEqual({
    kind: "change_unit", unitId, expectedVersion: 1, name: "Test rack", look: "fridge", placeId: kitchen, photo: { mediaId, description: "The door is open", corners: moved(2, 8000, 8000) },
    rows: rows.map((row, index) => ({ ...row, from: { row: index + 1, shift: 0 } })), takesOut: 0,
  });
  expect(says()).toEqual(["Your changes are saved."]);
  expect(document.activeElement).toBe(button(FIT));
  expect([shown.querySelectorAll("[data-spot]").length, shown.querySelectorAll('[data-look="full"]').length]).toEqual([3, 2]);
});

it("keeps a dragged corner on the screen, and makes more room for the next drag", async () => {
  await fit();
  await drag(3, [280, 1180], [-500, 1180]);
  expect(says()).toEqual(["Bottom left corner: -8.0% across and 90.0% down."]);
  // The picture is 124 numbers wide for each ten pixels now.
  await drag(3, [180, 1180], [-500, 1180]);
  expect(await saved()).toEqual(moved(3, -1600, 9000));
});

it("lays the photo, the rings and the edges of the slots where the corners say, in a picture of any shape", async () => {
  await fit(WIDE);
  const share = (style: CSSStyleDeclaration, ...names: ("left" | "top" | "width" | "height")[]) => names.map((name) => Number(parseFloat(style[name]).toFixed(2)));
  expect(share(shown.querySelector("img")!.style, "left", "top", "width", "height")).toEqual([26.03, 6.9, 68.49, 86.21]);
  expect(parseFloat(picture().style.aspectRatio)).toBeCloseTo((14_600 * 1536) / (11_600 * 2048), 5);
  expect(picture().style.maxWidth).toMatch(/70dvh \* 0\.94/);
  const ring = shown.querySelector<HTMLElement>('[data-spot="1/1"]')!;
  expect(share(ring.style, "left", "top", "width")).toEqual([24.32, 18.39, 17.05]);
  // The corner still goes as far as the finger does.
  await drag(1, [500, 500], [616, 616]);
  expect(says()).toEqual(["Top right corner: 94.6% across and 11.6% down."]);
  await point("pointerdown", picture(), 1144, 316);
  await tap(picture(), 1144, 316);
  expect(await saved()).toEqual([WIDE[0], { x: 9340, y: 360 }, WIDE[2], WIDE[3]]);
});

it("moves the rings, the shade and the line above row 1 with a corner", async () => {
  await fit(FITTED);
  const ring = shown.querySelector<HTMLElement>('[data-spot="1/1"]')!;
  const line = [...picture().querySelectorAll<HTMLElement>("span")].find(({ style }) => style.rotate)!;
  const now = () => [ring.style.left, line.style.left, line.style.width];
  const before = now();
  const shade = picture().querySelector<HTMLElement>('[style*="polygon"]')!;
  expect(shade.style.clipPath).toContain("0% 0%, 80% 0%, 80% 80%, 0% 80%, 0% 0%");
  await key(0, "ArrowRight", { shiftKey: true });
  for (const [index, one] of now().entries()) expect(one).not.toBe(before[index]);
  expect(shade.style.clipPath).toContain("5% 0%, 80% 0%, 80% 80%, 0% 80%, 5% 0%");
  // On the screen the photo is higher than wide, so the line is steeper than the numbers of the corners.
  for (let step = 0; step < 4; step += 1) await key(1, "ArrowDown", { shiftKey: true });
  expect(parseFloat(line.style.rotate)).toBeCloseTo(Math.atan2(2000 * 2048, 7500 * 1536), 5);
});

it("follows the finger when the page scrolls under it, for as long as it has the finger", async () => {
  await fit();
  const capture = corner(0).setPointerCapture = vi.fn();
  await point("pointerdown", corner(0), 280, 380);
  expect(capture).toHaveBeenCalledWith(1);
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(DOMRect.fromRect({ x: 100, y: 100, width: 1160, height: 1160 }));
  await point("pointermove", corner(0), 280, 380);
  await point("lostpointercapture", corner(0), 280, 380);
  await point("pointermove", corner(0), 480, 580);
  expect(await saved()).toEqual(moved(0, 1000, 2000));
});

it("has no sign for a corner that is as good as on the edge", async () => {
  await fit(FITTED);
  await drag(0, [180, 280], [179.7, 280]);
  expect(says()).toEqual(["Top left corner: 0.0% across and 0.0% down."]);
});

it("moves with one finger only, and not with another button of the mouse", async () => {
  await fit();
  await point("pointerdown", corner(0), 280, 380, { button: 2 });
  await point("pointermove", corner(0), 380, 480);
  await point("pointerdown", corner(0), 280, 380);
  await point("pointerdown", corner(1), 1080, 380, { pointerId: 2 });
  await point("pointermove", corner(1), 980, 480, { pointerId: 2 });
  await point("pointermove", corner(0), 290, 390);
  await point("pointerup", corner(1), 980, 480, { pointerId: 2 });
  await point("pointercancel", corner(0), 290, 390);
  await point("pointermove", corner(0), 480, 580);
  expect(await saved()).toEqual(moved(0, 1100, 1100));
});

it("sends the chosen corner to where the photo is pressed, but not at the end of a drag", async () => {
  await fit();
  await click(corner(1));
  await tap(picture(), 1000, 350);
  expect(says()).toEqual(["Top right corner: 82.0% across and 7.0% down."]);
  await point("pointerdown", corner(1), 1000, 350);
  await point("pointermove", corner(1), 1010, 350);
  await point("pointerup", corner(1), 1010, 350);
  await tap(picture(), 700, 350);
  expect(says()).toEqual(["Top right corner: 83.0% across and 7.0% down."]);
  // A new press on the photo is one again.
  await point("pointerdown", picture(), 1000, 400);
  await tap(picture(), 1000, 400);
  expect(await saved()).toEqual(moved(1, 8200, 1200));
});

it("leaves a corner where it is when the slots would fold over each other, and says so", async () => {
  await fit();
  await tap(picture(), 1200, 1300);
  expect(says()).toEqual(["The top left corner can’t go there: the slots would fold over each other."]);
  const refusal = shown.querySelector('[role="status"] span');
  await tap(picture(), 1200, 1300);
  // A screen reader hears it again.
  expect([says().length, shown.querySelector('[role="status"] span') === refusal]).toEqual([1, false]);
  // A drag stops at the last place that it can have, and says why. When the finger comes back, all is well.
  await drag(0, [280, 380], [380, 480], [1200, 1300]);
  expect(says()).toEqual(["The top left corner can’t go there: the slots would fold over each other."]);
  await drag(0, [380, 480], [1200, 1300], [390, 480]);
  expect(says()).toEqual(["Top left corner: 21.0% across and 20.0% down."]);
  expect(await saved()).toEqual(moved(0, 2100, 2000));
});

it("moves nothing for a press without a place, as a screen reader can send it", async () => {
  await fit();
  await tap(picture(), 0, 0, 0);
  expect([says(), place(0)]).toEqual([[], [`${(1800 / 11_600) * 100}%`, `${(1800 / 11_600) * 100}%`]]);
});

it("moves a corner with the arrow keys and with the buttons", async () => {
  await fit();
  for (const name of ["ArrowRight", "ArrowDown", "ArrowDown"]) await key(2, name);
  await key(2, "ArrowLeft", { shiftKey: true });
  await key(2, "ArrowUp", { altKey: true });
  await key(2, "a");
  // The page doesn't scroll with it, but Alt and an arrow stay the browser's.
  const taken = (more = {}) => { const event = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true, ...more }); corner(2).dispatchEvent(event); return event.defaultPrevented; };
  await act(async () => { expect([taken({ altKey: true }), taken()]).toEqual([false, true]); });
  await key(2, "ArrowUp");
  expect(document.getElementById(corner(2).getAttribute("aria-describedby")!)!.textContent).toContain("arrow keys");
  const group = named("Move the bottom right corner up").closest('[role="group"]')!;
  expect(document.getElementById(group.getAttribute("aria-labelledby")!)!.textContent).toBe("Bottom right corner");
  expect([chosen(), says()]).toEqual(["Bottom right corner", ["Bottom right corner: 85.5% across and 91.0% down."]]);
  for (const way of ["left", "up", "up", "right", "right", "down"]) await click(named(`Move the bottom right corner ${way}`));
  expect(await saved()).toEqual(moved(2, 8600, 9050));
});

it("turns the slots for a photo that lies on its side, starts again, and takes them off", async () => {
  await fit(FITTED);
  let turns: string[] = [];
  for (let turn = 0; turn < 4; turn += 1) {
    await press("Turn the slots");
    turns = [...turns, ...says() as string[]];
  }
  expect(turns).toEqual(["right side", "bottom", "left side", "top"].map((side) => `Row 1 runs along the ${side} of the photo now.`));
  await press("Start again");
  expect(says()).toEqual(["The corners are back where they start."]);
  await press("Turn the slots");
  expect(corner(0).style.left).toBe(corner(1).style.left);
  expect(await saved()).toEqual([START[1], START[2], START[3], START[0]]);
  await press(FIT);
  await press("Take the slots off the photo");
  expect(server.sent.at(-1)!.command).toMatchObject({ photo: { mediaId, corners: null } });
  expect([shown.querySelector("[data-spot]"), says()]).toEqual([null, ["Your changes are saved."]]);
});

it("saves nothing over a change from another phone, and shows that one then", async () => {
  await fit(FITTED);
  await key(0, "ArrowRight");
  await elsewhere(null);
  await press("Save");
  expect(alerts()).toEqual([STORAGE_REFUSALS.STORAGE_UNIT_STALE.message]);
  expect(document.activeElement?.getAttribute("role")).toBe("alert");
  await act(async () => { requestWorkspaceNavigation("/pilot"); });
  expect(alerts()).toContain("This was changed after you opened it, so it can’t be saved. Press See what is saved before you leave.");
  await press("See what is saved");
  expect([shown.querySelector("h1")!.textContent, shown.querySelector("img")]).toEqual(["Theirs", null]);
  // The button that had the focus went with the photo.
  expect(document.activeElement).toBe(button("Change"));
});

it("gives the focus to another button when the photo is gone before the person cancels", async () => {
  await fit(FITTED);
  await elsewhere(null);
  await act(async () => requestPilotVisibilityCheck());
  await settle();
  await press("Cancel");
  expect(document.activeElement).toBe(button("Change"));
});

it("can't be opened while the page still reads what is saved, and says why when that fails", async () => {
  await fit(FITTED);
  await key(0, "ArrowRight");
  await elsewhere({ mediaId, description: "The door is open", corners: null });
  await press("Save");
  const { answer, arrive } = later();
  server.nextRead = [answer];
  await press("See what is saved");
  expect(button(FIT).getAttribute("aria-disabled")).toBe("true");
  await press(FIT);
  expect(corner(0)).toBeNull();
  arrive();
  await settle();
  expect(document.activeElement?.matches("[data-why]")).toBe(true);
  await press("Try again");
  expect(button(FIT).getAttribute("aria-disabled")).toBeNull();
});

it("sends exactly the same again when nobody knows whether it was saved", async () => {
  await fit();
  await key(0, "ArrowRight");
  server.next = ["done but lost"];
  await press("Save");
  const before = place(0);
  expect(corner(0).closest("fieldset")!.disabled).toBe(true);
  await tap(picture(), 400, 500);
  await drag(0, [285, 380], [380, 480]);
  expect(place(0)).toEqual(before);
  await act(async () => { requestWorkspaceNavigation("/pilot"); });
  expect(alerts()).toContain("We don’t know if this was saved. Send it again, or press See what is saved, before you leave.");
  await press("Send again");
  const [first, second] = server.sent;
  expect(second).toEqual(first);
  expect(says()).toEqual(["Your changes are saved."]);
});

it("keeps the corners as they were sent, and the person on the page, until the answer is there", async () => {
  await fit(FITTED);
  const { answer, arrive } = later();
  server.next = [answer];
  await point("pointerdown", corner(0), 180, 280);
  await point("pointermove", corner(0), 180, 280);
  await click(button("Take the slots off the photo"));
  const before = place(0);
  // The finger was still on the corner, and then another one takes hold of the next.
  await point("pointermove", corner(0), 380, 480);
  await point("pointerup", corner(0), 380, 480);
  const words = says();
  await drag(1, [980, 280], [900, 300]);
  expect([chosen(), says(), place(0)]).toEqual(["Top left corner", words, before]);
  expect(place(1)).toEqual([`${(8800 / 11_600) * 100}%`, `${(800 / 11_600) * 100}%`]);
  expect((button("Cancel") as HTMLButtonElement).disabled).toBe(true);
  await act(async () => { expect(requestWorkspaceNavigation("/pilot")).toBe(false); });
  expect(alerts()).toEqual(["This is still being sent. Wait for the answer before you leave."]);
  arrive();
  await settle();
  // Nobody knows whether they are off now, though no corner was moved.
  expect(button("See what is saved")).not.toBeNull();
  await act(async () => { expect(requestWorkspaceNavigation("/pilot")).toBe(false); });
});

it("says where the first row runs by the shape on the screen, where the photo is higher than wide", async () => {
  await fit([{ x: 3000, y: 1000 }, { x: 7000, y: 3200 }, { x: 5000, y: 3700 }, { x: 1000, y: 1500 }]);
  await press("Turn the slots");
  expect(says()).toEqual(["Row 1 runs along the bottom of the photo now."]);
});

it("can't be cleared away while the corners are being sent, because the answer would have nobody to tell", async () => {
  await fit(FITTED);
  await key(0, "ArrowDown");
  const { answer, arrive } = later();
  server.next = [answer];
  await click(button("Save"));
  server.workspaces = () => { throw new TypeError("no connection"); };
  await act(async () => requestPilotVisibilityCheck());
  await settle();
  expect(() => button("Clear what I typed")).toThrow();
  server.workspaces = null;
  await press("Try again");
  arrive();
  await settle();
  expect(alerts()).toHaveLength(1);
});

it("has the way to put right what stands against a save", async () => {
  await fit(FITTED);
  server.next = [Response.json({ code: "PEOPLE_CONSENT_NEEDED", message: "x" }, { status: 403 })];
  await press("Save");
  const link = document.querySelector<HTMLAnchorElement>('[role="alert"] a')!;
  expect([link.getAttribute("href"), link.textContent]).toEqual(["/pilot/people/me", "Open your profile (opens a new tab)"]);
});

it("leaves the focus on a slot when the photo goes while the person is busy there", async () => {
  await fit(FITTED);
  await press("Cancel");
  await elsewhere(null);
  const slot = document.querySelector<HTMLElement>('[data-opening="1/1"]')!;
  slot.focus();
  await act(async () => requestPilotVisibilityCheck());
  await settle();
  expect([shown.querySelector("img"), document.activeElement]).toEqual([null, slot]);
});

it("shows the answer also when the photo is lost while it is being sent", async () => {
  await fit(FITTED);
  await elsewhere(null);
  const { answer, arrive } = later();
  server.next = [answer.then(() => null as never)];
  await click(button("Take the slots off the photo"));
  await lose();
  expect([alerts(), (button("Cancel") as HTMLButtonElement).disabled]).toEqual([[], true]);
  arrive();
  await settle();
  expect(alerts()).toEqual([STORAGE_REFUSALS.STORAGE_UNIT_STALE.message]);
});

it("stays with the photo that the person fits when the page reads another one meanwhile", async () => {
  await fit(FITTED);
  await key(0, "ArrowRight");
  await elsewhere(null);
  server.reads = [];
  await act(async () => requestPilotVisibilityCheck());
  await settle();
  expect(server.reads.map(({ view }) => view)).toEqual(["unit"]);
  expect(corner(0).style.left).toBe(`${(850 / 11_600) * 100}%`);
  await press("Save");
  expect(alerts()).toEqual([STORAGE_REFUSALS.STORAGE_UNIT_STALE.message]);
});

it("says that the photo is lost, and has a way back", async () => {
  await fit();
  await point("pointerdown", corner(0), 280, 380);
  await lose();
  expect(alerts()).toEqual(["This photo can’t be shown right now, so the slots can’t be fitted to it."]);
  await press("Try again");
  // The corners went away under the finger, and the next drag is a new one.
  await drag(0, [280, 380], [290, 380]);
  expect(says()).toEqual(["Top left corner: 11.0% across and 10.0% down."]);
  await lose();
  await act(async () => { expect(requestWorkspaceNavigation("/pilot")).toBe(false); });
  expect(alerts()).toContain("This isn’t saved yet. Try again, or cancel, before you leave.");
  server.reads = [];
  await press("Cancel");
  expect([document.activeElement, server.reads]).toEqual([button(FIT), []]);
});

it("holds a link while corners were moved, and says why", async () => {
  await fit();
  expect(requestWorkspaceNavigation("/pilot")).toBe(true);
  await key(0, "ArrowRight");
  await act(async () => { expect(requestWorkspaceNavigation("/pilot")).toBe(false); });
  expect(alerts()).toEqual(["This isn’t saved yet. Save it, or cancel, before you leave."]);
  await press("Cancel");
  expect([requestWorkspaceNavigation("/pilot"), server.sent]).toEqual([true, []]);
});

it("drops the corners when the account can't be confirmed and the person says so", async () => {
  await fit();
  await key(0, "ArrowRight");
  server.workspaces = () => { throw new TypeError("no connection"); };
  await act(async () => requestPilotVisibilityCheck());
  await settle();
  expect(requestWorkspaceNavigation("/pilot")).toBe(false);
  await press("Clear what I typed");
  expect(requestWorkspaceNavigation("/pilot")).toBe(true);
});

it("makes the picture small again with Start again, and does nothing with the second half of a double tap on it", async () => {
  await fit(WIDE);
  await press("Start again");
  expect(place(0)[0]).toBe(`${(1800 / 11_600) * 100}%`);
  // Another button lies under the finger now.
  await tap(button("Take the slots off the photo"), 0, 0, 2);
  expect(server.sent).toEqual([]);
});

it("does nothing with the second half of the double tap that opened it", async () => {
  await open(null);
  await click(button(FIT));
  await tap(picture(), 400, 500, 2);
  await tap(button("Cancel"), 0, 0, 2);
  expect([corner(0).style.left, says()]).toEqual([`${(1800 / 11_600) * 100}%`, []]);
});

it("goes with a unit that can't be read any more, and doesn't come back by itself", async () => {
  await fit(FITTED);
  await key(1, "ArrowRight");
  server.nextRead = [Response.json({ code: "STORAGE_NOT_FOUND", message: "Gone" }, { status: 404 })];
  await act(async () => requestPilotVisibilityCheck());
  await settle();
  expect([corner(0), alerts(), document.activeElement?.textContent]).toEqual([null, [STORAGE_REFUSALS.STORAGE_NOT_FOUND.message], STORAGE_REFUSALS.STORAGE_NOT_FOUND.message]);
  expect(requestWorkspaceNavigation("/pilot")).toBe(true);
  await press("Try again");
  expect([corner(0), button(FIT).getAttribute("aria-disabled"), requestWorkspaceNavigation("/pilot")]).toEqual([null, null, true]);
});

it("stays closed after a refusal that isn't about the unit, and says nothing of an older change", async () => {
  await open(FITTED);
  await click(document.querySelector<HTMLElement>('[data-opening="2/2"]')!);
  await settle();
  await click([...document.querySelectorAll("dialog button")].find((one) => one.getAttribute("aria-label")?.startsWith("Take "))!);
  await settle();
  expect(server.sent).toHaveLength(1);
  await press(FIT);
  await key(0, "ArrowRight");
  server.nextRead = [Response.json({ code: "PEOPLE_CONSENT_NEEDED", message: "Read the terms first." }, { status: 403 })];
  await act(async () => requestPilotVisibilityCheck());
  await settle();
  expect([corner(0), alerts()]).toEqual([null, ["Read the terms first."]]);
  await press("Try again");
  expect([corner(0), button(FIT).getAttribute("aria-disabled")]).toEqual([null, null]);
});

it("takes the slots off when that is sent again, and not the corners on the screen", async () => {
  await fit(FITTED);
  server.next = ["lost"];
  await press("Take the slots off the photo");
  await press("Send again");
  expect(server.sent[1]).toEqual(server.sent[0]);
  expect([shown.querySelector("[data-spot]"), says()]).toEqual([null, ["Your changes are saved."]]);
  // What is changed next isn't saved yet.
  await press(FIT);
  await key(0, "ArrowRight");
  expect(says()).not.toContain("Your changes are saved.");
});

it("doesn't open again with the second half of a double tap on Cancel", async () => {
  await fit(FITTED);
  await tap(button("Cancel"), 0, 0);
  await tap(button(FIT), 0, 0, 2);
  expect(corner(0)).toBeNull();
});

it("gives the focus to its title when a lost photo is back", async () => {
  await fit(FITTED);
  await lose();
  await press("Try again");
  expect(document.activeElement?.textContent).toBe(FIT);
  await lose();
  expect(document.activeElement?.textContent).toBe("This photo can’t be shown right now, so the slots can’t be fitted to it.");
});
