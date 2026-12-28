import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORAGE_REFUSALS, type StorageUnit } from "@/domains/pilot/storage/port";
import { requestPilotVisibilityCheck, requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";
import { wordsFor } from "../parting-words";
import { alerts, button, command, field, fill, plainRow, pretendStorage, settle, submit } from "../storage-test-helpers";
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
    expect(shown.textContent).toContain("We couldn’t load this. Check the connection, then try again.");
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
    await click(field("I took them myself"));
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

describe("until what is saved is on the page", () => {
  const why = () => document.querySelector('[role="alert"]');
  /** Another phone changes the rack while the form is open, and there is no connection when the person wants to see that. */
  async function lostAfterRefusal() {
    await open();
    await press("Change");
    const { rows, place, look } = (await stored())!;
    await command(server, {
      kind: "change_unit", unitId, expectedVersion: 1, name: "Theirs", look, placeId: place.placeId, photo: null, takesOut: 0, rows: rows.map((row) => ({ ...row, from: { row: 1, shift: 0 } })),
    });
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

  it("goes to the reason when it couldn't be read, and once more when the person wants to change something", async () => {
    await lostAfterRefusal();
    expect(why()!.textContent).toBe("We couldn’t load this. Check the connection, then try again.");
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
