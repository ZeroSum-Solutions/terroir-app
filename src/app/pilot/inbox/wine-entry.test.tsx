import { act, createRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MEMBER_ORIGIN, NOT_THESE_MAX, type FoundWine, type Vintage, type WinesRequest, type WinesResult } from "@/domains/pilot/wines/port";
import { announcePilotSessionChange } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { entryAddress } from "../wines/wines-api";
import { alertText, button, settle } from "./inbox-test-helpers";
import { WineChoice, type ChosenWine } from "./wine-choice";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

const ENTRY = { catalog: "xwines", entryId: "7" } as const;
const names = { producer: "Clos Exemple", name: "Les Pierres" };
const origin = { ...MEMBER_ORIGIN, confidence: "low" as const };
const about = { style: "red", country: "France", region: "Gard", years: null } as const;
const ROW: FoundWine = { from: "catalog", entry: ENTRY, ...names, ...about, fit: "exact" };
const EDITION = crypto.randomUUID();
const LEAVING = "Save your list first.";
type Add = Extract<WinesRequest["command"], { kind: "add_wine" }>;
type Result = Extract<WinesResult, { kind: "add_wine" }>["result"];
const same = (...ids: string[]) => ({ outcome: "choose" as const, pages: ids.map((wineId, n) => ({ from: "page" as const, wineId, checked: false, origin, ...names, producer: `Clos Exemple ${n + 1}`, ...about })) });

/** What the Wines route holds. `next` answers one add another way, and `reads` one read of the catalog's wine or of a page. */
const wines = {
  accountId: "" as string | null, pageOf: null as string | null, vintages: [] as Vintage[], /** Of every page. */ listed: [] as Vintage[],
  next: [] as (Response | "lost" | Result | Promise<Response>)[], reads: [] as (Response | Promise<Response>)[], sent: [] as { accountId: string; key: string; command: Add }[], asked: [] as string[],
};
const refusal = (status: number, code: string, message: string) => Response.json({ code, message }, { status });
const chosen = vi.fn<(wine: ChosenWine) => void>();

async function answer(url: string, init?: RequestInit): Promise<Response> {
  if (init?.body !== undefined) {
    const { accountId, operationKey, command } = JSON.parse(init.body as string) as WinesRequest & { command: Add };
    wines.sent = [...wines.sent, { accountId, key: operationKey, command }];
    const other = await wines.next.shift();
    if (other === "lost") throw new TypeError("Failed to fetch");
    if (other instanceof Response) return other;
    wines.pageOf ??= crypto.randomUUID();
    const wine = { wineId: wines.pageOf, editionId: command.vintage === null ? null : crypto.randomUUID(), ...names, vintage: command.vintage, style: "red" };
    return Response.json({ version: 1, operationKey, replayed: false, kind: "add_wine", result: other ?? { outcome: "added", wine } });
  }
  const query = new URL(url, "http://test").searchParams, view = query.get("view")!;
  wines.asked = [...wines.asked, view];
  const other = view === "find" ? undefined : await wines.reads.shift();
  if (other) return other;
  const body = view === "find" ? { wines: [ROW], next: null, catalogs: ["xwines"] }
    : view === "entry" ? { entry: ENTRY, wineId: wines.pageOf, ...names, origin, facts: [], vintages: wines.vintages.map((vintage) => ({ vintage, rating: null })), catalog: { abv: null, body: null, acidity: null, dishes: [], rating: null } }
      : { wineId: query.get("id"), editionId: null, ...names, origin, checked: false, factsVersion: "a".repeat(64), facts: [], vintages: wines.listed.map((vintage) => ({ editionId: EDITION, vintage, origin })) };
  return Response.json({ version: 1, accountId: wines.accountId, view, body });
}
beforeEach(() => {
  chosen.mockClear();
  Object.assign(wines, { accountId: crypto.randomUUID(), pageOf: null, vintages: [2018, 2019, "non_vintage"], listed: [2019], next: [], reads: [], sent: [], asked: [] });
  vi.stubGlobal("fetch", vi.fn(answer));
});
afterEach(async () => {
  await cleanup();
  // The page forgets who was here.
  await act(async () => announcePilotSessionChange());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const opener = createRef<HTMLButtonElement>();
function Page() {
  const [isOpen, setIsOpen] = useState(false);
  const close = () => setIsOpen(false);
  return <><button ref={opener} type="button" onClick={() => setIsOpen(true)}>Put a wine on the list</button>{isOpen ? <WineChoice words={{ list: "Wines for the list", then: "Then choose it.", leaving: LEAVING }} opener={opener} onClose={close} onChoose={(wine) => { chosen(wine); close(); }} /> : null}</>;
}
const press = async (name: string) => { await click(button(name)); await settle(); };
const sheet = () => document.querySelector("dialog[open]");
const says = () => sheet()?.textContent;
const set = (field: HTMLInputElement | HTMLSelectElement, value: string, event: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
  field.dispatchEvent(new Event(event, { bubbles: true }));
});
const vintages = () => sheet()!.querySelector("select");
const pickVintage = (value: string) => set(vintages()!, value, "change");
/** Opens the sheet, finds the wine and presses it. */
async function openEntry() {
  await mount(<Page />);
  await press("Put a wine on the list");
  await set(sheet()!.querySelector("input")!, "Pierres", "input");
  await press("Find wines");
  await press("Les Pierres");
}
/** Presses a page of those with the same names. The list of wines is still there, and hidden. */
async function pressSame(n = 0) {
  await click(sheet()!.querySelectorAll('ul[aria-label="Wines with the same names"] button')[n]);
  await settle();
}
/** An answer that comes when the test says so. */
function later() {
  let arrive: (response: Response) => void = () => undefined;
  const answered = new Promise<Response>((done) => { arrive = done; });
  return { answered, arrive: async (response: Response) => { await act(async () => arrive(response)); await settle(); } };
}
const escape = () => act(async () => { sheet()!.dispatchEvent(new Event("cancel", { cancelable: true })); });
const signIn = async (accountId: string | null) => { wines.accountId = accountId; await act(async () => announcePilotSessionChange()); };
/** The line that is read out when it changes. The list of wines has one too, and is hidden. */
const line = () => [...sheet()!.querySelectorAll('[role="status"]')].at(-1)?.textContent;
/** A finger on something, which the sheet may hold back. */
const tap = (target: Element) => act(async () => {
  target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
});
let clock = 1_000_000;
/** The clock stands still until the test lets time pass. It never goes back, because a sheet that closed holds taps back for a while. */
function stopClock() {
  clock += 60_000;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  return { pass: (ms: number) => { clock += ms; } };
}
const SIGN_IN_ENDED = () => refusal(401, "SETUP_AUTH_REQUIRED", "Sign in again to continue.");
const hasButton = (name: string) => [...sheet()!.querySelectorAll("button")].some(({ textContent }) => textContent === name);

describe("a catalog's wine in the sheet", () => {
  it("is added by a press of its own, and chosen with the vintage that was picked", async () => {
    await openEntry();
    expect(says()).toContain("Add Clos Exemple, Les Pierres?");
    expect(says()).toContain("Nobody has added it from this catalog yet. When you add it, it gets a page that everyone can open.");
    expect([...vintages()!.options].map(({ text }) => text)).toEqual(["Without a vintage", "non-vintage", "2019", "2018"]);
    expect(wines.sent).toEqual([]);
    await pickVintage("2018");
    await press("Add this wine");
    expect(wines.sent).toEqual([{ accountId: wines.accountId, key: expect.any(String), command: { kind: "add_wine", wine: ENTRY, vintage: 2018, notThese: [] } }]);
    expect(chosen.mock.calls).toEqual([[{ wineId: wines.pageOf, editionId: expect.any(String), words: "Clos Exemple, Les Pierres, 2018" }]]);
    expect(sheet()).toBeNull();
  });

  it.each([["non_vintage", "non_vintage", "Clos Exemple, Les Pierres, non-vintage"], ["", null, "Clos Exemple, Les Pierres"]])("goes as the vintage that it is, or without one (%s)", async (value, vintage, words) => {
    await openEntry();
    await pickVintage("2019");
    await pickVintage(value);
    await press("Add this wine");
    expect(wines.sent.map(({ command }) => command.vintage)).toEqual([vintage]);
    expect(chosen.mock.calls.map(([wine]) => [wine.words, wine.editionId === null])).toEqual([[words, vintage === null]]);
  });

  it("asks for no vintage when the catalog lists none", async () => {
    wines.vintages = [];
    await openEntry();
    expect(vintages()).toBeNull();
    await press("Add this wine");
    expect(chosen).toHaveBeenCalledOnce();
  });

  it("goes to the vintages of its page when somebody made that meanwhile, and adds nothing", async () => {
    wines.pageOf = crypto.randomUUID();
    await openEntry();
    expect(says()).toContain("Which vintage of Clos Exemple, Les Pierres?");
    await press("2019");
    expect(wines.sent).toEqual([]);
    expect(chosen.mock.calls.map(([wine]) => wine.wineId)).toEqual([wines.pageOf]);
  });

  it("shows pages with the same names first, and one of those can be chosen", async () => {
    const [one, two] = [crypto.randomUUID(), crypto.randomUUID()];
    wines.next = [same(one, two)];
    await openEntry();
    await press("Add this wine");
    expect(document.activeElement?.textContent).toBe("Is it one of these?");
    expect(says()).toContain("Nothing was added yet.");
    expect(chosen).not.toHaveBeenCalled();
    await pressSame(1);
    await press("2019");
    expect(chosen.mock.calls.map(([wine]) => wine.wineId)).toEqual([two]);
  });

  it.each([
    ["goes along when that page lists it", [2017, 2018], "2018", null],
    ["is said to be missing there", [2019], "", "Its page doesn’t list 2018. 1 vintage."],
    ["is said to be missing there when it lists none", [], "", "Its page doesn’t list 2018. It has no vintages yet."],
  ] as [string, Vintage[], string, string | null][])("is asked for with a vintage that %s, when a page with the same names is chosen", async (_, listed, chosenAs, missing) => {
    wines.next = [same(crypto.randomUUID())];
    wines.listed = listed;
    await openEntry();
    await pickVintage("2018");
    await press("Add this wine");
    await pressSame();
    if (missing !== null) {
      expect(chosen).not.toHaveBeenCalled();
      expect(says()).toContain(missing);
      await press("Without a vintage");
    }
    expect(chosen.mock.calls.map(([wine]) => [wine.words, wine.editionId])).toEqual([chosenAs ? [`Clos Exemple, Les Pierres, ${chosenAs}`, EDITION] : ["Clos Exemple, Les Pierres", null]]);
  });

  it("forgets that vintage on the way back to the list", async () => {
    wines.next = [same(crypto.randomUUID())];
    await openEntry();
    await pickVintage("2018");
    await press("Add this wine");
    await pressSame();
    await press("Back to the wines");
    wines.pageOf = crypto.randomUUID();
    await press("Les Pierres");
    expect(says()).toContain("1 vintage.");
    expect(says()).not.toContain("2018");
  });

  it("is added after a no to each of those, until there are too many", async () => {
    const [one, two] = [crypto.randomUUID(), crypto.randomUUID()];
    wines.next = [same(one), same(two)];
    await openEntry();
    await pickVintage("2019");
    await press("Add this wine");
    await press("None of these, add it");
    await press("None of these, add it");
    expect(wines.sent.map(({ command }) => command.notThese)).toEqual([[], [one], [one, two]]);
    // Each says something else, so each is a command of its own.
    expect(new Set(wines.sent.map(({ key }) => key)).size).toBe(3);
    expect(chosen.mock.calls.map(([wine]) => wine.words)).toEqual(["Clos Exemple, Les Pierres, 2019"]);
  });

  it("says so when too many pages have these names", async () => {
    const ten = () => same(...Array.from({ length: 10 }, () => crypto.randomUUID()));
    wines.next = Array.from({ length: NOT_THESE_MAX / 10 + 1 }, ten);
    await openEntry();
    await press("Add this wine");
    for (let n = 0; n < NOT_THESE_MAX / 10; n += 1) await press("None of these, add it");
    expect(says()).toContain("Too many wines here have these names, so another one can’t be added.");
    expect(hasButton("None of these, add it")).toBe(false);
  });

  it("sends the same command again after an answer that never came", async () => {
    wines.next = ["lost"];
    await openEntry();
    await pickVintage("2019");
    await press("Add this wine");
    expect(alertText()).not.toBeNull();
    expect(document.activeElement?.getAttribute("role")).toBe("alert");
    expect(vintages()!.disabled).toBe(true);
    await press("Try again");
    expect(wines.sent).toHaveLength(2);
    expect(wines.sent[1]).toEqual(wines.sent[0]);
    expect(chosen).toHaveBeenCalledOnce();
  });

  it("says why it was refused, and another vintage can go then", async () => {
    wines.next = [refusal(409, "WINES_YEAR_AHEAD", "That year hasn't come yet.")];
    await openEntry();
    await pickVintage("2019");
    await press("Add this wine");
    expect([alertText(), vintages()!.disabled]).toEqual(["That year hasn't come yet.", false]);
    await pickVintage("2018");
    // That was about the other one.
    expect(alertText()).toBeNull();
    await press("Add this wine");
    expect(chosen.mock.calls.map(([wine]) => wine.words)).toEqual(["Clos Exemple, Les Pierres, 2018"]);
  });

  it("doesn't say that nothing was added while that isn't known", async () => {
    wines.next = [same(crypto.randomUUID()), "lost"];
    await openEntry();
    await press("Add this wine");
    await press("None of these, add it");
    expect([hasButton("Try again"), says()?.includes("Is it one of these?"), says()?.includes("Nothing was added yet."), line()]).toEqual([true, true, false, ""]);
    // An answer that says no is one.
    wines.next = [refusal(429, "WINES_TOO_FAST", "Wait a little.")];
    await press("Try again");
    expect([says()?.includes("Nothing was added yet."), line()?.startsWith("Nobody has added it")]).toEqual([true, true]);
  });

  it("stays open while it is sent, because the answer has to be seen", async () => {
    const { answered, arrive } = later();
    wines.next = [answered];
    await openEntry();
    await press("Add this wine");
    await escape();
    expect([says()?.includes("Adding…"), vintages()!.disabled]).toEqual([true, true]);
    expect([...sheet()!.querySelectorAll("button")].filter(({ textContent, disabled }) => textContent === "Back to the wines" && !disabled)).toEqual([]);
    await click(sheet()!.querySelector("a")!);
    expect(sheet()).not.toBeNull();
    await arrive(refusal(429, "WINES_TOO_FAST", "Wait a little."));
    expect(alertText()).toBe("Wait a little.");
    await escape();
    expect(sheet()).toBeNull();
  });

  it("lets nobody choose another page while it is sent", async () => {
    const { answered, arrive } = later();
    wines.next = [same(crypto.randomUUID()), answered];
    await openEntry();
    await press("Add this wine");
    await press("None of these, add it");
    await pressSame();
    expect(says()).toContain("Is it one of these?");
    await arrive(refusal(429, "WINES_TOO_FAST", "Wait a little."));
    await pressSame();
    expect(says()).toContain("Which vintage of");
  });

  it("stays away when its answer comes after the way back", async () => {
    const { answered, arrive } = later();
    wines.reads = [answered];
    await openEntry();
    await press("Back to the wines");
    await arrive(Response.json({ version: 1, accountId: wines.accountId, view: "entry", body: { entry: ENTRY, wineId: crypto.randomUUID(), ...names, origin, facts: [], vintages: [], catalog: { abv: null, body: null, acidity: null, dishes: [], rating: null } } }));
    expect(says()).toContain("Choose a wine");
    expect(wines.asked).toEqual(["find", "entry"]);
  });

  it("goes back to its row", async () => {
    await openEntry();
    await press("Back to the wines");
    expect(document.activeElement).toBe(button("Les Pierres"));
    expect(wines.asked.filter((view) => view === "find")).toHaveLength(1);
  });

  it("can be looked up again when there was no answer, and not when it left the catalog", async () => {
    wines.reads = [refusal(503, "WINES_UNAVAILABLE", "Try later."), refusal(404, "WINES_NOT_FOUND", "We can't find that wine.")];
    await openEntry();
    expect([alertText() !== null, hasButton("Add this wine")]).toEqual([true, false]);
    button("Try again").focus();
    await press("Try again");
    expect(document.activeElement?.getAttribute("role")).toBe("status");
    expect([alertText(), hasButton("Try again"), hasButton("Add this wine"), hasButton("Back to the wines")]).toEqual(["We can't find that wine.", false, false, true]);
  });

  it("leads a visitor to its catalog page, where they can sign in", async () => {
    wines.accountId = null;
    await openEntry();
    expect(hasButton("Add this wine")).toBe(false);
    expect([line(), says()?.includes(LEAVING), says()?.includes("says more about it")]).toEqual(["Nobody has added it from this catalog yet. Sign in on its catalog page to add it.", true, false]);
    expect(sheet()!.querySelector("a")?.getAttribute("href")).toBe(entryAddress(ENTRY, null));
  });

  it("asks again who is here after another sign-in, and adds it for them", async () => {
    await openEntry();
    await press("Back to the wines");
    await press("Les Pierres");
    const { answered, arrive } = later();
    wines.reads = [answered];
    await pickVintage("2018");
    button("Add this wine").focus();
    const went = vi.fn<(line: string | null) => void>();
    sheet()!.addEventListener("focusin", ({ target }) => went((target as Element).textContent), { once: true });
    await signIn(crypto.randomUUID());
    expect([hasButton("Add this wine"), went.mock.calls]).toEqual([false, [["Looking it up in the catalog…"]]]);
    await arrive(await answer("/api/pilot/wines?view=entry"));
    expect(vintages()!.value).toBe("2018");
    await press("Add this wine");
    expect(wines.sent.map(({ accountId }) => accountId)).toEqual([wines.accountId]);
  });

  it("sends nothing of the last one again for somebody who signs in after a lost answer", async () => {
    wines.next = ["lost"];
    await openEntry();
    await press("Add this wine");
    expect(hasButton("Try again")).toBe(true);
    await signIn(crypto.randomUUID());
    await settle();
    expect([hasButton("Try again"), hasButton("Add this wine"), vintages()!.disabled, line()?.startsWith("Nobody has added it")]).toEqual([false, true, false, true]);
  });

  it("asks again when the server says that somebody else is here, and tells the page", async () => {
    const changed = vi.fn(), first = wines.accountId;
    await openEntry();
    window.addEventListener("terroir:session-changed", changed);
    wines.accountId = crypto.randomUUID();
    wines.next = [refusal(409, "ACCOUNT_CHANGED", "Someone else is signed in on this device now.")];
    await press("Add this wine");
    window.removeEventListener("terroir:session-changed", changed);
    expect(changed).toHaveBeenCalledOnce();
    await press("Add this wine");
    expect(wines.sent.map(({ accountId }) => accountId)).toEqual([first, wines.accountId]);
    expect(chosen).toHaveBeenCalledOnce();
  });

  // Who is signed out is asked for their age first, unless this browser has that answer.
  it.each([["", undefined, "Nobody has added it from this catalog yet. "], [" and was asked for no age yet", refusal(403, "age_needed", "Confirm that you are 18 or older to see this."), ""]])("leads somebody to the sign-in whose own ended before the press%s", async (_, asked, before) => {
    await openEntry();
    wines.accountId = null;
    wines.next = [SIGN_IN_ENDED()];
    wines.reads = asked ? [asked] : [];
    button("Add this wine").focus();
    await press("Add this wine");
    expect([hasButton("Add this wine"), hasButton("Try again"), line(), alertText()]).toEqual([false, false, `${before}Sign in on its catalog page to add it.`, null]);
    expect([sheet()!.querySelector("a")?.getAttribute("href"), says()?.includes(LEAVING)]).toEqual([entryAddress(ENTRY, null), true]);
    expect(document.activeElement?.textContent).toBe(line());
  });

  it("takes the vintage along to its page, when somebody made that before the sign-in ended", async () => {
    await openEntry();
    await pickVintage("2019");
    wines.pageOf = crypto.randomUUID();
    wines.next = [SIGN_IN_ENDED()];
    await press("Add this wine");
    expect(chosen.mock.calls).toEqual([[{ wineId: wines.pageOf, editionId: EDITION, words: "Clos Exemple, Les Pierres, 2019" }]]);
  });

  it("says that its page lists no wine without a year, when that was picked", async () => {
    wines.next = [same(crypto.randomUUID())];
    await openEntry();
    await pickVintage("non_vintage");
    await press("Add this wine");
    await pressSame();
    expect(line()).toBe("Its page doesn’t list it as non-vintage. 1 vintage.");
  });

  it("sends no vintage that the catalog has dropped since", async () => {
    await openEntry();
    await pickVintage("2018");
    wines.vintages = [2019];
    await signIn(crypto.randomUUID());
    await settle();
    expect(vintages()!.value).toBe("");
    // It doesn't come back with a page that lists it either.
    Object.assign(wines, { pageOf: crypto.randomUUID(), listed: [2018], next: [SIGN_IN_ENDED()] });
    await press("Add this wine");
    expect(wines.sent.map(({ command }) => command.vintage)).toEqual([null]);
    expect([chosen.mock.calls, line()]).toEqual([[], "1 vintage."]);
  });

  it("leaves the focus where it is when it is looked up again and that is still there", async () => {
    wines.next = [SIGN_IN_ENDED()];
    await openEntry();
    // Safari gives a button no focus when it is pressed.
    await press("Add this wine");
    expect([wines.asked.filter((view) => view === "entry").length, document.activeElement?.tagName]).toEqual([2, "H2"]);
  });

  it("can be closed after a sign-out while it was sent", async () => {
    wines.next = [later().answered];
    await openEntry();
    await press("Add this wine");
    await signIn(null);
    await settle();
    await escape();
    expect([sheet(), chosen.mock.calls.length]).toEqual([null, 0]);
  });

  it("takes the second half of a double tap for no press", async () => {
    const { pass } = stopClock();
    wines.next = [same(crypto.randomUUID())];
    await openEntry();
    await tap(button("Add this wine"));
    expect(wines.sent).toEqual([]);
    pass(1000);
    await tap(button("Add this wine"));
    await settle();
    await tap(button("None of these, add it"));
    expect(wines.sent).toHaveLength(1);
    pass(1000);
    await tap(button("None of these, add it"));
    expect(wines.sent).toHaveLength(2);
  });

  it("takes the second half for no press on what comes in above the way back either", async () => {
    const { pass } = stopClock();
    const { answered, arrive } = later();
    wines.reads = [answered];
    await openEntry();
    pass(1000);
    await arrive(await answer("/api/pilot/wines?view=entry"));
    await tap(button("Back to the wines"));
    expect(says()).toContain("Add Clos Exemple");
    pass(1000);
    await tap(button("Back to the wines"));
    expect(says()).toContain("Choose a wine");
  });

  it.each([
    ["a refusal", () => refusal(429, "WINES_TOO_FAST", "Wait a little.")], ["a lost answer", () => "lost" as const], ["more pages", () => same(crypto.randomUUID())],
  ])("leaves the wine with no second half when %s moves what is below", async (_, next) => {
    const { pass } = stopClock();
    wines.next = [same(crypto.randomUUID()), next()];
    await openEntry();
    await press("Add this wine");
    pass(1000);
    await tap(button("None of these, add it"));
    await settle();
    const ways = [sheet()!.querySelector("a")!, [...sheet()!.querySelectorAll("button")].at(-1)!];
    for (const way of ways) await tap(way);
    expect(says()).toContain("Is it one of these?");
    pass(1000);
    await tap(ways[1]);
    expect(says()).toContain("Choose a wine");
  });

  it.each([
    ["of the add, when the sign-in ended", async () => { wines.next = [SIGN_IN_ENDED()]; await openEntry(); }, "Add this wine"],
    ["of another try", async () => { wines.reads = [refusal(503, "WINES_UNAVAILABLE", "Try later.")]; await openEntry(); }, "Try again"],
    ["of another try at the vintages of a page", async () => { wines.next = [same(crypto.randomUUID())]; await openEntry(); await press("Add this wine"); wines.reads = [refusal(503, "WINES_UNAVAILABLE", "Try later.")]; await pressSame(); }, "Try again"],
  ])("isn't closed by the second half %s: the sheet is lower then", async (_, before, name) => {
    const { pass } = stopClock();
    await before();
    pass(1000);
    await tap(button(name));
    await tap(sheet()!);
    expect(sheet()).not.toBeNull();
    await settle();
    pass(1000);
    await tap(sheet()!);
    expect(sheet()).toBeNull();
  });
});
