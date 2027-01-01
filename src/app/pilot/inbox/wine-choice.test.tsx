import { act, createRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MEMBER_ORIGIN, type FoundWine } from "@/domains/pilot/wines/port";
import { cleanup, click, mount } from "@/test/render";

import { ADD_ADDRESS } from "../wines/find-address";
import { entryAddress } from "../wines/wines-api";
import { button, settle } from "./inbox-test-helpers";
import { WineChoice, type ChosenWine, type WineChoiceWords } from "./wine-choice";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

const accountId = crypto.randomUUID(), wineId = crypto.randomUUID(), editionId = crypto.randomUUID();
const origin = { ...MEMBER_ORIGIN, confidence: "low" as const };
const about = { style: "red", country: "France", region: "Gard", years: { first: 2019, last: 2019 }, fit: "exact" } as const;
const ROWS: FoundWine[] = [
  { from: "page", wineId, checked: false, origin, producer: "Clos Exemple", name: "Les Terrasses", ...about },
  { from: "catalog", entry: { catalog: "xwines", entryId: "7" }, producer: "Clos Exemple", name: "Les Pierres", ...about },
];
const LIST = { list: "Wines that can go on this list", then: "Then you can put it on your list." };
const chosen = vi.fn<(wine: ChosenWine) => void>();
/** What the page that the sheet stands on says when it is asked if it may be left. */
const asked = vi.fn<(event: Event) => void>();
const destinations = () => asked.mock.calls.map(([event]) => (event as CustomEvent<{ destination: string }>).detail.destination);

beforeEach(() => {
  chosen.mockClear();
  asked.mockReset();
  window.addEventListener("terroir:workspace-navigation", asked);
  // A browser gives the focus back to what had it when the sheet opened. The pretend one of the tests doesn't.
  const { showModal, close } = HTMLDialogElement.prototype, had = new WeakMap<HTMLDialogElement, HTMLElement>();
  vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) { had.set(this, document.activeElement as HTMLElement); showModal.call(this); });
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) { close.call(this); had.get(this)?.focus(); });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const query = new URL(url, "http://test").searchParams, view = query.get("view");
    const body = view === "entry" ? { entry: { catalog: "xwines", entryId: "7" }, wineId: null, producer: "Clos Exemple", name: "Les Pierres", origin, facts: [], vintages: [], catalog: { abv: null, body: null, acidity: null, dishes: [], rating: null } }
      : view === "find" ? { wines: ROWS.filter(({ name }) => name.includes(query.get("text")!)), next: null, catalogs: ["xwines"] }
      : { wineId, editionId: null, producer: "Clos Exemple", name: "Les Terrasses", origin, checked: false, factsVersion: "a".repeat(64), facts: [], vintages: [{ editionId, vintage: 2019, origin }] };
    return Response.json({ version: 1, accountId, view, body });
  }));
});
afterEach(async () => {
  window.removeEventListener("terroir:workspace-navigation", asked);
  await cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const opener = createRef<HTMLButtonElement>();
function Page({ words }: { words: WineChoiceWords }) {
  const [isOpen, setIsOpen] = useState(false);
  const close = () => setIsOpen(false);
  return <><button ref={opener} type="button" onClick={() => setIsOpen(true)}>Put a wine on the list</button>{isOpen ? <WineChoice words={words} opener={opener} onClose={close} onChoose={(wine) => { chosen(wine); close(); }} /> : null}</>;
}
const press = async (name: string) => { await click(button(name)); await settle(); };
const sheet = () => document.querySelector("dialog[open]");
const focused = () => document.activeElement?.textContent;
async function look(text: string, words: WineChoiceWords = LIST) {
  await mount(<Page words={words} />);
  button("Put a wine on the list").focus();
  await press("Put a wine on the list");
  const field = sheet()!.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Find wines");
}
/** A press on a link, and if the page lets it go there. */
async function follow(words: string, keys: MouseEventInit = {}) {
  const link = [...sheet()!.querySelectorAll("a")].find(({ textContent }) => textContent.includes(words))!;
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, ...keys });
  // Next's own link goes on from here, which a test has no router for.
  let goes: boolean | null = null;
  const end = (last: Event) => { goes = !last.defaultPrevented; last.preventDefault(); };
  window.addEventListener("click", end, { once: true });
  await act(async () => { link.dispatchEvent(event); });
  window.removeEventListener("click", end);
  return goes;
}

describe("the sheet that finds a wine, on any page", () => {
  it("says what that page tells it to, and nothing of messages or photos", async () => {
    await look("Les");
    expect(sheet()?.querySelector(`ul[aria-label="${LIST.list}"]`)?.textContent).toContain("Les Terrasses");
    expect(sheet()?.textContent).toContain("These come from a catalog. Choose one to add it.");
    await press("Les Pierres");
    expect(sheet()?.textContent).not.toMatch(/message|photo|stays here/i);
  });

  it("answers with the page, the vintage and the words of a wine, and goes back to its button", async () => {
    await look("Terrasses");
    await press("Les Terrasses");
    await press("2019");
    expect(chosen.mock.calls).toEqual([[{ wineId, editionId, words: "Clos Exemple, Les Terrasses, 2019" }]]);
    expect([sheet(), focused()]).toEqual([null, "Put a wine on the list"]);
  });

  it("says what a link would lose, also when nothing was found", async () => {
    const leaving = "Save your list first.";
    await look("Pierres", { ...LIST, leaving });
    expect(sheet()?.textContent).not.toContain(leaving);
    await press("Les Pierres");
    expect(sheet()?.textContent).toContain(`Its catalog page says more about it. ${leaving}`);
    await cleanup();
    await look("Nothing like it", { ...LIST, leaving });
    expect(sheet()?.textContent).toContain(`You can add it yourself. ${LIST.then} ${leaving}`);
  });

  it.each([["Les Pierres", "Open its catalog page", entryAddress({ catalog: "xwines", entryId: "7" }, null)], ["Nothing like it", "Add a wine", ADD_ADDRESS]])("closes before the page is asked if it may be left (%s)", async (text, link, address) => {
    let seen: unknown;
    asked.mockImplementation((event) => { seen = [sheet(), focused()]; event.preventDefault(); });
    await look(text);
    if (text === "Les Pierres") await press(text);
    expect(await follow(link)).toBe(false);
    expect(seen).toEqual([null, "Put a wine on the list"]);
    expect(destinations()).toEqual([address]);
  });

  it.each([{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }])("stays, and asks nobody, when the link opens another tab (%o)", async (keys) => {
    await look("Les");
    await press("Les Pierres");
    expect(await follow("Open its catalog page", keys)).toBe(true);
    expect(sheet()).not.toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });
});
