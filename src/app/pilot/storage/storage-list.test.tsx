import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORAGE_REFUSALS } from "@/domains/pilot/storage/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";
import { leaveWords } from "./parting-words";
import { StorageList } from "./storage-list";
import { alerts, button, command, plainRow, pretendStorage, settle } from "./storage-test-helpers";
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
const links = () => [...document.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")]);
const addUnit = (name: string, more: object = {}) => command(server, { kind: "create_unit", name, look: "rack", placeId: kitchen, photo: null, rows: [plainRow, plainRow], ...more });
async function addSecond() {
  const second = await server.world.addCellar(server.cellar.accountId);
  server.cellars.push({ ...second, name: "Second cellar" });
  return second;
}
/** Leaving the tab and coming back. */
const comeBack = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };

describe("the picture of a unit", () => {
  it("is its photo, or its rows as long as it has none", async () => {
    await addUnit("Plain");
    await addUnit("With a photo", { photo: { mediaId: await server.world.addPhoto(server.cellar.accountId), description: null, corners: null } });
    const shown = await open();
    expect([...shown.querySelectorAll("li")].map((card) => [card.textContent!.includes("Plain"), card.querySelectorAll("[style*='--columns']").length, card.querySelectorAll("img").length])).toEqual([[true, 2, 0], [false, 0, 1]]);
  });
});

describe("whose storage it is", () => {
  it("asks a visitor to sign in, and reads nothing", async () => {
    server.signedIn = null;
    await open();
    expect(links()).toEqual([["Sign in", "/login"]]);
    expect(server.reads).toEqual([]);
  });

  it("opens the only cellar there is, and not under the name of a restaurant in the address", async () => {
    await open();
    expect(server.reads).toEqual([{ view: "units", tenantId: server.cellar.tenantId }]);
    await cleanup();
    server.reads = [];
    page.query = `businessId=${crypto.randomUUID()}&venueId=${crypto.randomUUID()}`;
    await open();
    expect(server.reads).toEqual([]);
    expect(links()).toEqual([["Test cellar", `/pilot/storage?tenantId=${server.cellar.tenantId}`]]);
  });

  it("lets the person choose between two cellars, and opens the one in the address", async () => {
    const second = await addSecond();
    page.query = `businessId=${crypto.randomUUID()}&venueId=${crypto.randomUUID()}`;
    await open();
    expect(server.reads).toEqual([]);
    expect(links()).toEqual([["Test cellar", `/pilot/storage?tenantId=${server.cellar.tenantId}`], ["Second cellar", `/pilot/storage?tenantId=${second.tenantId}`]]);
    await cleanup();
    page.query = `tenantId=${second.tenantId}`;
    await open();
    expect(server.reads).toEqual([{ view: "units", tenantId: second.tenantId }]);
  });

  it("hides the names of the cellars too until the same account is confirmed", async () => {
    await addSecond();
    const shown = await open();
    const hidden = () => [...shown.querySelectorAll("a")].map((link) => link.closest("[hidden]") !== null);
    server.workspaces = () => Response.json({ message: "Not now" }, { status: 503 });
    await comeBack();
    expect([hidden(), alerts().length]).toEqual([[true, true], 1]);
    server.workspaces = null;
    await press("Try again");
    expect([hidden(), alerts()]).toEqual([[false, false], []]);
  });

  it("never opens another cellar than the address names", async () => {
    page.query = `tenantId=${crypto.randomUUID()}`;
    const shown = await open();
    expect(shown.textContent).toContain("Choose a cellar");
    expect(server.reads).toEqual([]);
  });

  it("says so when the account has no cellar", async () => {
    server.cellars = [];
    expect((await open()).textContent).toContain("You don’t have a cellar here");
    // As the route answers an account that hasn't finished joining.
    server.workspaces = () => Response.json({ message: "Collection access is not assigned." }, { status: 403 });
    await comeBack();
    expect([alerts(), document.body.textContent]).toEqual([[], expect.stringContaining("You don’t have a cellar here")]);
    expect(document.querySelector("button")).toBeNull();
  });

  it("shows nothing of one person to the next", async () => {
    await addUnit("Test rack one");
    const shown = await open();
    expect(shown.textContent).toContain("Test rack one");
    const other = await server.world.addCellar();
    Object.assign(server, { signedIn: other.accountId, cellars: [...server.cellars, { ...other, name: "Other cellar" }] });
    await act(async () => requestPilotVisibilityCheck());
    expect(shown.querySelector("li")?.closest("[hidden]")).not.toBeNull();
    await settle();
    expect(shown.textContent).toContain("Nothing here yet");
    expect(shown.textContent).not.toContain("Test rack one");
  });
});

describe("the list", () => {
  it("says once what the page before had to say, and only to the same person", async () => {
    leaveWords(server.cellar, "Test rack is deleted.");
    const shown = await open();
    expect(document.activeElement?.textContent).toBe("Test rack is deleted.");
    await cleanup();
    expect((await open()).textContent).not.toContain("is deleted");
    expect(shown.isConnected).toBe(false);
    leaveWords({ ...server.cellar, accountId: crypto.randomUUID() }, "Not for you.");
    await cleanup();
    expect((await open()).textContent).not.toContain("Not for you.");
  });

  it("has no long words in the place of a small photo that can't be loaded", async () => {
    const mediaId = await server.world.addPhoto(server.cellar.accountId);
    await addUnit("Test rack", { photo: { mediaId, description: "The door is open", corners: null } });
    const shown = await open();
    await act(async () => { shown.querySelector("img")!.dispatchEvent(new Event("error")); });
    expect(shown.querySelector("li")!.textContent).toContain("This photo can’t be shown right now.");
    expect(shown.querySelector("li")!.textContent).not.toContain("The door is open");
  });

  it("names each unit with where it stands, its size and how full it is", async () => {
    const shelf = await server.world.addPlace(server.cellar, "Test shelf", kitchen);
    const [bottleId] = await server.world.addBottles(server.cellar, kitchen, { producerName: "Test producer", wineName: "Test wine", vintageKind: "year", vintageYear: 2020, volumeMl: 750 }, 1);
    const rack = await addUnit("Test rack");
    await addUnit("Test bin", { look: "diamond", placeId: shelf, rows: [{ ...plainRow, columns: 1, holds: 12, pile: true }] });
    await addUnit("Odd one", { look: "other", rows: [{ ...plainRow, holds: 2 }, { ...plainRow, columns: 3 }] });
    await addUnit("Rack with a gap", { rows: [{ ...plainRow, missing: [2, 3] }] });
    await command(server, { kind: "arrange", unitId: rack, expectedVersion: 1, moves: [{ bottleId, from: null, to: { row: 1, column: 1, place: 1 } }] });
    const shown = await open();
    const cards = [...shown.querySelectorAll("li a")].map((card) => [...card.querySelectorAll("span > span")].filter((one) => !one.closest("[aria-hidden]")).map((one) => one.textContent));
    expect(cards).toEqual([
      ["Test rack", "Rack in Test kitchen", "2 rows, 4 across", "1 of 8 slots filled"],
      ["Test bin", "Diamond bins in Test kitchen / Test shelf", "1 row, 1 across, up to 12 bottles in each opening", "0 of 12 slots filled"],
      ["Odd one", "In Test kitchen", "2 rows", "0 of 11 slots filled"],
      ["Rack with a gap", "Rack in Test kitchen", "1 row", "0 of 2 slots filled"],
    ]);
    expect(shown.querySelector("li a")!.getAttribute("href")).toBe(unitHref(server.cellar.tenantId, rack));
  });

  it("says once that the part is not ready", async () => {
    server.nextRead = [Response.json({ code: "not_ready", message: "x" }, { status: 503 })];
    expect((await open()).textContent).toBe("This part of Terroir is not ready yet.");
  });

  it("asks again after no answer, and keeps the old list beside the words when a later read fails", async () => {
    await addUnit("Test rack");
    server.nextRead = ["lost"];
    const shown = await open();
    expect(alerts()).toEqual(["We couldn’t load this. Check the connection, then try again."]);
    await press("Try again");
    expect(alerts()).toEqual([]);
    server.nextRead = ["lost"];
    await comeBack();
    expect(shown.textContent).toContain("Test rack");
    expect(alerts()).toHaveLength(1);
    // The button goes, so the part of the page around it has the focus.
    await act(async () => button("Try again").focus());
    await press("Try again");
    expect([alerts(), document.activeElement?.contains(shown.querySelector("li")), document.activeElement === document.body]).toEqual([[], true, false]);
  });

  it("takes the list away after a refusal", async () => {
    await addUnit("Test rack");
    const shown = await open();
    await server.world.closeCellar(server.cellar);
    await comeBack();
    expect(shown.textContent).not.toContain("Test rack");
    expect(alerts()).toEqual([STORAGE_REFUSALS.STORAGE_CELLAR_CLOSED.message]);
  });

  it("never shows an answer that was made for another cellar", async () => {
    const body = { version: 1, accountId: server.cellar.accountId, tenantId: crypto.randomUUID(), view: "units", body: { units: [] } };
    server.nextRead = [Response.json(body)];
    const shown = await open();
    expect(shown.textContent).not.toContain("Nothing here yet");
    expect(alerts()).toHaveLength(1);
  });

  it("asks who is here once when the server doubts it, and doesn't go round in circles", async () => {
    const doubt = () => Response.json({ code: "ACCOUNT_CHANGED", message: "x" }, { status: 409 });
    server.nextRead = [doubt(), doubt(), doubt(), doubt()];
    await open();
    await settle();
    expect(server.nextRead).toHaveLength(2);
    expect(alerts()).toEqual([STORAGE_REFUSALS.ACCOUNT_CHANGED.message]);
  });
});
