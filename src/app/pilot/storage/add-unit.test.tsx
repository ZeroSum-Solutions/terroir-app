import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requestPilotVisibilityCheck, requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";
import { StorageList } from "./storage-list";
import { alerts, button, field, fill, pretendStorage, settle, submit, visible, wrong } from "./storage-test-helpers";
import { unitHref } from "./unit-words";

const page = vi.hoisted(() => ({ went: [] as string[], query: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/pilot/storage", useRouter: () => ({ push: (href: string) => { page.went.push(href); } }), useSearchParams: () => new URLSearchParams(page.query),
}));

let server: Awaited<ReturnType<typeof pretendStorage>>;
let kitchen: string;
beforeEach(async () => {
  Object.assign(page, { went: [], query: "" });
  server = await pretendStorage();
  kitchen = await server.world.addPlace(server.cellar, "Test kitchen");
});
afterEach(async () => {
  await cleanup();
  // The page remembers whose it was.
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});

const open = async () => { const shown = await mount(<StorageList />); await settle(); return shown; };
const press = async (words: string) => { await click(button(words)); await settle(); };
const send = async () => { await submit(); await settle(); };
const ADD = "Add a rack, fridge or bin";
const links = () => [...document.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")]);
/** Fills in a rack of 6 by 8. */
const typed = async (more: Record<string, string> = {}) => { await press(ADD); await fill({ Name: "Test rack", Rows: "6", "Openings in a row": "8", ...more }); };
/** The names of what is saved. */
async function saved() {
  const read = await server.world.reader(server.cellar.accountId).read({ view: "units", tenantId: server.cellar.tenantId });
  return read.ok ? read.value.units.map(({ name }) => name) : [];
}
/** Picks a photo, which then is on its way. */
async function pickPhoto() {
  await click(field("I took them myself"));
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { value: [new File(["test photo"], "rack.jpg", { type: "image/jpeg" })] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
}
/** Leaving the tab and coming back. */
const comeBack = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };

describe("adding one", () => {
  it("adds a rack with every row the same, and opens it", async () => {
    await open();
    await typed({ "In each opening": "2" });
    expect(document.querySelector('form [role="status"]')!.textContent).toBe("That makes 96 slots.");
    await send();
    const row = { columns: 8, holds: 2, pile: false, missing: [], height: 10 };
    expect(server.sent.map((one) => one.command)).toEqual([{ kind: "create_unit", name: "Test rack", look: "rack", placeId: kitchen, photo: null, rows: Array(6).fill(row) }]);
    const read = await server.world.reader(server.signedIn).read({ view: "units", tenantId: server.cellar.tenantId });
    expect(page.went).toEqual([unitHref(server.cellar.tenantId, read.ok ? read.value.units[0].unitId : "")]);
  });

  it("adds a bin of piles", async () => {
    await open();
    await typed({ "What it looks like": "diamond", Rows: "1", "Openings in a row": "3", "In each opening": "pile" });
    await fill({ "Most bottles in one pile": "15" });
    await send();
    expect(server.sent[0].command).toMatchObject({ look: "diamond", rows: [{ columns: 3, holds: 15, pile: true }] });
  });

  it("says beside each field what is missing, takes the focus there, and sends nothing", async () => {
    await server.world.addPlace(server.cellar, "Second place");
    await open();
    await press(ADD);
    expect(document.activeElement?.textContent).toBe("Add a rack, fridge or bin");
    await fill({ "In each opening": "pile", Rows: "41", "Openings in a row": "2.5", "Most bottles in one pile": "1" });
    await send();
    expect(["Name", "Where it stands", "Rows", "Openings in a row", "Most bottles in one pile"].map(wrong)).toEqual([
      "Give it a name, such as “Kitchen rack”.", "Choose where it stands.", "Use a whole number from 1 to 40.", "Use a whole number from 1 to 40.", "Use a whole number from 2 to 100.",
    ]);
    expect(document.activeElement).toBe(field("Name"));
    expect(server.sent).toEqual([]);
  });

  it("refuses more slots than a unit can have, and a name that can't be saved", async () => {
    await open();
    await typed({ Rows: "40", "Openings in a row": "40" });
    await send();
    expect(wrong("Rows")).toBe("That makes 1,600 slots. A rack can have up to 1,200 here. Use fewer rows or openings.");
    await fill({ Rows: "2", Name: "Rack \ud83c" });
    await send();
    expect([wrong("Rows"), wrong("Name")]).toEqual([null, "Some characters in this name can’t be saved. Type it again."]);
    expect(server.sent).toEqual([]);
  });

  it("lists places page after page, by their whole path, and chooses none when there are several", async () => {
    for (let n = 0; n < 55; n += 1) await server.world.addPlace(server.cellar, `Shelf ${n}`, kitchen);
    await open();
    await press(ADD);
    const options = [...field("Where it stands").querySelectorAll("option")].map((one) => one.textContent);
    expect(options).toHaveLength(57);
    expect(options).toContain("Test kitchen / Shelf 54");
    expect(field("Where it stands").value).toBe("");
  });

  it("sends the person to the collection when there is no place yet", async () => {
    server.cellars = [{ ...await server.world.addCellar(server.cellar.accountId), name: "Empty cellar" }];
    await open();
    await press(ADD);
    expect(links()).toEqual([["Open your collection", `/pilot/collection?tenantId=${server.cellars[0].tenantId}`]]);
    await press("Cancel");
    expect(document.activeElement).toBe(button(ADD));
  });

  it("has a way back when the places can't be loaded", async () => {
    await open();
    server.nextRead = ["lost"];
    await press(ADD);
    expect(document.activeElement?.textContent).toBe("We couldn’t load this. Check the connection, then try again.");
    await press("Cancel");
    expect(document.activeElement).toBe(button(ADD));
  });

  it("adds the photo with its description, and waits for one that is on its way", async () => {
    await open();
    await typed();
    let arrive = () => {};
    server.upload = new Promise((done) => { arrive = done; });
    await pickPhoto();
    await send();
    expect(server.sent).toEqual([]);
    expect(alerts()).toEqual(["The photo isn’t ready. Wait for it, or do what it says beside it."]);
    await act(async () => arrive());
    await settle();
    await fill({ "What photo 1 shows": "The whole rack" });
    await send();
    const [{ command: sent }] = server.sent;
    expect(sent).toMatchObject({ kind: "create_unit", photo: { description: "The whole rack", corners: null } });
    expect(sent.kind === "create_unit" && await server.world.hasPhoto(sent.photo!.mediaId)).toBe(true);
    expect(page.went).toHaveLength(1);
  });

  it("keeps the request when no answer came, so sending it again adds one rack", async () => {
    await open();
    await typed();
    server.next = ["done but lost"];
    await send();
    expect(alerts()).toEqual(["We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice."]);
    expect(document.activeElement?.textContent).toBe(alerts()[0]);
    expect(document.querySelector("fieldset")!.disabled).toBe(true);
    await press("Send again");
    await settle();
    expect(new Set(server.sent.map(({ operationKey }) => operationKey)).size).toBe(1);
    const read = await server.world.reader(server.signedIn).read({ view: "units", tenantId: server.cellar.tenantId });
    expect(read.ok && read.value.units).toHaveLength(1);
    expect(page.went).toHaveLength(1);
  });

  it("adds no second one while the page of the first is on its way", async () => {
    await open();
    await typed();
    await send();
    expect(button("Added. Opening it…").disabled).toBe(true);
    expect(requestWorkspaceNavigation("/pilot/discovery")).toBe(true);
    expect(alerts()).toEqual([]);
  });

  it("opens nothing when the answer comes after the person has left", async () => {
    await open();
    await typed();
    let arrive = () => {};
    server.next = [new Promise((done) => { arrive = () => done(null); })];
    await submit();
    await cleanup();
    arrive();
    await settle();
    expect(server.sent).toHaveLength(1);
    expect(page.went).toEqual([]);
  });

  it("sends exactly the same again, whatever the page has read since", async () => {
    await open();
    await typed();
    server.next = ["done but lost"];
    await send();
    await server.world.addPlace(server.cellar, "Second place");
    await comeBack();
    await send();
    expect(new Set(server.sent.map((one) => JSON.stringify(one))).size).toBe(1);
    expect([server.sent.length, page.went.length]).toEqual([2, 1]);
  });

  it("shows the list as it is now when the person stops asking", async () => {
    const shown = await open();
    await typed();
    server.next = ["done but lost"];
    await send();
    await press("See what is saved");
    expect(shown.querySelector("li")!.textContent).toContain("Test rack");
    expect(document.activeElement).toBe(button(ADD));
  });

  it("sends once for two presses in one moment", async () => {
    await open();
    await typed();
    await act(async () => { for (let i = 0; i < 2; i += 1) document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await settle();
    expect(server.sent).toHaveLength(1);
  });

  it("keeps what was typed after a refusal, and shows the way to put it right", async () => {
    await open();
    await typed();
    await server.world.standing(server.cellar.accountId, "PEOPLE_NOT_JOINED");
    await send();
    expect(alerts()).toEqual(["From the server.Join (opens a new tab)"]);
    expect(links()).toEqual([["Join (opens a new tab)", "/pilot/people/join"]]);
    await server.world.standing(server.cellar.accountId, null);
    expect(field("Name").value).toBe("Test rack");
    await send();
    expect(page.went).toHaveLength(1);
  });

  it("leaves the focus in the field that is typed in, also after a refusal and a link that was turned away", async () => {
    await open();
    await typed();
    await server.world.standing(server.cellar.accountId, "PEOPLE_NOT_JOINED");
    await send();
    await act(async () => { requestWorkspaceNavigation("/pilot/discovery"); });
    await act(async () => field("Name").focus());
    await fill({ Name: "Test hall" });
    expect(document.activeElement).toBe(field("Name"));
    expect(alerts()).toEqual(["From the server.Join (opens a new tab)"]);
  });

  it("holds a person who would leave typing behind, and says why each time", async () => {
    await open();
    await press(ADD);
    expect(requestWorkspaceNavigation("/pilot/discovery")).toBe(true);
    await fill({ Name: "Test rack" });
    let left = true;
    await act(async () => { left = requestWorkspaceNavigation("/pilot/discovery"); });
    expect(left).toBe(false);
    expect(alerts()).toEqual(["This isn’t saved yet. Add it, or cancel, before you leave."]);
    await act(async () => field("Name").focus());
    await act(async () => { requestWorkspaceNavigation("/pilot/discovery"); });
    expect(document.activeElement).toBe(document.querySelector('[role="alert"]'));
    await press("Cancel");
    expect(requestWorkspaceNavigation("/pilot/discovery")).toBe(true);
  });

  it("says again what is unknown when the person comes back to the form, not that they would leave", async () => {
    await open();
    await typed();
    server.next = ["lost"];
    await send();
    await act(async () => { requestWorkspaceNavigation("/pilot/discovery"); });
    await press("See what is saved");
    await press(ADD);
    expect(alerts()[0]).toContain("Check the connection and send it again.");
  });

  it("says something else to a person who would leave while it is sent, or while nobody knows", async () => {
    const leave = () => act(async () => { requestWorkspaceNavigation("/pilot/discovery"); });
    await open();
    await typed();
    let arrive = () => {};
    server.next = [new Promise((done) => { arrive = () => done("lost"); })];
    await submit();
    await leave();
    expect(alerts()).toEqual(["This is still being sent. Wait for the answer before you leave."]);
    await act(async () => arrive());
    await settle();
    expect(alerts()[0]).toContain("we don’t know if this was saved");
    await leave();
    expect(alerts()).toEqual(["We don’t know if this was saved. Send it again, or press See what is saved, before you leave."]);
  });
});

describe("when the first answer was lost", () => {
  const other = { "a page from in front of the server": new Response("<h1>No</h1>", { status: 403 }), "too many requests": new Response(null, { status: 429 }) };
  it.each(Object.keys(other) as (keyof typeof other)[])("doesn't take %s for an answer about it, so nobody adds a second one", async (what) => {
    await open();
    await typed();
    server.next = ["done but lost", other[what]];
    await send();
    await press("Send again");
    expect(alerts()[0]).toContain("we don’t know if this was saved");
    expect(document.querySelector("fieldset")!.disabled).toBe(true);
    await press("Send again");
    expect([await saved(), page.went.length]).toEqual([["Test rack"], 1]);
  });

  it("lets the person send it again after too many requests", async () => {
    await open();
    await typed();
    server.next = [new Response(null, { status: 429 })];
    await send();
    await press("Send again");
    expect(await saved()).toEqual(["Test rack"]);
  });

  it.each([["as the first answer", false], ["after a lost one", true]])("shows the hourly limit as what it is, %s", async (_, lost) => {
    await open();
    await typed();
    const limit = Response.json({ code: "SAFETY_SLOW_DOWN", message: "Try again later." }, { status: 429 });
    server.next = lost ? ["lost", limit] : [limit];
    await send();
    if (lost) await press("Send again");
    expect([alerts(), document.querySelector("fieldset")!.disabled]).toEqual([["Try again later."], false]);
  });

  it("believes a refusal that comes after the server has looked for the request", async () => {
    await open();
    await typed();
    server.next = ["lost"];
    await send();
    await server.world.standing(server.cellar.accountId, "PEOPLE_NOT_JOINED");
    await press("Send again");
    expect(document.querySelector("fieldset")!.disabled).toBe(false);
    expect(links()).toEqual([["Join (opens a new tab)", "/pilot/people/join"]]);
  });

  it("says that the list is being read, and adds nothing until it is there", async () => {
    const shown = await open();
    await typed();
    server.next = ["done but lost"];
    await send();
    let arrive = () => {};
    server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    await press("See what is saved");
    expect(shown.textContent).toContain("Loading what is saved…");
    expect(shown.textContent).not.toContain("Nothing here yet.");
    await press(ADD);
    expect(visible("form")).toEqual([]);
    await act(async () => arrive());
    await settle();
    expect(shown.querySelector("li")!.textContent).toContain("Test rack");
    expect(shown.textContent).not.toContain("Loading what is saved…");
    await press(ADD);
    expect(visible("form")).toHaveLength(1);
  });
});

describe("when the list doesn’t show what may have been saved", () => {
  it("comes back to the same rack, so one that is saved late is never saved twice", async () => {
    await open();
    await typed();
    server.next = ["lost", "lost"];
    await send();
    await press("See what is saved");
    expect([visible("form"), document.activeElement === button(ADD)]).toEqual([[], true]);
    expect(requestWorkspaceNavigation("/pilot/discovery")).toBe(true);
    await press(ADD);
    expect([visible("form").length, field("Name").value, document.querySelector("fieldset")!.disabled]).toEqual([1, "Test rack", true]);
    expect(document.activeElement).toBe(document.querySelector('[role="alert"]'));
    // A second time round, and then the first one arrives.
    await press("Send again");
    await press("See what is saved");
    await press(ADD);
    await server.world.reader(server.signedIn).run(server.sent[0]);
    await press("Send again");
    expect([await saved(), page.went.length, new Set(server.sent.map((one) => one.operationKey)).size]).toEqual([["Test rack"], 1, 1]);
  });

  it("starts anew once the list shows it, and doesn’t take an older rack of that name for it", async () => {
    await open();
    await typed();
    server.next = [Response.json({ code: "STORAGE_NOT_FOUND", message: "x" }, { status: 404 })];
    await send();
    await press("Cancel");
    await typed();
    await send();
    await cleanup();
    await open();
    await typed();
    server.next = ["lost"];
    await send();
    await press("See what is saved");
    await press(ADD);
    expect(field("Name").value).toBe("Test rack");
    await press("See what is saved");
    await server.world.reader(server.signedIn).run(server.sent.at(-1)!);
    await comeBack();
    await press(ADD);
    expect([field("Name").value, document.querySelector("fieldset")!.disabled]).toEqual(["", false]);
  });

  it("keeps the focus on the page when the list is refused", async () => {
    await open();
    await typed();
    server.next = ["lost"];
    await send();
    await server.world.closeCellar(server.cellar);
    await press("See what is saved");
    expect([alerts().length > 0, document.activeElement === document.body]).toEqual([true, false]);
  });

  it("still doesn’t know after a refusal that comes before the server has looked", async () => {
    await open();
    await typed();
    server.next = ["done but lost", Response.json({ code: "STORAGE_REQUEST_INVALID", message: "x" }, { status: 400 })];
    await send();
    await press("Send again");
    expect(document.querySelector("fieldset")!.disabled).toBe(true);
  });
});

describe("where it can stand", () => {
  const added = "We couldn’t look for new places. Check the connection, then try again.";

  it("says so when it couldn’t look again, and keeps the places from before", async () => {
    await open();
    await typed();
    server.nextRead = [null, "lost"];
    await comeBack();
    if (!alerts().includes(added)) { server.nextRead = ["lost", "lost"]; await comeBack(); }
    expect(alerts()).toContain(added);
    expect(field("Name").value).toBe("Test rack");
    await server.world.addPlace(server.cellar, "Second place");
    await press("Look again");
    expect(alerts()).not.toContain(added);
    expect(field("Where it stands").textContent).toContain("Second place");
  });

  /** Coming back to the tab, with this answer about the places. The list is read in the same moment, so each read of places gets it. */
  async function comeBackTo(answer: () => Response) {
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", (address: string, init?: RequestInit) => (String(address).includes("view=places") ? Promise.resolve(answer()) : real(address, init)));
    await comeBack();
    vi.stubGlobal("fetch", real);
  }
  const lost = () => new Response(null, { status: 502 });
  const closed = () => Response.json({ code: "STORAGE_CELLAR_CLOSED", message: "This cellar is closed." }, { status: 403 });
  /** These places, and no others. */
  const places = (...rows: object[]) => () => Response.json({ version: 1, accountId: server.signedIn, tenantId: server.cellar.tenantId, view: "places", body: { rows, next: null } });
  const hall = { placeId: crypto.randomUUID(), path: ["Test hall"], sealed: 0 };

  it("gives the focus to the choice while it looks again", async () => {
    await open();
    await typed();
    await comeBackTo(lost);
    await act(async () => button("Look again").focus());
    await press("Look again");
    expect(document.activeElement).toBe(field("Where it stands"));
  });

  it("shows the refusal in its own words, and no place any more", async () => {
    const shown = await open();
    await typed();
    await comeBackTo(closed);
    expect(alerts()).toEqual(["This cellar isn't open to this account."]);
    expect(shown.textContent).not.toContain("Test kitchen");
  });

  it("offers no look for places while only the same can be sent again", async () => {
    await open();
    await typed();
    server.next = ["lost"];
    await send();
    await comeBackTo(lost);
    expect(document.querySelector("fieldset")!.disabled).toBe(true);
    expect(() => button("Look again")).toThrow();
  });

  it("keeps the only place as the chosen one when there are more, and what was sent when there are none", async () => {
    await open();
    await typed();
    await server.world.addPlace(server.cellar, "Second place");
    await comeBack();
    expect(field("Where it stands").value).toBe(kitchen);
    server.next = ["lost"];
    await send();
    await comeBackTo(places());
    expect(field("Where it stands").value).toBe(kitchen);
    await press("Send again");
    expect([new Set(server.sent.map((one) => JSON.stringify(one))).size, await saved()]).toEqual([1, ["Test rack"]]);
  });

  it("asks for a new choice when the place is gone, and never takes another one by itself", async () => {
    await open();
    await typed();
    await comeBackTo(places(hall));
    await send();
    expect([wrong("Where it stands"), server.sent]).toEqual(["Choose where it stands.", []]);
    // Also when the first one is back.
    await comeBack();
    expect(field("Where it stands").textContent).toContain("Test kitchen");
    await send();
    expect([wrong("Where it stands"), server.sent]).toEqual(["Choose where it stands.", []]);
  });

  it("keeps the form when the places are refused while it is sent, so one that is saved late is never added twice", async () => {
    await open();
    await typed();
    await pickPhoto();
    await settle();
    let answer = () => {};
    server.next = [new Promise((done) => { answer = () => done("done but lost"); })];
    await send();
    await comeBackTo(closed);
    expect([button("Cancel").disabled, field("Name").value, document.querySelector("form img")]).toEqual([true, "Test rack", expect.anything()]);
    await act(async () => answer());
    await settle();
    await comeBackTo(closed);
    await press("Send again");
    expect([new Set(server.sent.map((one) => JSON.stringify(one))).size, await saved(), page.went]).toEqual([1, ["Test rack"], [expect.any(String)]]);
  });

  it("shows the place that was sent, also when it only became the only one after the typing", async () => {
    const only = { placeId: kitchen, path: ["Test kitchen"], sealed: 0 };
    await server.world.addPlace(server.cellar, "Second place");
    await open();
    await typed();
    await comeBackTo(places(only));
    server.next = ["lost"];
    await send();
    await comeBackTo(places(only, hall));
    expect([server.sent.length, field("Where it stands").value]).toEqual([1, kitchen]);
    await comeBackTo(places());
    expect(field("Where it stands").value).toBe(kitchen);
  });

  it("keeps what was typed when the last place is gone, and says where to add one", async () => {
    await open();
    await typed();
    await comeBackTo(places());
    expect(alerts()).toEqual(["Your collection has no place any more. Add one there, then look again."]);
    expect(field("Name").value).toBe("Test rack");
    await press("Look again");
    expect([alerts(), field("Where it stands").textContent]).toEqual([[], "Choose a placeTest kitchen"]);
  });

  it("shows no place to a person who may be nobody, however often the server says so", async () => {
    const shown = await open();
    await typed();
    const nobody = () => Response.json({ code: "SETUP_AUTH_REQUIRED", message: "Sign in again." }, { status: 401 });
    await comeBackTo(nobody);
    await comeBackTo(nobody);
    expect(shown.textContent).not.toContain("Test kitchen");
  });

  it("takes the only place as chosen from the first photo on", async () => {
    await open();
    await press(ADD);
    await pickPhoto();
    await settle();
    await server.world.addPlace(server.cellar, "Second place");
    await comeBack();
    expect(field("Where it stands").value).toBe(kitchen);
  });

  it("shows a long place in full below the choice", async () => {
    const shelf = await server.world.addPlace(server.cellar, "The shelf at the very end", kitchen);
    const shown = await open();
    await press(ADD);
    const words = "Test kitchen / The shelf at the very end";
    const below = () => [...shown.querySelectorAll("form p")].map((one) => one.textContent);
    expect(below()).not.toContain(words);
    await fill({ "Where it stands": kitchen });
    expect(below()).toContain("Test kitchen");
    await fill({ "Where it stands": shelf });
    expect(below()).toContain(words);
  });

  it("has the focus while the places load, and when the first one is there", async () => {
    let arrive = () => {};
    await open();
    server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    await click(button(ADD));
    expect(document.activeElement?.textContent).toBe("Loading your places…");
    await act(async () => arrive());
    await settle();
    expect(document.activeElement?.textContent).toBe(ADD);
    await cleanup();
    const second = await server.world.addCellar(server.cellar.accountId);
    server.cellars = [{ ...second, name: "Second cellar" }];
    await open();
    await press(ADD);
    expect(document.activeElement?.textContent).toBe("Add a place first");
    await server.world.addPlace(second, "First place");
    await comeBack();
    expect(document.activeElement?.textContent).toBe(ADD);
  });
});

describe("putting right what is wrong", () => {
  it("takes the words away with each field that is right, and the focus stays where the person types", async () => {
    await server.world.addPlace(server.cellar, "Second place");
    await open();
    await press(ADD);
    await send();
    const names = ["Name", "Where it stands", "Rows", "Openings in a row"];
    expect(names.map((one) => wrong(one) === null)).toEqual([false, false, false, false]);
    await act(async () => field("Rows").focus());
    await fill({ Rows: "6" });
    expect(names.map((one) => wrong(one) === null)).toEqual([false, false, true, false]);
    expect(document.activeElement).toBe(field("Rows"));
    await fill({ Name: "Test bin", "Where it stands": kitchen, "Openings in a row": "6" });
    expect(names.map((one) => wrong(one) === null)).toEqual([true, true, true, true]);
  });

  it("says nothing of a new mistake before the next press", async () => {
    await open();
    await typed({ Name: "" });
    await send();
    await fill({ Rows: "" });
    expect([wrong("Name") === null, wrong("Rows")]).toEqual([false, null]);
    await send();
    expect(wrong("Rows")).toBe("Use a whole number from 1 to 40.");
  });
});

describe("while the account can't be confirmed", () => {
  it("hides what was typed, and keeps it", async () => {
    const shown = await open();
    await typed();
    server.workspaces = () => { throw new TypeError("Failed to fetch"); };
    await comeBack();
    expect(shown.querySelector("form")!.closest("[hidden]")).not.toBeNull();
    server.workspaces = null;
    await press("Try again");
    expect(shown.querySelector("form")!.closest("[hidden]")).toBeNull();
    expect(field("Name").value).toBe("Test rack");
  });

  it("offers to drop what was typed, so that the links work again", async () => {
    const shown = await open();
    server.workspaces = () => { throw new TypeError("Failed to fetch"); };
    await comeBack();
    expect(() => button("Clear what I typed")).toThrow();
    server.workspaces = null;
    await press("Try again");
    await typed();
    server.workspaces = () => { throw new TypeError("Failed to fetch"); };
    await comeBack();
    expect(shown.textContent).toContain("Anything you typed is still here.");
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/discovery")).toBe(false); });
    await press("Clear what I typed");
    expect(requestWorkspaceNavigation("/pilot/discovery")).toBe(true);
    server.workspaces = null;
    await press("Try again");
    expect(visible("form")).toEqual([]);
    expect(button(ADD)).toBeDefined();
  });

  it("doesn't read the list again when the person only stops, so that they can add at once", async () => {
    await open();
    await press(ADD);
    server.reads = [];
    await press("Cancel");
    expect([server.reads, button(ADD).getAttribute("aria-disabled")]).toEqual([[], null]);
  });

  it("goes to the reason when the list couldn't be read again, and once more when the person wants to add", async () => {
    await open();
    await typed();
    server.next = ["lost"];
    await send();
    server.nextRead = ["lost"];
    await press("See what is saved");
    const [reason] = visible('[role="alert"]');
    expect([reason?.textContent, document.activeElement]).toEqual([expect.stringContaining("couldn’t load"), reason]);
    await act(async () => button(ADD).focus());
    await press(ADD);
    expect(document.activeElement).toBe(reason);
    await press("Try again");
    await press(ADD);
    expect(visible("form")).toHaveLength(1);
  });

  it("leaves a person alone who has gone on while the list was read", async () => {
    await open();
    await typed();
    server.next = ["lost"];
    await send();
    let fail = () => {};
    server.nextRead = [new Promise((done) => { fail = () => done("lost"); })];
    await press("See what is saved");
    expect(document.activeElement).toBe(button(ADD));
    await act(async () => button(ADD).blur());
    await act(async () => fail());
    await settle();
    expect([alerts().length, document.activeElement]).toEqual([1, document.body]);
  });

  it("asks who is here when the places say that nobody is", async () => {
    const shown = await open();
    server.signedIn = null;
    await press(ADD);
    expect(shown.textContent).toContain("You’re signed out");
  });
});
