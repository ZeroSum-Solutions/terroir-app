import { act, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCER_REFUSALS } from "@/domains/pilot/producers/port";
import { cleanup } from "@/test/render";

import { Directory } from "./directory";
import { accept, alertText, button, endTest, lost, press, pretendProducers, refusal, run, settle, show, status, submit, type, type Who } from "./producers-test-helpers";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", async (original) => ({
  ...await original<typeof import("next/navigation")>(), useRouter: () => router, useSearchParams: () => {
    useSyncExternalStore(heard, () => news);
    return new URLSearchParams(told ?? window.location.search);
  },
}));
/** What the router says of the address, while that is behind. It draws the page again with each `news`. */
let told: string | null = null, news = 0;
function heard(tell: () => void) {
  window.addEventListener("test:address", tell);
  return () => window.removeEventListener("test:address", tell);
}

const NOT_LOADED = "We couldn’t load this. Check the connection, then try again.";
let server: ReturnType<typeof pretendProducers>;
let ana: Who;
beforeEach(async () => {
  vi.useFakeTimers();
  server = pretendProducers();
  ana = await server.world.join("ana_test");
  window.history.replaceState(null, "", "/pilot/producers");
});
afterEach(async () => { await endTest(); router.replace.mockReset(); told = null; });

const add = async (name: string, country = "ES") => (await run(server.world, ana.accountId, { kind: "add_page", name, country })).pageId;
const rows = () => [...document.querySelectorAll("li")].map((row) => row.textContent);
const search = () => document.querySelector<HTMLInputElement>('input[type="search"]')!;
const open = (element: Parameters<typeof show>[1], who: Who | null = null) => show(server, element, who);
const tellAddress = async () => { news += 1; await act(async () => { window.dispatchEvent(new Event("test:address")); }); await settle(); };
/** As a press in the menu, or Back. */
const goTo = async (search: string) => { window.history.pushState(null, "", `/pilot/producers${search}`); await tellAddress(); };
/** Holds the next read back until the returned function is called. */
function holdNextRead() {
  let go: (answer: undefined) => void = () => undefined;
  server.nextRead = [new Promise<undefined>((resolve) => { go = resolve; })];
  return async () => { await act(async () => go(undefined)); await settle(); };
}
const notReady = () => refusal("not_ready", 503, "This part of Terroir is not ready yet.");

describe("the directory", () => {
  it("lists every producer with its place, and says of one with a team that it is a test", async () => {
    const pageId = await add("Bodega Ejemplo");
    await add("Clos de l’Exemple", "FR");
    await accept(server.world, ana.accountId, pageId);
    const page = await open(<Directory />);
    expect(rows()).toEqual(["Bodega EjemploSpainTeam (test)", "Clos de l’ExempleFrance"]);
    expect(page.querySelector("a")?.getAttribute("href")).toBe(`/pilot/producers?id=${pageId}`);
    expect(page.textContent).not.toMatch(/verified/i);
    expect(status()).toEqual(["2 producers"]);
  });

  it("asks once the typing pauses, keeps the question in the address, and starts from there", async () => {
    await add("Bodega Ejemplo");
    await add("Clos de l’Exemple", "FR");
    await open(<Directory />);
    await type(search(), "ex");
    await type(search(), "  exem");
    expect(server.reads).toEqual(["?view=directory"]);
    await settle(300);
    expect([server.reads.slice(1), rows(), window.location.search]).toEqual([["?view=directory&name=exem"], ["Clos de l’ExempleFrance"], "?name=exem"]);
    await cleanup();
    await open(<Directory />);
    expect([search().value, rows()]).toEqual(["exem", ["Clos de l’ExempleFrance"]]);
    await type(search(), "");
    await settle(300);
    expect([rows().length, window.location.search]).toEqual([2, ""]);
  });

  it("starts over when something else changes the address, and goes back to the question with it", async () => {
    await add("Bodega Ejemplo");
    await add("Clos de l’Exemple", "FR");
    await open(<Directory />);
    await type(search(), "clos");
    await settle(300);
    await tellAddress();
    expect([search().value, rows()]).toEqual(["clos", ["Clos de l’ExempleFrance"]]);
    await goTo("");
    expect([search().value, rows().length, status()]).toEqual(["", 2, ["2 producers"]]);
    await goTo("?name=clos");
    expect([search().value, rows()]).toEqual(["clos", ["Clos de l’ExempleFrance"]]);
  });

  it("starts over also when the router never told of the question that is gone", async () => {
    await add("Bodega Ejemplo");
    await add("Clos de l’Exemple", "FR");
    told = "";
    await open(<Directory />);
    await type(search(), "clos");
    await submit();
    expect(rows()).toEqual(["Clos de l’ExempleFrance"]);
    await goTo("");
    expect([search().value, rows().length]).toEqual(["", 2]);
  });

  it("keeps the words that somebody types while another address is on its way, and asks for them there", async () => {
    await add("Bodega Ejemplo");
    await add("Clos de l’Exemple", "FR");
    window.history.replaceState(null, "", "/pilot/producers?name=clos");
    await open(<Directory />);
    await type(search(), "bod");
    await goTo("");
    expect(search().value).toBe("bod");
    await settle(300);
    expect([search().value, rows(), window.location.search]).toEqual(["bod", ["Bodega EjemploSpain"], "?name=bod"]);
  });

  it("keeps what is typed when the router is late with the question before it", async () => {
    await add("Bodega Ejemplo");
    told = "";
    await open(<Directory />);
    await type(search(), "bod");
    await settle(300);
    await type(search(), "bodega");
    await settle(300);
    await type(search(), "bodega ej");
    for (const late of ["?name=bod", "?name=bodega"]) { told = late; await tellAddress(); }
    expect([search().value, window.location.search]).toEqual(["bodega ej", "?name=bodega"]);
    await settle(300);
    expect([search().value, window.location.search, server.reads.at(-1)]).toEqual(["bodega ej", "?name=bodega+ej", "?view=directory&name=bodega+ej"]);
  });

  it("leaves a letter deleted that goes at the moment when it is asked for", async () => {
    window.history.replaceState(null, "", "/pilot/producers?name=bod");
    await open(<Directory />);
    await type(search(), "bode");
    await act(async () => { vi.advanceTimersByTime(250); await type(search(), "bod"); });
    expect(search().value).toBe("bod");
    await settle(300);
    expect([search().value, window.location.search]).toEqual(["bod", "?name=bod"]);
  });

  it("asks at once on Enter, and has that question in the address too", async () => {
    await open(<Directory />);
    await type(search(), "bodega");
    await submit();
    expect([server.reads.at(-1), window.location.search]).toEqual(["?view=directory&name=bodega", "?name=bodega"]);
    await settle(2000);
    expect(server.reads).toHaveLength(2);
  });

  it("shows the answer to the last question, also when an earlier one comes later", async () => {
    await add("Bodega Ejemplo");
    await open(<Directory />);
    const answerFirst = holdNextRead();
    await type(search(), "bodega");
    await settle(300);
    await type(search(), "nobody");
    await settle(300);
    await answerFirst();
    expect([rows(), status()]).toEqual([[], ["No producer here has that name. Try fewer letters."]]);
  });

  it("reads on where it stopped, and keeps the rows when that fails", async () => {
    for (let i = 10; i < 62; i += 1) {
      if (i % 10 === 0) ana = await server.world.join(`p${i}`);
      await add(`House ${i}`);
    }
    await open(<Directory />);
    expect([rows().length, status()]).toEqual([50, ["The first 50 producers"]]);
    button("Show more")!.focus();
    server.nextRead = [lost()];
    await press("Show more");
    expect([rows().length, alertText()]).toEqual([50, NOT_LOADED]);
    expect(document.activeElement).toBe(button("Try again"));
    await press("Try again");
    expect([rows().length, rows().at(-1), button("Show more"), alertText(), status()]).toEqual([52, "House 61Spain", undefined, null, ["52 producers"]]);
    expect(document.activeElement?.textContent).toBe("House 60Spain");
    // Read again, it goes as far down as it was open, and another question starts at the top.
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await settle();
    expect(rows()).toHaveLength(52);
    await type(search(), "house");
    await settle(300);
    expect([rows().length, button("Show more")]).toEqual([50, expect.anything()]);
  });

  it("leaves the focus alone when something else is asked before the further rows are here", async () => {
    for (let i = 10; i < 62; i += 1) {
      if (i % 10 === 0) ana = await server.world.join(`p${i}`);
      await add(`House ${i}`);
    }
    await open(<Directory />);
    const answer = Promise.withResolvers<undefined>();
    server.nextRead = [new Promise<Response>(() => undefined), answer.promise];
    button("Show more")!.focus();
    await press("Show more");
    search().focus();
    await type(search(), "house");
    await settle(300);
    search().blur();
    await act(async () => answer.resolve(undefined));
    await settle();
    expect([status(), document.activeElement]).toEqual([["The first 50 producers"], document.body]);
  });

  it("goes on at the first answer when the old row that the reader went to went with it", async () => {
    for (const name of ["House 1", "Other 1"]) await add(name);
    const answer = Promise.withResolvers<undefined>();
    await open(<Directory />);
    server.nextRead = [lost(), answer.promise];
    await type(search(), "other");
    await settle(300);
    button("Try again")!.focus();
    await press("Try again");
    document.querySelector<HTMLElement>("li a")!.focus();
    await act(async () => answer.resolve(undefined));
    await settle();
    expect([rows(), document.activeElement]).toEqual([["Other 1Spain"], document.querySelector("li")]);
  });

  it("leaves the focus alone when something else is asked while the first rows are asked for again", async () => {
    await add("House 1");
    const answer = Promise.withResolvers<undefined>();
    server.nextRead = [lost(), new Promise<Response>(() => undefined), answer.promise];
    await open(<Directory />);
    button("Try again")!.focus();
    await press("Try again");
    search().focus();
    await type(search(), "house");
    await settle(300);
    search().blur();
    await act(async () => answer.resolve(undefined));
    await settle();
    expect([rows().length, document.activeElement]).toEqual([1, document.body]);
  });

  it("says above the old rows that a search failed, and goes on at the first answer", async () => {
    for (let i = 10; i < 20; i += 1) await add(`House ${i}`).catch(async () => { ana = await server.world.join(`p${i}`); });
    await open(<Directory />);
    server.nextRead = [lost(), lost()];
    await type(search(), "house 1");
    await settle(300);
    const alert = document.querySelector('[role="alert"]')!;
    expect([alert.textContent, alert.compareDocumentPosition(document.querySelector("ul")!) & Node.DOCUMENT_POSITION_FOLLOWING]).toEqual([NOT_LOADED, Node.DOCUMENT_POSITION_FOLLOWING]);
    button("Try again")!.focus();
    await press("Try again");
    expect(document.activeElement).toBe(button("Try again"));
    await press("Try again");
    expect(document.activeElement).toBe(document.querySelector("li"));
    server.nextRead = [lost()];
    await type(search(), "nobody");
    await settle(300);
    button("Try again")!.focus();
    await press("Try again");
    expect(document.activeElement?.textContent).toBe("No producer here has that name. Try fewer letters.");
  });

  it("sends a visitor who hasn't answered to the age page, and says once that the part isn't ready", async () => {
    window.history.replaceState(null, "", "/pilot/producers?name=bodega");
    server.nextRead = [refusal("age_needed", 403), notReady()];
    await open(<Directory />);
    expect(router.replace).toHaveBeenCalledExactlyOnceWith("/pilot/age?next=%2Fpilot%2Fproducers%3Fname%3Dbodega");
    await cleanup();
    expect((await open(<Directory />)).textContent).toBe("This part of Terroir is not ready yet.");
  });

  it("shows a member whose age answer ran out where to give it", async () => {
    await server.world.setStanding(ana.accountId, { ageConfirmed: false });
    await open(<Directory />, ana);
    expect([alertText(), document.querySelector("a")?.getAttribute("href")]).toEqual([PRODUCER_REFUSALS.PEOPLE_AGE_NEEDED.message, "/pilot/people/me"]);
  });
});
