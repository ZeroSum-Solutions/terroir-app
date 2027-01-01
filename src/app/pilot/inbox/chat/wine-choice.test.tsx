import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { INBOX_REFUSALS } from "@/domains/pilot/inbox/port";
import { CATALOGS, MEMBER_ORIGIN, winesQuerySchema, type FoundWine, type WinesQuery, type WinesRead, type WinesRequest } from "@/domains/pilot/wines/port";
import { cleanup, click } from "@/test/render";

import { alertText, button, run, settle } from "../inbox-test-helpers";
import { addPhoto, again, buttons, field, follows, late, messages, open, outgoing, page, press, refusal, send, server, talk, tap, type, use } from "./chat-test-helpers";

type PageWine = Extract<FoundWine, { from: "page" }>;
type EntryWine = Extract<FoundWine, { from: "catalog" }>;
type Edition = WinesRead<"wine">["vintages"][number];
const origin = { ...MEMBER_ORIGIN, confidence: "low" as const };
/** What the Wines route holds here. `next` answers one read another way. */
const wines = { rows: [] as FoundWine[], vintages: {} as Record<string, Edition[]>, /** Where a page went that is now part of another. */ merged: {} as Record<string, string>, limit: 20, reads: [] as WinesQuery[], next: [] as (Response | Promise<unknown>)[], added: [] as WinesRequest["command"][] };

function answer(query: WinesQuery): Response {
  const say = (body: unknown) => Response.json({ version: 1, accountId: server.signedIn, view: query.view, body });
  const notThere = Response.json({ code: "WINES_NOT_FOUND", message: "We can't find that wine." }, { status: 404 });
  if (query.view === "find") {
    const words = query.text!.toLowerCase(), all = wines.rows.filter(({ producer, name }) => `${producer} ${name}`.toLowerCase().includes(words));
    const from = Number(query.cursor ?? 0), to = from + wines.limit;
    return say({ wines: all.slice(from, to), next: to < all.length ? String(to) : null, catalogs: ["xwines"] });
  }
  if (query.view === "entry") {
    const row = wines.rows.find((one): one is EntryWine => one.from === "catalog" && one.entry.entryId === query.entryId);
    if (!row) return notThere;
    return say({ entry: row.entry, wineId: null, producer: row.producer, name: row.name, origin, facts: [], vintages: [{ vintage: 2015, rating: null }, { vintage: 2016, rating: null }], catalog: { abv: null, body: null, acidity: null, dishes: [], rating: null } });
  }
  if (query.view !== "wine") throw new Error(`Not asked here: ${query.view}`);
  const wineId = wines.merged[query.id] ?? query.id, row = wines.rows.find((one): one is PageWine => one.from === "page" && one.wineId === wineId);
  if (!row) return notThere;
  return say({ wineId, editionId: null, producer: row.producer, name: row.name, origin, checked: false, factsVersion: "a".repeat(64), facts: [], vintages: wines.vintages[wineId] ?? [] });
}
beforeEach(() => {
  Object.assign(wines, { rows: [], vintages: {}, merged: {}, limit: 20, reads: [], next: [], added: [] });
  // A browser gives the focus back to what had it when the sheet opened. The pretend one of the tests doesn't.
  const { showModal, close } = HTMLDialogElement.prototype, had = new WeakMap<HTMLDialogElement, HTMLElement>();
  vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) { had.set(this, document.activeElement as HTMLElement); showModal.call(this); });
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) { close.call(this); had.get(this)?.focus(); });
  const others = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (url === "/api/pilot/wines") {
      const { operationKey, command } = JSON.parse(init!.body as string) as WinesRequest & { command: { kind: "add_wine" } };
      wines.added = [...wines.added, command];
      const { producer, name } = wines.rows.find((one) => one.from === "catalog")!, { wineId, editionId } = await server.world.addWine({ producer, name, vintage: command.vintage });
      return Response.json({ version: 1, operationKey, replayed: false, kind: "add_wine", result: { outcome: "added", wine: { wineId, editionId, producer, name, vintage: command.vintage, style: "red" } } });
    }
    if (!String(url).startsWith("/api/pilot/wines?")) return others(url, init);
    const query = winesQuerySchema.parse(Object.fromEntries(new URL(String(url), "http://test").searchParams));
    wines.reads = [...wines.reads, query];
    const other = await wines.next.shift();
    return other instanceof Response ? other : answer(query);
  });
});
/** A page with these vintages, which a message can name too. */
async function addPage(name: string, ...years: number[]) {
  const wine = await server.world.addWine({ producer: "Clos Exemple", name, vintage: years.at(-1) ?? 2019 });
  const before = years.slice(0, -1).map((vintage) => ({ editionId: crypto.randomUUID(), vintage, origin }));
  wines.rows = [...wines.rows, { from: "page", wineId: wine.wineId, checked: false, origin, producer: "Clos Exemple", name, style: "red", country: "France", region: "Gard", years: years.length > 0 ? { first: years[0], last: years.at(-1)! } : null, fit: "exact" }];
  wines.vintages[wine.wineId] = years.length > 0 ? [...before, { editionId: wine.editionId, vintage: years.at(-1)!, origin }] : [];
  return wine;
}
const sheet = () => document.querySelector("dialog[open]");
/** A finger on the page that shows around the sheet. */
const pressBeside = async () => {
  await act(async () => {
    sheet()!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    sheet()!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  });
  await settle();
};
const focusedWords = () => document.activeElement?.textContent;
const search = () => document.querySelector<HTMLInputElement>('form[role="search"] input');
const typeSearch = (words: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search(), words);
  search()!.dispatchEvent(new Event("input", { bubbles: true }));
});
async function look(words: string) {
  await typeSearch(words);
  await press("Find wines");
}
async function choose(words: string, vintage: string) {
  await press("Wine");
  await look(words);
  await press(words);
  await press(vintage);
}
const sentWines = () => server.sent.flatMap(({ command }) => (command.kind === "send" ? [command.wine] : []));

describe("a wine for a message", () => {
  it("is found by its words and goes with its vintage, and the message needs nothing else", async () => {
    const wine = await addPage("Les Terrasses", 2018, 2019);
    await open(`id=${await talk()}`);
    await press("Wine");
    expect(focusedWords()).toBe("Choose a wine");
    // Nothing is looked for before the person asks.
    expect(wines.reads).toEqual([]);
    await look("terrasses");
    expect(document.activeElement?.textContent).toBe("1 wine.");
    await press("Les Terrasses");
    expect(document.activeElement?.textContent).toBe("Which vintage of Clos Exemple, Les Terrasses?");
    const offered = buttons().filter((words) => /^(Without|\d)/.test(words ?? ""));
    expect(offered).toEqual(["Without a vintage", "2019", "2018"]);
    await press("2019");
    expect([sheet(), focusedWords()]).toEqual([null, "Wine"]);
    expect(document.querySelector("form")?.textContent).toContain("Clos Exemple, Les Terrasses, 2019");
    await press("Send");
    expect(sentWines()).toEqual([wine]);
    expect(messages()).toEqual(["You: Clos Exemple, Les Terrasses, 2019"]);
    expect(buttons()).not.toContain("Take out the wine");
  });

  it("goes without a vintage at once, while the vintages are still on their way", async () => {
    const wine = await addPage("Les Terrasses", 2018, 2019);
    await open(`id=${await talk()}`);
    await press("Wine");
    await look("terrasses");
    const slow = late();
    wines.next = [slow.promise];
    await press("Les Terrasses");
    expect(page()).toContain("Looking for its vintages…");
    await press("Without a vintage");
    await slow.arrive();
    await send("This one");
    expect(sentWines()).toEqual([{ wineId: wine.wineId, editionId: null }]);
    expect(messages()).toEqual(["You: This oneClos Exemple, Les Terrasses"]);
  });

  it("is chosen by one press when its page has no vintage, and by the page that it is part of now", async () => {
    const [old, now] = [await addPage("Old Page", 2015), await addPage("New Page")];
    await open(`id=${await talk()}`);
    await press("Wine");
    await look("page");
    wines.merged = { [old.wineId]: now.wineId };
    await press("Old Page");
    expect([sheet(), focusedWords()]).toEqual([null, "Wine"]);
    await press("Send");
    expect(sentWines()).toEqual([{ wineId: now.wineId, editionId: null }]);
  });

  it("can go in a first message too", async () => {
    await addPage("Les Terrasses", 2019);
    await open(`with=${server.ana.memberId}`);
    expect(buttons()).not.toContain("Photos");
    await choose("Les Terrasses", "2019");
    await send("Do you know it?");
    expect(server.sent.at(-1)?.command).toMatchObject({ to: { kind: "member" }, text: "Do you know it?", wine: { editionId: expect.any(String) } });
  });

  it("is taken out again, or another one takes its place", async () => {
    const [, white] = [await addPage("Red", 2019), await addPage("White", 2020)];
    await open(`id=${await talk()}`);
    await choose("Red", "2019");
    await press("Wine");
    await look("White");
    await press("White");
    await press("2020");
    expect(document.querySelector("form")?.textContent).not.toContain("Red");
    await send("One");
    await choose("Red", "2019");
    await press("Take out the wine");
    expect(document.activeElement).toBe(field());
    await send("Two");
    expect(sentWines()).toEqual([white, null]);
  });

  it("stays with what is typed when the page is opened again", async () => {
    const wine = await addPage("Les Terrasses", 2019);
    const chatId = await talk();
    await open(`id=${chatId}`);
    await type("This one");
    await choose("Les Terrasses", "2019");
    await cleanup();
    await open(`id=${chatId}`);
    expect(field()?.value).toBe("This one");
    await press("Send");
    expect(sentWines()).toEqual([wine]);
  });
});

describe("the list of wines", () => {
  const entry = (n: number): EntryWine => ({ from: "catalog", entry: { catalog: "xwines", entryId: String(n) }, producer: "Bodega Ejemplo", name: `Reserva ${n}`, style: "red", country: "Spain", region: "Rioja", years: { first: 2015, last: 2016 }, fit: "close" });

  it("keeps the wines of a catalog apart, which have no page yet", async () => {
    await addPage("Reserva", 2019);
    wines.rows = [...wines.rows, entry(77)];
    await open(`id=${await talk()}`);
    await press("Wine");
    await look("reserva");
    const list = (name: string) => document.querySelector(`form[role="search"] ul[aria-label="${name}"]`)?.textContent;
    expect(list("Wines that can go into a message")).not.toContain("Reserva 77");
    expect(list("Wines from a catalog")).toContain(`Close spelling. From ${CATALOGS.xwines.name}`);
    expect(page()).toContain("These come from a catalog. Choose one to add it.");
  });

  it("adds a catalog's wine with its vintage, and the message with its words and its photo is still there", async () => {
    wines.rows = [entry(77)];
    await open(`id=${await talk()}`);
    await type("Like this one?");
    await addPhoto();
    await press("Wine");
    await look("reserva");
    await press("Reserva 77");
    const vintage = document.querySelector<HTMLSelectElement>("dialog[open] select")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(vintage, "2016");
      vintage.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await press("Add this wine");
    expect(wines.added).toEqual([{ kind: "add_wine", wine: { catalog: "xwines", entryId: "77" }, vintage: 2016, notThese: [] }]);
    expect([sheet(), field()?.value]).toEqual([null, "Like this one?"]);
    expect(document.querySelector("form")?.textContent).toContain("Bodega Ejemplo, Reserva 77, 2016");
    await press("Send");
    expect(server.sent.at(-1)?.command).toMatchObject({ kind: "send", text: "Like this one?", wine: { wineId: expect.any(String), editionId: expect.any(String) }, photos: [expect.anything()] });
    expect(messages()).toEqual(["You: Like this one?Bodega Ejemplo, Reserva 77, 2016"]);
  });

  it.each(["reserva", "nothing like it"])("says that photos don't stay before it leads to another page (%s)", async (words) => {
    wines.rows = [entry(77)];
    await open(`id=${await talk()}`);
    await addPhoto();
    await press("Wine");
    await look(words);
    if (words === "reserva") await press("Reserva 77");
    expect(page()).toContain("What you wrote stays here. Your photos don’t, so add them again when you come back.");
    await press("Take out the photos");
    expect(page()).not.toContain("Your photos don’t");
  });

  it("asks for words first, and says when nothing fits", async () => {
    await open(`id=${await talk()}`);
    await press("Wine");
    await look("   ");
    expect([alertText(), document.activeElement, wines.reads]).toEqual(["Type a producer or a wine first.", search(), []]);
    search()!.focus();
    await look("nothing like it");
    expect([alertText(), document.activeElement]).toEqual([null, search()]);
    expect(page()).toContain("No wine found.");
    expect(document.querySelector('form[role="search"] a')?.getAttribute("href")).toBe("/pilot/wines?add=yes");
    await press("Close");
    expect([sheet(), focusedWords()]).toEqual([null, "Wine"]);
  });

  it("goes on at the first of the next ones, and comes back to the wine that was looked at", async () => {
    for (const n of [1, 2, 3]) await addPage(`Cuvée ${n}`, 2019);
    wines.limit = 2;
    await open(`id=${await talk()}`);
    await press("Wine");
    await look("cuvée");
    expect(page()).toContain("2 wines, and there are more.");
    await press("Show more");
    expect(document.activeElement?.textContent).toContain("Cuvée 3");
    await press("Cuvée 2");
    await press("Back to the wines");
    expect(document.activeElement?.textContent).toContain("Cuvée 2");
    expect(wines.reads.filter(({ view }) => view === "find")).toHaveLength(2);
  });

  it("can be asked for again when there was no answer, and so can the vintages", async () => {
    await addPage("Les Terrasses", 2019);
    await open(`id=${await talk()}`);
    await press("Wine");
    const broken = () => Response.json({}, { status: 503 });
    wines.next = [broken()];
    await look("terrasses");
    expect(alertText()).not.toBeNull();
    await press("Try again");
    wines.next = [broken()];
    await press("Les Terrasses");
    expect(alertText()).not.toBeNull();
    await press("Try again");
    await press("2019");
    expect(document.querySelector("form")?.textContent).toContain("Clos Exemple, Les Terrasses, 2019");
  });

  it("offers nothing of a page that went meanwhile", async () => {
    await addPage("Les Terrasses", 2019);
    await open(`id=${await talk()}`);
    await press("Wine");
    await look("terrasses");
    wines.rows = [];
    await press("Les Terrasses");
    expect(alertText()).toBe("We can't find that wine.");
    expect(buttons()).not.toContain("Without a vintage");
    await press("Back to the wines");
    expect(button("Les Terrasses")).toBe(document.activeElement);
  });

  it("takes the second half of a double tap for no choice", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    await addPage("Les Terrasses", 2019);
    await open(`id=${await talk()}`);
    await press("Wine");
    await look("terrasses");
    now.mockReturnValue(20_000);
    await tap("Les Terrasses");
    await tap("Without a vintage");
    expect(buttons()).toContain("Without a vintage");
    now.mockReturnValue(30_000);
    await tap("2019");
    await tap("Send");
    expect(sentWines()).toEqual([]);
    now.mockReturnValue(40_000);
    await tap("Send");
    expect(sentWines()).toHaveLength(1);
  });

  it("takes the second half of a double tap that closes the sheet for no press on what it stood over", async () => {
    await open(`id=${await talk()}`);
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await send("Hello");
    await press("Wine");
    const now = vi.spyOn(performance, "now").mockReturnValue(20_000);
    await tap("Close");
    await tap("Throw it away");
    expect([sheet(), outgoing()]).toEqual([null, ["You: Hello"]]);
    now.mockReturnValue(20_401);
    await tap("Throw it away");
    expect(outgoing()).toEqual([]);
  });

  it("takes the second half of a double tap on a search for no press beside the sheet, which is lower without the list", async () => {
    await addPage("Les Terrasses", 2019);
    await open(`id=${await talk()}`);
    await press("Wine");
    await look("terrasses");
    for (const name of ["Find wines", "Try again"]) {
      const slow = late(new Response("<html>", { status: 502 }));
      wines.next = [slow.promise];
      const now = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 10_000);
      await tap(name);
      await pressBeside();
      expect(sheet()).not.toBeNull();
      await slow.arrive();
      now.mockRestore();
    }
  });

  it.each(["Show more", "Try again", "Find wines"])("leaves somebody who has come back to the field there when the answer to %s comes", async (name) => {
    for (let n = 0; n < 3; n += 1) await addPage(`Les Terrasses ${n}`, 2019);
    wines.limit = 2;
    await open(`id=${await talk()}`);
    await press("Wine");
    if (name === "Try again") wines.next = [Promise.resolve(new Response("<html>", { status: 502 }))];
    await look("terrasses");
    const slow = late();
    wines.next = [slow.promise];
    button(name).focus();
    await press(name);
    search()!.focus();
    await slow.arrive();
    expect(document.activeElement).toBe(search());
  });

  it("leaves somebody who types on in the field when the wines come", async () => {
    await addPage("Les Terrasses", 2019);
    await open(`id=${await talk()}`);
    await press("Wine");
    search()!.focus();
    const slow = late();
    wines.next = [slow.promise];
    await look("terr");
    await typeSearch("terrasses");
    await slow.arrive();
    expect([page()?.includes("1 wine."), document.activeElement]).toEqual([true, search()]);
  });

  it("keeps the focus in the sheet through an answer that fails, and says when the vintages are there", async () => {
    for (const n of [1, 2, 3]) await addPage(`Cuvée ${n}`, 2018, 2019);
    wines.limit = 2;
    const broken = () => Response.json({}, { status: 503 });
    await open(`id=${await talk()}`);
    await press("Wine");
    wines.next = [broken()];
    await look("cuvée");
    const slow = late();
    wines.next = [slow.promise];
    await use("Try again");
    expect(focusedWords()).toBe("Looking for wines…");
    await slow.arrive();
    expect(focusedWords()).toBe("2 wines, and there are more.");
    wines.next = [broken()];
    await use("Show more");
    expect(focusedWords()).toBe("Try again");
    await press("Try again");
    expect(focusedWords()).toContain("Cuvée 3");
    wines.next = [broken()];
    await press("Cuvée 3");
    await use("Try again");
    expect(focusedWords()).toBe("2 vintages.");
  });
});

describe("a message with a wine that waits for the person", () => {
  it("comes back to the field with its wine", async () => {
    const [red, white] = [await addPage("Red", 2019), await addPage("White", 2020)];
    await open(`id=${await talk()}`);
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await choose("Red", "2019");
    await press("Send");
    expect(outgoing()).toEqual(["You: Clos Exemple, Red, 2019"]);
    await choose("White", "2020");
    await press("Change it");
    expect(field()?.value).toBe("Clos Exemple, White, 2020");
    await press("Send");
    expect(sentWines()).toEqual([red, red]);
    expect(white.wineId).not.toBe(red.wineId);
  });

  it("goes without the wine when that is gone, and is not sent again as it is", async () => {
    const wine = await addPage("Les Terrasses", 2019);
    await open(`id=${await talk()}`);
    await type("This one");
    await choose("Les Terrasses", "2019");
    await server.world.hide(wine.wineId);
    await press("Send");
    expect(alertText()).toBe(INBOX_REFUSALS.INBOX_WINE_NOT_FOUND.message);
    expect(buttons()).not.toContain("Send again");
    expect(page()).toContain("If you change it, it goes without that wine.");
    await press("Change it");
    expect([field()?.value, buttons().includes("Take out the wine")]).toEqual(["This one", false]);
  });

  it("doesn't come back under what was said of the empty field", async () => {
    await addPage("Red", 2019);
    await open(`id=${await talk()}`);
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await choose("Red", "2019");
    await press("Send");
    const now = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 10_000);
    await click(document.querySelector("form [type=submit]")!);
    expect(field()?.getAttribute("aria-invalid")).toBe("true");
    now.mockRestore();
    await press("Change it");
    expect([buttons().includes("Take out the wine"), field()?.getAttribute("aria-invalid"), alertText()]).toEqual([true, null, null]);
  });

  it("goes along to a new chat, without its photos", async () => {
    const wine = await addPage("Les Terrasses", 2019);
    const chatId = await talk();
    await open(`id=${chatId}`);
    await choose("Les Terrasses", "2019");
    await addPhoto();
    await run(server.world, server.ana, { kind: "leave", chatId, onlyRequest: false });
    await press("Send");
    expect(page()).toContain("If you write to them again, this goes along without its photos.");
    await follows("Write to them again");
    await press("Send");
    expect(sentWines().at(-1)).toEqual(wine);
  });

  it("says so where a wine that is gone doesn't go along with a message that only waits, or with the draft", async () => {
    const wine = await addPage("Red", 2019);
    const chatId = await talk();
    await open(`id=${chatId}`);
    const slow = late();
    server.next = [slow.promise];
    for (const words of ["", "Do you know it?"]) {
      await type(words);
      await choose("Red", "2019");
      await press("Send");
    }
    await type("It is good");
    await choose("Red", "2019");
    await server.world.hide(wine.wineId);
    await slow.arrive();
    await run(server.world, server.ana, { kind: "leave", chatId, onlyRequest: false });
    await again();
    expect(page()?.split("this goes along without that wine")).toHaveLength(3);
    await follows("Write to them again");
    expect([field()?.value, buttons().includes("Take out the wine")]).toEqual(["Do you know it?\nIt is good", false]);
  });

  it("is shown where there is no place to write any more, and can be thrown away", async () => {
    await addPage("Les Terrasses", 2019);
    const chatId = await talk();
    await open(`id=${chatId}`);
    await choose("Les Terrasses", "2019");
    await run(server.world, server.ana, { kind: "leave", chatId, onlyRequest: false });
    await open(`id=${chatId}`);
    expect(page()).toContain("You were writing this. It isn’t sent.Clos Exemple, Les Terrasses, 2019");
    await press("Throw it away");
    expect(page()).not.toContain("You were writing this");
  });
});
